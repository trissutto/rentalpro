import { randomBytes } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { notifyNewReservation, notifyCleanerTask } from "@/lib/whatsapp";
import { calculateReservationQuote, parseReservationStay, parseReservationDate, PricingError, roundMoney } from "@/lib/pricing";
import { assertReservationAvailability, reservationMutationError } from "@/lib/reservation-availability";
import { createGuestAccess } from "@/lib/guest-access";
import { AGENT_COMMISSION, calculateCollaboratorCommission, CommissionError, commissionStatus, parseCommissionRate, syncCommissionLedger } from "@/lib/commission";
import { isGuestIncome } from "@/lib/reservation-finance";
import { nextInstallmentDue } from "@/lib/installments";
import { restricaoDoHospede } from "@/lib/guests";

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM", "OWNER"].includes(user.role)) return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  try {
    const query = new URL(req.url).searchParams;
    const page = Math.max(1, Math.floor(Number(query.get("page")) || 1));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(query.get("limit")) || 20)));
    const termo = (query.get("q") ?? "").trim().slice(0, 80);
    const where = {
      ...(query.get("propertyId") ? { propertyId: query.get("propertyId")! } : {}),
      ...(query.get("status") ? { status: query.get("status")! } : {}),
      ...(query.get("paymentStatus") ? { paymentStatus: query.get("paymentStatus")! } : {}),
      // Busca no banco inteiro. Antes a tela filtrava apenas as 20 reservas
      // da página aberta, então reserva antiga não aparecia por mais certo
      // que fosse o termo digitado.
      ...(termo ? { OR: [
        { code: { contains: termo } },
        { guestName: { contains: termo } },
        { guestEmail: { contains: termo } },
        { guestPhone: { contains: termo } },
        { property: { name: { contains: termo } } },
      ] } : {}),
      ...(user.role === "OWNER" || !query.get("collaboratorId") ? {}
        : query.get("collaboratorId") === "none" ? { collaboratorId: null } : { collaboratorId: query.get("collaboratorId")! }),
      ...(user.role === "OWNER" ? { property: { ownerId: user.id } } : {}),
      ...(query.get("from") || query.get("to") ? { checkIn: {
        ...(query.get("from") ? { gte: parseReservationDate(query.get("from")) } : {}),
        ...(query.get("to") ? { lte: parseReservationDate(query.get("to")) } : {}),
      } } : {}),
    };
    const [rows, total] = await Promise.all([
      prisma.reservation.findMany({ where, include: {
        property: { select: { id: true, name: true, city: true, address: true } },
        cleaning: { select: { id: true, status: true } },
        collaborator: { select: { id: true, name: true } },
      }, orderBy: { checkIn: "desc" }, skip: (page - 1) * limit, take: limit }),
      prisma.reservation.count({ where }),
    ]);
    // Situacao do dinheiro de cada reserva numa consulta so: quanto o hospede
    // pagou, quanto falta, o repasse ao proprietario e a comissao do colaborador.
    const entries = rows.length ? await prisma.financialTransaction.findMany({
      where: { reservationId: { in: rows.map(row => row.id) } },
      select: { id: true, reservationId: true, type: true, category: true, amount: true, isPaid: true, paidAt: true, dueDate: true, receiptUrl: true },
    }) : [];
    // Proprietario nao enxerga a operacao interna.
    // Colaborador (TEAM) ve QUEM alugou — informacao de trabalho —, mas valor de
    // comissao e comprovante de repasse so das proprias reservas, igual ao
    // painel de comissoes. Sem isso, listar reservas revelaria a todo o time
    // quanto cada colega ganhou.
    const staff = user.role !== "OWNER";
    const reservations = rows.map(row => {
      const own = entries.filter(entry => entry.reservationId === row.id);
      const guestPaid = roundMoney(own.filter(isGuestIncome).reduce((sum, entry) => sum + entry.amount, 0));
      const repasse = own.find(entry => entry.category === "OWNER_REPASSE") ?? null;
      const ledger = own.find(entry => entry.category === AGENT_COMMISSION && entry.isPaid)
        ?? own.find(entry => entry.category === AGENT_COMMISSION) ?? null;
      const { collaborator, collaboratorId, collaboratorRate, collaboratorCommission, ...base } = row;
      const ownCommission = user.role === "ADMIN" || (staff && !!collaboratorId && collaboratorId === user.id);
      return {
        ...base,
        ...(staff ? { collaborator, collaboratorId } : {}),
        ...(ownCommission ? { collaboratorRate, collaboratorCommission } : {}),
        finance: {
          guestPaid, guestBalance: roundMoney(Math.max(0, row.totalAmount - guestPaid)),
          nextInstallment: nextInstallmentDue(row.installmentData),
          ownerRepasse: repasse ? { amount: repasse.amount, isPaid: repasse.isPaid, paidAt: repasse.paidAt, dueDate: repasse.dueDate } : null,
          ...(ownCommission ? {
            commission: {
              status: commissionStatus(row, ledger), amount: collaboratorCommission, rate: collaboratorRate,
              paidAt: ledger?.isPaid ? ledger.paidAt : null, transactionId: ledger?.id ?? null, receiptUrl: ledger?.receiptUrl ?? null,
            },
          } : {}),
          // Comprovante de recebimento do hospede e operacional; o de comissao
          // sai da lista de quem nao pode ver o valor dela.
          ...(staff ? {
            receipts: own
              .filter(entry => entry.receiptUrl && (ownCommission || entry.category !== AGENT_COMMISSION))
              .map(entry => ({ id: entry.id, category: entry.category, url: entry.receiptUrl })),
          } : {}),
        },
      };
    });
    return NextResponse.json({ reservations, total, page, limit }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof PricingError ? error.message : "Erro ao carregar reservas" }, { status: error instanceof PricingError ? error.status : 500 });
  }
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  try {
    const body = await req.json();
    const { propertyId, guestName, guestEmail, guestPhone, guestCount = 1, source = "DIRECT", notes } = body;
    // Colaborador que fechou a locacao: opcional na criacao, pode ser atribuido depois.
    const collaboratorId = body.collaboratorId == null || body.collaboratorId === "" ? null : body.collaboratorId;
    // Quem define o beneficiario e a taxa da comissao e o administrador. Sem
    // isso, qualquer conta da equipe se lancaria como colaborador da reserva,
    // com a taxa que quisesse, e criaria uma comissao a pagar para si mesma.
    if ((collaboratorId !== null || (body.collaboratorRate !== undefined && body.collaboratorRate !== "")) && user.role !== "ADMIN") {
      throw new PricingError("Somente administrador define o colaborador e a taxa de comissao.", 403);
    }
    if (collaboratorId !== null && (typeof collaboratorId !== "string" || collaboratorId.length > 60)) throw new PricingError("Colaborador invalido.", 400);
    if (body.collaboratorRate !== undefined && collaboratorId === null) throw new PricingError("Informe o colaborador antes da taxa de comissao.", 400);
    // Taxa negociada na reserva: validada antes da transacao para falhar cedo.
    const negotiatedRate = body.collaboratorRate === undefined || body.collaboratorRate === "" ? null : parseCommissionRate(body.collaboratorRate);
    if (typeof propertyId !== "string" || !propertyId || typeof guestName !== "string" || !guestName.trim() || guestName.length > 150 ||
        (guestEmail != null && (typeof guestEmail !== "string" || guestEmail.length > 254)) ||
        (guestPhone != null && (typeof guestPhone !== "string" || guestPhone.length > 30)) ||
        typeof source !== "string" || source.length > 30 ||
        (notes != null && (typeof notes !== "string" || notes.length > 3000))) throw new PricingError("Dados da reserva inválidos.", 400);
    const stay = parseReservationStay(body.checkIn, body.checkOut);
    if (typeof body.expectedTotal !== "number" || !Number.isFinite(body.expectedTotal) || body.expectedTotal <= 0) throw new PricingError("Consulte a cotação antes de criar a reserva.", 400);
    const code = "R" + randomBytes(8).toString("hex").toUpperCase();
    const guestAccess = createGuestAccess({ code, checkOut: stay.checkOut });
    const result = await prisma.$transaction(async tx => {
      await assertReservationAvailability(tx, { propertyId, checkIn: stay.checkIn, checkOut: stay.checkOut });

      /*
       * Hospede restrito.
       *
       * Quem deu problema podia reservar de novo sem nenhum aviso. Agora a
       * reserva para por aqui e mostra o motivo registrado — mas nao e
       * proibicao: quem atende pode decidir receber a pessoa de novo, e nesse
       * caso confirma de proposito. A restricao serve para ninguem ser pego de
       * surpresa, nao para substituir a decisao de quem esta na recepcao.
       */
      const restricao = await restricaoDoHospede(tx, { nome: guestName, telefone: guestPhone, email: guestEmail });
      if (restricao && body.confirmarRestricao !== true) {
        return { restrito: true as const, motivo: restricao.motivo, nome: restricao.nome };
      }

      const property = await tx.property.findFirst({ where: { id: propertyId, active: true }, include: { pricingRules: { where: { active: true } } } });
      if (!property) throw new PricingError("Imóvel não encontrado", 404);
      // A staff-entered total is an explicit override; all derived amounts remain server-calculated.
      const quote = calculateReservationQuote(property, stay.checkIn, stay.checkOut, guestCount, body.manualTotal);
      if (roundMoney(body.expectedTotal) !== quote.totalAmount) return { priceChanged: true as const, quote };
      // A taxa vem do cadastro do colaborador e fica congelada na reserva.
      const collaborator = collaboratorId ? await tx.user.findFirst({ where: { id: collaboratorId, active: true }, select: { id: true, commissionRate: true } }) : null;
      if (collaboratorId && !collaborator) throw new PricingError("Colaborador nao encontrado ou inativo.", 422);
      const collaboratorRate = collaborator ? negotiatedRate ?? parseCommissionRate(collaborator.commissionRate) : 0;
      const collaboratorCommission = collaborator ? calculateCollaboratorCommission(quote.totalAmount, quote.cleaningFee, collaboratorRate) : 0;
      const reservation = await tx.reservation.create({ data: {
        code, propertyId, guestName: guestName.trim(), guestEmail: guestEmail || null, guestPhone: guestPhone || null,
        guestCount: quote.guestCount, checkIn: stay.checkIn, checkOut: stay.checkOut, nights: quote.diarias,
        totalAmount: quote.totalAmount, cleaningFee: quote.cleaningFee, commission: quote.commission, ownerAmount: quote.ownerAmount,
        status: "CONFIRMED", source, notes: notes || null, createdById: user.id,
        collaboratorId: collaborator?.id ?? null, collaboratorRate, collaboratorCommission,
      }, include: { property: true } });
      /*
       * Diarista escolhida pela regiao.
       *
       * Se nenhuma bate com a cidade do imovel, a faxina nasce sem ninguem
       * designado — e ninguem era avisado. A reserva segue (nao se recusa
       * locacao por falta de diarista), mas fica um aviso interno: senao a
       * descoberta acontece no dia do check-out, com a casa suja.
       */
      const cleaner = await tx.cleaner.findFirst({ where: { active: true, region: { contains: property.city } } });
      const deadline = new Date(stay.checkOut.getTime() + 4 * 3600000);
      const cleaning = await tx.cleaning.create({ data: {
        propertyId, reservationId: reservation.id, cleanerId: cleaner?.id, scheduledDate: stay.checkOut, checkoutTime: stay.checkOut, deadline, status: "PENDING",
      } });
      await tx.financialTransaction.create({ data: {
        reservationId: reservation.id, propertyId, type: "INCOME", category: "RESERVATION_INCOME",
        description: "Reserva " + code, amount: quote.totalAmount, createdById: user.id,
      } });
      await tx.financialTransaction.create({ data: {
        reservationId: reservation.id, propertyId, type: "EXPENSE", category: "OWNER_REPASSE",
        description: "Repasse proprietário - " + property.name, amount: quote.ownerAmount,
        dueDate: new Date(stay.checkOut.getTime() + 72 * 3600000), createdById: user.id,
      } });
      if (!cleaner) {
        await tx.notification.create({ data: {
          type: "CLEANING_UNASSIGNED",
          title: "Faxina sem diarista",
          message: `A limpeza de ${property.name} em ${stay.checkOut.toISOString().slice(0, 10)} `
            + `ficou sem diarista: nenhuma ativa atende ${property.city}.`,
          data: JSON.stringify({ reservationId: reservation.id, cleaningId: cleaning.id, city: property.city }),
        } });
      }
      // Reserva nasce sem pagamento integral, logo a comissao fica apenas prevista.
      // A chamada mantem o razao alinhado caso o estado inicial mude no futuro.
      await syncCommissionLedger(tx, reservation.id, user.id);
      return { priceChanged: false as const, reservation, cleaning, cleaner, deadline };
    }, { maxWait: 5000, timeout: 15000 });
    if ("restrito" in result) {
      return NextResponse.json({
        error: `${result.nome} está marcado como restrito: ${result.motivo ?? "sem motivo registrado"}. Confirme para reservar mesmo assim.`,
        code: "GUEST_RESTRICTED",
        motivo: result.motivo,
      }, { status: 409 });
    }
    if (result.priceChanged) return NextResponse.json({ error: "O preço mudou. Revise a cotação atualizada antes de confirmar.", code: "PRICE_CHANGED", quote: result.quote }, { status: 409 });
    // Notifications are outside the transaction; failures cannot turn a committed booking into a 500.
    await Promise.allSettled([
      notifyNewReservation({ guestName, guestPhone: guestPhone || "", propertyName: result.reservation.property.name,
        checkIn: stay.checkIn, checkOut: stay.checkOut, nights: stay.diarias, totalAmount: result.reservation.totalAmount }),
      ...(result.cleaner ? [notifyCleanerTask({ cleanerName: result.cleaner.name, cleanerPhone: result.cleaner.phone,
        propertyName: result.reservation.property.name, propertyAddress: result.reservation.property.address,
        scheduledDate: stay.checkOut, deadline: result.deadline, notes: notes || undefined })] : []),
    ]);
    return NextResponse.json({ reservation: { ...result.reservation, guestAccess }, cleaning: result.cleaning }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    const result = error instanceof PricingError || error instanceof CommissionError ? { error: error.message, status: error.status }
      : error instanceof SyntaxError ? { error: "JSON inválido", status: 400 } : reservationMutationError(error);
    return NextResponse.json({ error: result.error }, { status: result.status });
  }
}

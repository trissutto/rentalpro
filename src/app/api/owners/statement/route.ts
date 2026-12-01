/**
 * Extrato do proprietário, por período.
 *
 * Existia só o relatório mensal por e-mail: se o proprietário perguntasse
 * "quanto foi o meu mês?", não havia o que mostrar na hora.
 *
 * Uma decisão que vale explicar: o extrato não "fecha a conta" sozinho. Ele
 * lista o que aconteceu — reservas do período, o que a casa retém, as despesas
 * lançadas no imóvel — e o valor em aberto é a soma dos repasses não pagos no
 * razão, não uma conta nova feita aqui. Dois números que deviam bater e não
 * batem aparecem lado a lado em vez de serem reconciliados em silêncio.
 *
 * O período é pela SAÍDA do hóspede: a estadia que terminou é a que entra no
 * acerto. Reserva que começa num mês e termina no outro cai no mês do
 * check-out, e isso está escrito na resposta para a tela poder dizer.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { OWNER_REPASSE, pagoPorReserva } from "@/lib/repasse";
import { roundMoney } from "@/lib/pricing";

const headers = { "Cache-Control": "private, no-store" };

const DESPESAS_DO_IMOVEL = ["MAINTENANCE", "SUPPLIES", "CLEANING_COST", "INSURANCE", "UTILITIES", "CONDO", "OTHER"];

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401, headers });

  const query = new URL(req.url).searchParams;
  const pedido = query.get("proprietario");

  // Proprietário só vê o próprio extrato. Administração e equipe escolhem.
  const ownerId = user.role === "OWNER" ? user.id : pedido;
  if (!ownerId) return NextResponse.json({ error: "Informe o proprietário." }, { status: 400, headers });
  if (user.role === "OWNER" && pedido && pedido !== user.id) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const hoje = new Date();
  const de = query.get("de") ? new Date(query.get("de") + "T00:00:00") : new Date(hoje.getFullYear(), hoje.getMonth(), 1);
  const ate = query.get("ate") ? new Date(query.get("ate") + "T23:59:59") : new Date(hoje.getFullYear(), hoje.getMonth() + 1, 0, 23, 59, 59);
  if (Number.isNaN(de.getTime()) || Number.isNaN(ate.getTime())) {
    return NextResponse.json({ error: "Período inválido." }, { status: 400, headers });
  }
  if (de > ate) return NextResponse.json({ error: "A data inicial é depois da final." }, { status: 400, headers });

  const proprietario = await prisma.user.findFirst({
    where: { id: ownerId, role: "OWNER" },
    select: { id: true, name: true, email: true, phone: true },
  });
  if (!proprietario) return NextResponse.json({ error: "Proprietário não encontrado." }, { status: 404, headers });

  const imoveis = await prisma.property.findMany({
    where: { ownerId: proprietario.id },
    select: { id: true, name: true, city: true, active: true, commissionRate: true },
    orderBy: { name: "asc" },
  });
  const imovelIds = imoveis.map(imovel => imovel.id);

  if (!imovelIds.length) {
    return NextResponse.json({
      proprietario, periodo: { de: de.toISOString(), ate: ate.toISOString(), criterio: "check-out no período" },
      imoveis: [], reservas: [], despesas: [], repasses: [],
      totais: { reservas: 0, bruto: 0, limpeza: 0, comissao: 0, devidoAoProprietario: 0, despesas: 0, repasseAberto: 0, repassePago: 0 },
    }, { headers });
  }

  const [reservas, despesas, repasses] = await Promise.all([
    prisma.reservation.findMany({
      where: {
        propertyId: { in: imovelIds },
        checkOut: { gte: de, lte: ate },
        status: { notIn: ["CANCELLED", "CANCELED"] },
      },
      select: {
        id: true, code: true, guestName: true, checkIn: true, checkOut: true, nights: true,
        totalAmount: true, cleaningFee: true, commission: true, ownerAmount: true,
        paymentStatus: true, source: true,
        property: { select: { id: true, name: true } },
      },
      orderBy: { checkOut: "asc" },
    }),

    prisma.financialTransaction.findMany({
      where: {
        propertyId: { in: imovelIds },
        type: "EXPENSE",
        category: { in: DESPESAS_DO_IMOVEL },
        OR: [
          { dueDate: { gte: de, lte: ate } },
          { dueDate: null, createdAt: { gte: de, lte: ate } },
        ],
      },
      select: {
        id: true, category: true, description: true, amount: true, dueDate: true, isPaid: true, paidAt: true,
        property: { select: { id: true, name: true } },
      },
      orderBy: { dueDate: "asc" },
    }),

    prisma.financialTransaction.findMany({
      where: {
        propertyId: { in: imovelIds },
        category: OWNER_REPASSE,
        OR: [
          { dueDate: { gte: de, lte: ate } },
          { dueDate: null, createdAt: { gte: de, lte: ate } },
        ],
      },
      select: {
        id: true, description: true, amount: true, dueDate: true, isPaid: true, paidAt: true, receiptUrl: true,
        reservation: { select: { id: true, code: true } },
        property: { select: { id: true, name: true } },
      },
      orderBy: { dueDate: "asc" },
    }),
  ]);

  const recebido = await pagoPorReserva(prisma, reservas.map(reserva => reserva.id));

  const linhasReservas = reservas.map(reserva => {
    const pago = roundMoney(recebido.get(reserva.id) ?? 0);
    return {
      ...reserva,
      hospedePagou: pago,
      hospedeFalta: roundMoney(Math.max(0, reserva.totalAmount - pago)),
    };
  });

  const somar = (valores: number[]) => roundMoney(valores.reduce((soma, valor) => soma + valor, 0));

  const totais = {
    reservas: linhasReservas.length,
    bruto: somar(linhasReservas.map(linha => linha.totalAmount)),
    limpeza: somar(linhasReservas.map(linha => linha.cleaningFee)),
    comissao: somar(linhasReservas.map(linha => linha.commission)),
    devidoAoProprietario: somar(linhasReservas.map(linha => linha.ownerAmount)),
    recebidoDosHospedes: somar(linhasReservas.map(linha => linha.hospedePagou)),
    despesas: somar(despesas.map(linha => linha.amount)),
    repasseAberto: somar(repasses.filter(linha => !linha.isPaid).map(linha => linha.amount)),
    repassePago: somar(repasses.filter(linha => linha.isPaid).map(linha => linha.amount)),
  };

  // Dois números que deviam bater: o devido pelas reservas do período e o
  // lançado como repasse no razão. Quando divergem, a tela mostra os dois.
  const divergencia = roundMoney(totais.devidoAoProprietario - (totais.repasseAberto + totais.repassePago));

  return NextResponse.json({
    proprietario,
    periodo: {
      de: de.toISOString(),
      ate: ate.toISOString(),
      criterio: "Entram as reservas cujo CHECK-OUT caiu no período.",
    },
    imoveis,
    reservas: linhasReservas,
    despesas,
    repasses,
    totais,
    divergencia,
  }, { headers });
}

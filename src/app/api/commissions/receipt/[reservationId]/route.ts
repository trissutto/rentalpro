/**
 * Recibo de comissão em PDF, para assinar.
 *
 * Só sai depois de a comissão ter sido paga: um recibo é prova de que o
 * dinheiro saiu, e emitir antes seria um documento dizendo algo que não
 * aconteceu.
 *
 * Quem pode baixar: o administrador e o próprio colaborador. O recibo tem o
 * nome e o valor de uma pessoa — não é papel de circular pela equipe.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { AGENT_COMMISSION } from "@/lib/commission";
import { gerarRecibo } from "@/lib/pdf-recibo";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

const dinheiro = (valor: number) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(valor) || 0);
const dia = (valor: Date | string | null) =>
  valor ? new Date(valor).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" }) : "—";

export async function GET(req: NextRequest, { params }: { params: { reservationId: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const reserva = await prisma.reservation.findUnique({
    where: { id: params.reservationId },
    select: {
      id: true, code: true, guestName: true, checkIn: true, checkOut: true, nights: true,
      totalAmount: true, cleaningFee: true, collaboratorId: true, collaboratorRate: true, collaboratorCommission: true,
      collaborator: { select: { id: true, name: true } },
      property: { select: { name: true, city: true } },
    },
  });

  // Reserva inexistente e recibo que não é seu respondem igual: um colaborador
  // não descobre por 403 que existe comissão de outra pessoa.
  const lancamento = reserva
    ? await prisma.financialTransaction.findFirst({
        where: { reservationId: reserva.id, category: AGENT_COMMISSION, isPaid: true },
        select: { id: true, amount: true, paidAt: true, description: true, payeeUserId: true },
      })
    : null;

  const souODono = !!lancamento && lancamento.payeeUserId === user.id;
  if (!reserva || !lancamento || (user.role !== "ADMIN" && !souODono)) {
    return NextResponse.json({ error: "Recibo não encontrado." }, { status: 404, headers });
  }

  const base = Math.max(0, reserva.totalAmount - reserva.cleaningFee);

  try {
    const pdf = gerarRecibo({
      titulo: "RECIBO DE COMISSÃO",
      subtitulo: "Reservas Ita — administração de imóveis de temporada",
      recebedor: { nome: reserva.collaborator?.name ?? "Colaborador" },
      pagador: "Reservas Ita",
      valor: dinheiro(lancamento.amount),
      referencia: `comissão pela locação da reserva ${reserva.code} — ${reserva.property.name}`,
      linhas: [
        { rotulo: "Reserva", valor: `${reserva.code} — ${reserva.guestName}` },
        { rotulo: "Imóvel", valor: `${reserva.property.name} (${reserva.property.city})` },
        { rotulo: "Período", valor: `${dia(reserva.checkIn)} a ${dia(reserva.checkOut)} — ${reserva.nights} diária(s)` },
        { rotulo: "Total da reserva", valor: dinheiro(reserva.totalAmount) },
        { rotulo: "Taxa de limpeza (não entra na base)", valor: `− ${dinheiro(reserva.cleaningFee)}` },
        { rotulo: "Base de cálculo", valor: dinheiro(base) },
        { rotulo: "Percentual acordado", valor: `${reserva.collaboratorRate}%` },
        { rotulo: "Comissão", valor: dinheiro(lancamento.amount), destaque: true },
        { rotulo: "Pago em", valor: dia(lancamento.paidAt) },
      ],
      data: dia(lancamento.paidAt ?? new Date()),
      rodape: `Documento gerado pelo sistema · lançamento ${lancamento.id} · reserva ${reserva.code}`,
    });

    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        ...headers,
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="recibo-comissao-${reserva.code}.pdf"`,
      },
    });
  } catch (erro) {
    console.error("Erro ao gerar recibo de comissão:", erro);
    return NextResponse.json({ error: "Não foi possível gerar o recibo agora." }, { status: 503, headers });
  }
}

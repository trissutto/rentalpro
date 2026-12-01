/**
 * O dia, numa consulta.
 *
 * Quem entra, quem sai, que faxina tem de ficar pronta e o que está bloqueado
 * estava espalhado entre o Painel, Reservas e Limpeza — três telas para montar
 * a mesma resposta de cada manhã.
 *
 * As datas se comparam no fuso de operação (São Paulo), não em UTC: às 21h de
 * Brasília o UTC já virou o dia, e "hoje" passaria a ser amanhã para quem
 * estivesse olhando a tela.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { operatingToday } from "@/lib/installments";
import { GUEST_INCOME_CATEGORIES } from "@/lib/reservation-finance";
import { roundMoney } from "@/lib/pricing";

const headers = { "Cache-Control": "private, no-store" };

/** Começo e fim do dia em São Paulo, como instantes UTC. */
function limitesDoDia(dia: string): { inicio: Date; fim: Date } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return null;
  // Itanhaém é UTC−3 o ano todo (não há mais horário de verão no Brasil).
  const inicio = new Date(`${dia}T00:00:00.000-03:00`);
  const fim = new Date(`${dia}T23:59:59.999-03:00`);
  return Number.isNaN(inicio.getTime()) ? null : { inicio, fim };
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const pedido = new URL(req.url).searchParams.get("data");
  const dia = pedido && /^\d{4}-\d{2}-\d{2}$/.test(pedido) ? pedido : operatingToday();
  const limites = limitesDoDia(dia);
  if (!limites) return NextResponse.json({ error: "Data inválida." }, { status: 400, headers });
  const { inicio, fim } = limites;

  const vivas = { notIn: ["CANCELLED", "CANCELED"] };
  const reservaSelect = {
    id: true, code: true, guestName: true, guestPhone: true, guestCount: true,
    checkIn: true, checkOut: true, nights: true, totalAmount: true,
    status: true, paymentStatus: true, checkInCompleted: true,
    property: { select: { id: true, name: true, address: true, checkInTime: true, checkOutTime: true } },
  };

  const [entradas, saidas, faxinas, bloqueios, hospedados] = await Promise.all([
    prisma.reservation.findMany({
      where: { checkIn: { gte: inicio, lte: fim }, status: vivas },
      select: reservaSelect,
      orderBy: { property: { name: "asc" } },
    }),
    prisma.reservation.findMany({
      where: { checkOut: { gte: inicio, lte: fim }, status: vivas },
      select: reservaSelect,
      orderBy: { property: { name: "asc" } },
    }),
    prisma.cleaning.findMany({
      where: {
        OR: [
          { scheduledDate: { gte: inicio, lte: fim } },
          // Faxina atrasada de outro dia continua sendo problema de hoje.
          { status: { in: ["PENDING", "IN_PROGRESS", "LATE"] }, scheduledDate: { lt: inicio } },
        ],
      },
      select: {
        id: true, status: true, scheduledDate: true, deadline: true, startedAt: true, completedAt: true, notes: true,
        property: { select: { id: true, name: true, address: true } },
        cleaner: { select: { id: true, name: true, phone: true } },
        reservation: { select: { id: true, code: true, guestName: true } },
      },
      orderBy: { scheduledDate: "asc" },
    }),
    prisma.dateBlock.findMany({
      where: { startDate: { lte: fim }, endDate: { gte: inicio } },
      select: { id: true, reason: true, type: true, startDate: true, endDate: true, property: { select: { id: true, name: true } } },
      orderBy: { startDate: "asc" },
    }),
    // Quem está na casa hoje sem entrar nem sair: útil para saber o que está ocupado.
    prisma.reservation.findMany({
      where: { checkIn: { lt: inicio }, checkOut: { gt: fim }, status: vivas },
      select: reservaSelect,
      orderBy: { property: { name: "asc" } },
    }),
  ]);

  // Quanto falta receber de quem entra hoje: é a conversa da portaria.
  const idsEntradas = entradas.map(reserva => reserva.id);
  const recebido = idsEntradas.length
    ? new Map(
        (await prisma.financialTransaction.groupBy({
          by: ["reservationId"],
          where: { reservationId: { in: idsEntradas }, type: "INCOME", isPaid: true, category: { in: [...GUEST_INCOME_CATEGORIES] } },
          _sum: { amount: true },
        })).map(linha => [linha.reservationId!, linha._sum.amount ?? 0]),
      )
    : new Map<string, number>();

  const comSaldo = entradas.map(reserva => {
    const pago = roundMoney(recebido.get(reserva.id) ?? 0);
    return { ...reserva, pago, falta: roundMoney(Math.max(0, reserva.totalAmount - pago)) };
  });

  const atrasadas = faxinas.filter(faxina => faxina.status === "LATE"
    || (faxina.status !== "DONE" && faxina.deadline && faxina.deadline < new Date()));

  return NextResponse.json({
    dia,
    hoje: operatingToday(),
    entradas: comSaldo,
    saidas,
    hospedados,
    faxinas,
    bloqueios,
    resumo: {
      entradas: entradas.length,
      saidas: saidas.length,
      hospedados: hospedados.length,
      faxinas: faxinas.length,
      faxinasAtrasadas: atrasadas.length,
      semFaxineira: faxinas.filter(faxina => !faxina.cleaner && faxina.status !== "DONE").length,
      aReceberNaEntrada: roundMoney(comSaldo.reduce((soma, reserva) => soma + reserva.falta, 0)),
      checkInPendente: entradas.filter(reserva => !reserva.checkInCompleted).length,
    },
  }, { headers });
}

/**
 * Cobrança: o que está vencido, o que vence e o que nunca andou.
 *
 * O GET monta o painel. O POST manda a mensagem — sempre por ação de alguém,
 * nunca sozinho: a régua automática que já existe (`api/cron/whatsapp`) avisa
 * 3 dias antes do vencimento, e esta porta é para quando se decide cobrar.
 *
 * Proprietário não entra: cobrança é operação interna da administradora.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { montarCobranca, type ReservaCobranca } from "@/lib/cobranca";
import { GUEST_INCOME_CATEGORIES } from "@/lib/reservation-finance";
import { parseInstallmentPlan, operatingToday } from "@/lib/installments";
import { createGuestLink } from "@/lib/guest-access";
import { enviarModelo, formatCurrency, formatDate } from "@/lib/whatsapp";
import { registrar } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

/** Quanto cada reserva já recebeu, numa soma só. */
async function pagoPorReserva(ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const somas = await prisma.financialTransaction.groupBy({
    by: ["reservationId"],
    where: { reservationId: { in: ids }, type: "INCOME", isPaid: true, category: { in: [...GUEST_INCOME_CATEGORIES] } },
    _sum: { amount: true },
  });
  return new Map(somas.map(linha => [linha.reservationId!, linha._sum.amount ?? 0]));
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const query = new URL(req.url).searchParams;
  const janelaDias = Math.min(90, Math.max(1, Math.floor(Number(query.get("janela")) || 15)));

  const reservas = (await prisma.reservation.findMany({
    where: {
      paymentStatus: { notIn: ["PAID", "REVIEW"] },
      status: { notIn: ["CANCELLED", "CANCELED", "PAYMENT_REVIEW", "CHECKED_OUT"] },
    },
    select: {
      id: true, code: true, guestName: true, guestPhone: true, checkIn: true, checkOut: true,
      totalAmount: true, paymentStatus: true, status: true, installmentData: true, createdAt: true,
      property: { select: { id: true, name: true } },
    },
    orderBy: { checkIn: "asc" },
    take: 500,
  })) as ReservaCobranca[];

  const { linhas, resumo } = montarCobranca(reservas, await pagoPorReserva(reservas.map(r => r.id)), { janelaDias });

  return NextResponse.json({ linhas, resumo, janelaDias, hoje: operatingToday() }, { headers });
}

/**
 * POST — manda a mensagem de cobrança por WhatsApp.
 *
 * `seq` cobra uma parcela específica; sem `seq`, manda o link com o saldo em
 * aberto. Não grava "já cobrei" na reserva de propósito: a régua automática
 * usa a sua própria marca, e misturar as duas faria o lembrete de 3 dias
 * deixar de sair porque alguém cobrou à mão antes.
 */
export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  let corpo: { reservaId?: unknown; seq?: unknown };
  try {
    corpo = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
  }

  const reservaId = typeof corpo.reservaId === "string" ? corpo.reservaId : "";
  const seq = corpo.seq === undefined || corpo.seq === null ? undefined : Number(corpo.seq);
  if (!reservaId) return NextResponse.json({ error: "Informe a reserva." }, { status: 400, headers });
  if (seq !== undefined && !Number.isInteger(seq)) {
    return NextResponse.json({ error: "Parcela inválida." }, { status: 400, headers });
  }

  const reserva = await prisma.reservation.findUnique({
    where: { id: reservaId },
    select: {
      id: true, code: true, guestName: true, guestPhone: true, checkIn: true, checkOut: true,
      totalAmount: true, paymentStatus: true, status: true, installmentData: true,
      property: { select: { name: true } },
    },
  });
  if (!reserva) return NextResponse.json({ error: "Reserva não encontrada." }, { status: 404, headers });
  if (!reserva.guestPhone) {
    return NextResponse.json({ error: "Esta reserva não tem telefone cadastrado." }, { status: 409, headers });
  }
  if (reserva.paymentStatus === "PAID") {
    return NextResponse.json({ error: "Esta reserva já está quitada." }, { status: 409, headers });
  }
  if (["CANCELLED", "CANCELED"].includes(reserva.status)) {
    return NextResponse.json({ error: "Reserva cancelada." }, { status: 409, headers });
  }

  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || "";
  let link: string;
  try {
    link = createGuestLink(reserva, `/pagar/${reserva.code}`, baseUrl || undefined);
  } catch {
    return NextResponse.json({ error: "Link de hóspede não configurado no servidor." }, { status: 503, headers });
  }

  let resultado;
  let descricao: string;

  if (seq !== undefined) {
    const plano = parseInstallmentPlan(reserva.installmentData);
    const item = plano?.items.find(parte => parte.seq === seq);
    if (!item) return NextResponse.json({ error: "Parcela não encontrada." }, { status: 404, headers });
    if (item.paid) return NextResponse.json({ error: "Esta parcela já está paga." }, { status: 409, headers });
    descricao = `parcela ${item.label}`;
    resultado = await enviarModelo("cobranca_parcela", reserva.guestPhone, {
      hospede: reserva.guestName,
      codigo: reserva.code,
      parcela: item.label,
      valor: formatCurrency(item.amount),
      vencimento: formatDate(new Date(item.dueDate + "T12:00:00")),
      linkPagamento: link,
    });
  } else {
    const pago = (await pagoPorReserva([reserva.id])).get(reserva.id) ?? 0;
    const saldo = Math.round(Math.max(0, reserva.totalAmount - pago) * 100) / 100;
    if (saldo <= 0) return NextResponse.json({ error: "Não há saldo em aberto." }, { status: 409, headers });
    descricao = `link de pagamento (${formatCurrency(saldo)})`;
    resultado = await enviarModelo("link_pagamento", reserva.guestPhone, {
      hospede: reserva.guestName,
      imovel: reserva.property.name,
      codigo: reserva.code,
      saldo: formatCurrency(saldo),
      linkPagamento: link,
    });
  }

  if (!resultado.ok) {
    return NextResponse.json({ error: resultado.erro ?? "Não foi possível enviar a mensagem." }, { status: 502, headers });
  }

  await registrar(prisma, {
    entity: "reservation",
    entityId: reserva.id,
    action: "update",
    field: "cobranca",
    summary: resultado.simulado
      ? `Cobrança preparada (${descricao}) — WhatsApp não configurado, nada foi enviado`
      : `Cobrança enviada por WhatsApp: ${descricao}`,
    user,
  });

  // `simulado` vai para a tela: sem credencial de WhatsApp nada saiu, e dizer
  // "enviado" nesse caso faria alguém parar de cobrar acreditando que cobrou.
  return NextResponse.json({ ok: true, simulado: resultado.simulado, descricao }, { headers });
}

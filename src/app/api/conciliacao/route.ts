/**
 * Conciliação: o dinheiro que não fecha.
 *
 * Quando entra valor a mais, a menos ou fora do padrão, o sistema recusa a
 * baixa automática — e com razão: confirmar um pagamento divergente é como
 * dizer que está tudo certo quando não está. O problema era que não existia
 * NENHUMA tela para resolver depois. A reserva ficava em "conferência" e o
 * lançamento em "PAYMENT_REVIEW", e quem mexia no sistema não tinha onde ver
 * nem o que fazer.
 *
 * Esta porta junta os quatro casos que aparecem na prática, cada um com o
 * motivo escrito:
 *
 * 1. reserva em conferência — o gateway confirmou dinheiro fora das condições
 *    de confirmação automática;
 * 2. recebido a MAIS que o total da reserva;
 * 3. marcada como paga sem o recebimento todo lançado;
 * 4. recebimento sem reserva — lançamento de entrada solto no razão.
 *
 * O que ela NÃO faz: resolver sozinha. Divergência de dinheiro se resolve
 * olhando o extrato, e o sistema serve para mostrar o que olhar.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { GUEST_INCOME_CATEGORIES } from "@/lib/reservation-finance";
import { roundMoney } from "@/lib/pricing";

const headers = { "Cache-Control": "private, no-store" };

export type TipoDivergencia = "EM_CONFERENCIA" | "RECEBIDO_A_MAIS" | "PAGA_SEM_RECEBIMENTO" | "SEM_RESERVA";

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const reservas = await prisma.reservation.findMany({
    where: { status: { notIn: ["CANCELLED", "CANCELED"] } },
    select: {
      id: true, code: true, guestName: true, guestPhone: true, checkIn: true, checkOut: true,
      totalAmount: true, status: true, paymentStatus: true, paymentMethod: true, paidAt: true,
      property: { select: { id: true, name: true } },
      transactions: {
        where: { type: "INCOME" },
        select: { id: true, category: true, description: true, amount: true, isPaid: true, paidAt: true },
      },
    },
    orderBy: { checkIn: "desc" },
    take: 2000,
  });

  const linhas: {
    tipo: TipoDivergencia;
    reservaId: string | null;
    code: string | null;
    hospede: string | null;
    telefone: string | null;
    imovel: string | null;
    total: number | null;
    recebido: number;
    diferenca: number;
    paymentStatus: string | null;
    status: string | null;
    motivo: string;
    oQueFazer: string;
    lancamentos: { id: string; categoria: string; descricao: string; valor: number; pago: boolean }[];
  }[] = [];

  for (const reserva of reservas) {
    const recebido = roundMoney(
      reserva.transactions
        .filter(linha => linha.isPaid && (GUEST_INCOME_CATEGORIES as readonly string[]).includes(linha.category))
        .reduce((soma, linha) => soma + linha.amount, 0),
    );
    const diferenca = roundMoney(recebido - reserva.totalAmount);
    const lancamentos = reserva.transactions.map(linha => ({
      id: linha.id, categoria: linha.category, descricao: linha.description,
      valor: roundMoney(linha.amount), pago: linha.isPaid,
    }));

    const base = {
      reservaId: reserva.id, code: reserva.code, hospede: reserva.guestName, telefone: reserva.guestPhone,
      imovel: reserva.property.name, total: roundMoney(reserva.totalAmount), recebido, diferenca,
      paymentStatus: reserva.paymentStatus, status: reserva.status, lancamentos,
    };

    if (reserva.paymentStatus === "REVIEW" || reserva.status === "PAYMENT_REVIEW") {
      linhas.push({
        ...base,
        tipo: "EM_CONFERENCIA",
        motivo: "O gateway confirmou dinheiro fora das condições de confirmação automática "
          + "(valor diferente, cobrança repetida, estorno ou data vencida).",
        oQueFazer: "Confira no extrato do gateway e, se estiver certo, resolva a revisão na reserva. "
          + "Se houver dinheiro a devolver, o estorno é feito no gateway, nunca aqui.",
      });
      continue;
    }

    if (diferenca > 0.01) {
      linhas.push({
        ...base,
        tipo: "RECEBIDO_A_MAIS",
        motivo: `Entrou ${diferenca.toFixed(2)} a mais do que o total da reserva.`,
        oQueFazer: "Costuma ser cobrança em duplicidade ou pagamento de outra reserva lançado aqui. "
          + "Devolva pelo gateway ou mova o lançamento para a reserva certa.",
      });
      continue;
    }

    if (reserva.paymentStatus === "PAID" && diferenca < -0.01) {
      linhas.push({
        ...base,
        tipo: "PAGA_SEM_RECEBIMENTO",
        motivo: `A reserva está marcada como quitada, mas só ${recebido.toFixed(2)} de `
          + `${reserva.totalAmount.toFixed(2)} aparecem lançados.`,
        oQueFazer: "Ou falta lançar um recebimento, ou a reserva foi quitada antes de o dinheiro entrar. "
          + "O extrato do período sai errado nos dois casos.",
      });
    }
  }

  // Recebimento solto: entrada no razão sem reserva nenhuma.
  const soltos = await prisma.financialTransaction.findMany({
    where: {
      type: "INCOME",
      reservationId: null,
      category: { in: [...GUEST_INCOME_CATEGORIES] },
    },
    select: {
      id: true, category: true, description: true, amount: true, isPaid: true, paidAt: true, createdAt: true,
      property: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: 200,
  });

  for (const solto of soltos) {
    linhas.push({
      tipo: "SEM_RESERVA",
      reservaId: null,
      code: null,
      hospede: null,
      telefone: null,
      imovel: solto.property?.name ?? null,
      total: null,
      recebido: roundMoney(solto.amount),
      diferenca: roundMoney(solto.amount),
      paymentStatus: null,
      status: null,
      motivo: "Recebimento lançado sem reserva.",
      oQueFazer: "Identifique de quem é e aponte para a reserva, ou reclassifique como outra receita.",
      lancamentos: [{
        id: solto.id, categoria: solto.category, descricao: solto.description,
        valor: roundMoney(solto.amount), pago: solto.isPaid,
      }],
    });
  }

  // Maior divergência primeiro: é onde há mais dinheiro em jogo.
  linhas.sort((a, b) => Math.abs(b.diferenca) - Math.abs(a.diferenca));

  const somar = (tipo: TipoDivergencia) => {
    const alvo = linhas.filter(linha => linha.tipo === tipo);
    return { quantidade: alvo.length, valor: roundMoney(alvo.reduce((soma, l) => soma + Math.abs(l.diferenca), 0)) };
  };

  return NextResponse.json({
    linhas,
    resumo: {
      total: linhas.length,
      emConferencia: somar("EM_CONFERENCIA"),
      recebidoAMais: somar("RECEBIDO_A_MAIS"),
      pagaSemRecebimento: somar("PAGA_SEM_RECEBIMENTO"),
      semReserva: somar("SEM_RESERVA"),
    },
    podeResolver: user.role === "ADMIN",
  }, { headers });
}

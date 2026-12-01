/**
 * Dinheiro de uma reserva, lido do razão financeiro.
 *
 * Fica separado de `payment-integrity.ts` de propósito: a lista de reservas e o
 * painel de comissões só precisam saber quanto entrou, e não devem carregar o
 * módulo que fala com os gateways de pagamento para descobrir isso.
 */
import type { Prisma } from "@prisma/client";

/** Recebimentos do hóspede que contam como pagamento da reserva. */
export const GUEST_INCOME_CATEGORIES = [
  "RESERVATION_INCOME",
  "INSTALLMENT",
  // Recebimento avulso, fora de plano de parcelamento: meio sinal, um reforco
  // de valor combinado por telefone. Antes nao havia onde lancar e a baixa
  // parcial ficava fora do sistema.
  "PARTIAL_PAYMENT",
  "PAYMENT_REVIEW",
] as const;

export function isGuestIncome(entry: { type: string; category: string; isPaid: boolean }): boolean {
  return entry.type === "INCOME" && entry.isPaid && (GUEST_INCOME_CATEGORIES as readonly string[]).includes(entry.category);
}

/** Quanto o hóspede efetivamente pagou, pela soma das receitas baixadas. */
export async function guestPaidAmount(tx: Prisma.TransactionClient, reservationId: string): Promise<number> {
  const paid = await tx.financialTransaction.aggregate({
    where: { reservationId, type: "INCOME", isPaid: true, category: { in: [...GUEST_INCOME_CATEGORIES] } },
    _sum: { amount: true },
  });
  return paid._sum.amount ?? 0;
}

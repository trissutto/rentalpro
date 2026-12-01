/**
 * Comissão do colaborador que fechou a locação.
 *
 * Regras de negócio definidas pelo usuário em 01/12/2026:
 *  · Base de cálculo: total da reserva MENOS a taxa de limpeza.
 *  · Percentual: vem do cadastro do colaborador (`users.commissionRate`) e é
 *    congelado na reserva (`collaboratorRate`) — mudar a taxa do cadastro não
 *    reescreve o que já foi combinado numa reserva antiga.
 *  · A comissão só fica DEVIDA quando o hóspede pagou 100% da reserva.
 *  · Colaborador pode ser qualquer usuário ativo do sistema.
 *
 * "Já recebeu?" não é um campo booleano na reserva: é o lançamento financeiro
 * EXPENSE/AGENT_COMMISSION com `payeeUserId` apontando para o colaborador.
 * `isPaid`/`paidAt` desse lançamento são a única resposta — o mesmo desenho já
 * usado no repasse ao proprietário (OWNER_REPASSE).
 */
import type { Prisma } from "@prisma/client";
import { roundMoney } from "./pricing";
import { assertAberto } from "./fechamento";

export const AGENT_COMMISSION = "AGENT_COMMISSION";

export class CommissionError extends Error {
  constructor(message: string, public readonly status = 409) { super(message); this.name = "CommissionError"; }
}

/** NONE = sem colaborador ou sem valor · FORECAST = prevista, hóspede ainda não pagou tudo
 *  · PAYABLE = devida, aguardando repasse · PAID = colaborador já recebeu · VOID = reserva cancelada */
export type CommissionStatus = "NONE" | "FORECAST" | "PAYABLE" | "PAID" | "VOID";

export const COMMISSION_STATUS_LABEL: Record<CommissionStatus, string> = {
  NONE: "Sem comissão",
  FORECAST: "Prevista",
  PAYABLE: "A pagar",
  PAID: "Paga",
  VOID: "Cancelada",
};

export function parseCommissionRate(value: unknown, field = "A taxa de comissão"): number {
  const rate = typeof value === "string" ? Number(value.replace(",", ".")) : value;
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new CommissionError(field + " deve ser um percentual entre 0 e 100.", 400);
  }
  return roundMoney(rate);
}

/** Base da comissão: o que sobra do total depois de separar a limpeza. */
export function commissionBase(totalAmount: number, cleaningFee: number): number {
  if (![totalAmount, cleaningFee].every(value => Number.isFinite(value) && value >= 0)) {
    throw new CommissionError("Valores da reserva inválidos para calcular comissão.", 422);
  }
  return roundMoney(Math.max(0, totalAmount - cleaningFee));
}

export function calculateCollaboratorCommission(totalAmount: number, cleaningFee: number, rate: number): number {
  return roundMoney(commissionBase(totalAmount, cleaningFee) * parseCommissionRate(rate) / 100);
}

export interface CommissionReservation {
  status: string;
  paymentStatus: string;
  collaboratorId: string | null;
  collaboratorCommission: number;
}

/** Devida só depois do pagamento integral do hóspede, e nunca em reserva cancelada. */
export function isCommissionDue(reservation: Pick<CommissionReservation, "status" | "paymentStatus">): boolean {
  return reservation.paymentStatus === "PAID" && reservation.status !== "CANCELLED";
}

export function commissionStatus(
  reservation: CommissionReservation,
  ledger?: { isPaid: boolean } | null,
): CommissionStatus {
  if (ledger?.isPaid) return "PAID";
  if (!reservation.collaboratorId || !(reservation.collaboratorCommission > 0)) return "NONE";
  if (reservation.status === "CANCELLED") return "VOID";
  return isCommissionDue(reservation) ? "PAYABLE" : "FORECAST";
}

const ledgerSelect = {
  id: true, code: true, propertyId: true, status: true, paymentStatus: true, paidAt: true,
  collaboratorId: true, collaboratorCommission: true,
  collaborator: { select: { name: true } },
} satisfies Prisma.ReservationSelect;

/**
 * Alinha o razão financeiro ao estado da reserva. Chamado depois de criar ou
 * alterar reserva e depois de qualquer confirmação de pagamento.
 *
 * Comissão já paga nunca é reescrita nem apagada: dinheiro que saiu do caixa
 * continua lançado. Enquanto não é devida, não existe obrigação no financeiro —
 * a comissão "prevista" é derivada da reserva, não lançada como despesa.
 */
export async function syncCommissionLedger(
  tx: Prisma.TransactionClient,
  reservationId: string,
  actingUserId?: string | null,
): Promise<void> {
  const reservation = await tx.reservation.findUnique({ where: { id: reservationId }, select: ledgerSelect });
  if (!reservation) return;
  const existing = await tx.financialTransaction.findMany({
    where: { reservationId, category: AGENT_COMMISSION }, orderBy: { createdAt: "asc" },
  });
  if (existing.some(entry => entry.isPaid)) return;
  const due = isCommissionDue(reservation) && !!reservation.collaboratorId && reservation.collaboratorCommission > 0;
  if (!due) {
    if (existing.length) await tx.financialTransaction.deleteMany({ where: { id: { in: existing.map(entry => entry.id) } } });
    return;
  }
  const data = {
    reservationId, propertyId: reservation.propertyId, type: "EXPENSE", category: AGENT_COMMISSION,
    description: "Comissão " + (reservation.collaborator?.name ?? "colaborador") + " — reserva " + reservation.code,
    amount: reservation.collaboratorCommission, payeeUserId: reservation.collaboratorId,
    dueDate: reservation.paidAt ?? new Date(), isPaid: false,
    ...(actingUserId ? { createdById: actingUserId } : {}),
  };
  const [keep, ...duplicates] = existing;
  if (duplicates.length) await tx.financialTransaction.deleteMany({ where: { id: { in: duplicates.map(entry => entry.id) } } });
  if (keep) await tx.financialTransaction.update({ where: { id: keep.id }, data });
  else await tx.financialTransaction.create({ data });
}

/**
 * Baixa da comissão: registra que o colaborador recebeu.
 * Idempotente — uma comissão já paga é devolvida como `alreadyPaid`.
 *
 * `adiantar` paga antes de o hóspede quitar. A regra do negócio é que a
 * comissão só fica devida com o pagamento integral, e ela continua valendo: o
 * adiantamento é exceção pedida de propósito, só por administrador, e fica
 * escrito na descrição do lançamento — quem olhar o caixa depois vê que aquele
 * dinheiro saiu adiantado, não por engano.
 *
 * Reserva cancelada nunca paga, nem adiantado. E adiantamento que já saiu não
 * se desfaz: dinheiro fora do caixa continua lançado.
 */
export async function payCommission(
  tx: Prisma.TransactionClient,
  input: { reservationId: string; userId: string; method: string; notes?: string | null; paidAt?: Date; adiantar?: boolean },
): Promise<{ reservationId: string; code: string; amount: number; transactionId: string; alreadyPaid: boolean; adiantado: boolean }> {
  const reservation = await tx.reservation.findUnique({ where: { id: input.reservationId }, select: ledgerSelect });
  if (!reservation) throw new CommissionError("Reserva não encontrada.", 404);
  if (!reservation.collaboratorId) throw new CommissionError("Reserva " + reservation.code + " não tem colaborador responsável.", 422);
  if (!(reservation.collaboratorCommission > 0)) throw new CommissionError("Reserva " + reservation.code + " não tem valor de comissão.", 422);
  const paid = await tx.financialTransaction.findFirst({ where: { reservationId: reservation.id, category: AGENT_COMMISSION, isPaid: true } });
  if (paid) return { reservationId: reservation.id, code: reservation.code, amount: paid.amount, transactionId: paid.id, alreadyPaid: true, adiantado: false };
  if (reservation.status === "CANCELLED") throw new CommissionError("Reserva " + reservation.code + " está cancelada; a comissão não é devida.");

  const devida = isCommissionDue(reservation);
  if (!devida && input.adiantar !== true) {
    throw new CommissionError("Reserva " + reservation.code + ": a comissão fica devida depois que o hóspede paga 100% da reserva.");
  }

  // Quando é devida, o razão já tem (ou passa a ter) a obrigação lançada.
  if (devida) await syncCommissionLedger(tx, reservation.id, input.userId);
  let entry = await tx.financialTransaction.findFirst({
    where: { reservationId: reservation.id, category: AGENT_COMMISSION, isPaid: false },
  });

  if (!entry && !devida) {
    // Adiantamento: a obrigação ainda não existia no razão de propósito — a
    // comissão prevista é derivada da reserva, não lançada como despesa. Aqui
    // ela nasce já no ato do pagamento.
    entry = await tx.financialTransaction.create({ data: {
      reservationId: reservation.id, propertyId: reservation.propertyId, type: "EXPENSE", category: AGENT_COMMISSION,
      description: "Comissão " + (reservation.collaborator?.name ?? "colaborador") + " — reserva " + reservation.code,
      amount: reservation.collaboratorCommission, payeeUserId: reservation.collaboratorId,
      dueDate: new Date(), isPaid: false, createdById: input.userId,
    } });
  }
  if (!entry) throw new CommissionError("Não foi possível lançar a comissão da reserva " + reservation.code + ".", 503);

  // Mesma trava do repasse: comissao com data em mes fechado mexeria num
  // relatorio ja entregue.
  // A data EFETIVA, nunca null — ver a explicacao em lib/repasse.ts.
  await assertAberto(tx, { paidAt: input.paidAt ?? new Date(), createdAt: null }, "registrar esta comissao");

  const note = input.notes?.trim().slice(0, 500);
  const marca = devida ? "" : " — ADIANTAMENTO (hóspede ainda não quitou)";
  await tx.financialTransaction.update({ where: { id: entry.id }, data: {
    isPaid: true, paidAt: input.paidAt ?? new Date(), createdById: input.userId,
    description: entry.description + " — pago via " + input.method + marca + (note ? " — " + note : ""),
  } });
  return { reservationId: reservation.id, code: reservation.code, amount: entry.amount, transactionId: entry.id, alreadyPaid: false, adiantado: !devida };
}

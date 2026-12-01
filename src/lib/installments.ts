/**
 * Leitura do plano de parcelamento guardado em `reservations.installmentData`.
 *
 * O plano é um JSON gravado na reserva. Aqui ficam as funções de leitura
 * compartilhadas, para que a lista de reservas, o painel de comissões e os
 * relatórios não repitam cada um o seu próprio parser.
 */

export interface InstallmentItem {
  seq: number;
  label: string;
  amount: number;
  dueDate: string;
  paid: boolean;
  paidAt?: string;
  receiptUrl?: string;
}

export interface InstallmentPlan {
  numInstallments: number;
  entryAmount: number;
  installmentAmount: number;
  deadline?: string;
  createdAt?: string;
  items: InstallmentItem[];
}

export interface NextInstallment {
  seq: number;
  label: string;
  amount: number;
  dueDate: string;
  overdue: boolean;
  daysUntilDue: number;
}

/** Hoje no fuso de operação (São Paulo), como "AAAA-MM-DD". */
export function operatingToday(reference = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(reference);
}

export function parseInstallmentPlan(raw: string | null | undefined): InstallmentPlan | null {
  if (!raw) return null;
  try {
    const plan = JSON.parse(raw);
    if (!plan || !Array.isArray(plan.items) || plan.items.length === 0) return null;
    return {
      numInstallments: Number(plan.numInstallments) || plan.items.length,
      entryAmount: Number(plan.entryAmount) || 0,
      installmentAmount: Number(plan.installmentAmount) || 0,
      deadline: typeof plan.deadline === "string" ? plan.deadline : undefined,
      createdAt: typeof plan.createdAt === "string" ? plan.createdAt : undefined,
      items: plan.items.map((item: Record<string, unknown>) => ({
        seq: Number(item.seq),
        label: String(item.label ?? ""),
        amount: Number(item.amount) || 0,
        dueDate: String(item.dueDate ?? "").slice(0, 10),
        paid: item.paid === true,
        paidAt: typeof item.paidAt === "string" ? item.paidAt : undefined,
        receiptUrl: typeof item.receiptUrl === "string" ? item.receiptUrl : undefined,
      })),
    };
  } catch {
    return null;
  }
}

/** Próxima parcela em aberto, com quantos dias faltam (negativo = atrasada). */
export function nextInstallmentDue(raw: string | null | undefined, today = operatingToday()): NextInstallment | null {
  const plan = parseInstallmentPlan(raw);
  if (!plan) return null;
  const pending = plan.items.filter(item => !item.paid && item.dueDate).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const item = pending[0];
  if (!item) return null;
  const days = Math.round((Date.parse(item.dueDate + "T12:00:00Z") - Date.parse(today + "T12:00:00Z")) / 86400000);
  return { seq: item.seq, label: item.label, amount: item.amount, dueDate: item.dueDate, overdue: days < 0, daysUntilDue: days };
}

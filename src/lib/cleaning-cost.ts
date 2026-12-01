/**
 * Custo da faxina no razão financeiro.
 *
 * A categoria `CLEANING_COST` já existia e o lançamento era manual: na prática
 * ficava para trás, e o resultado do mês saía melhor do que foi porque a
 * despesa nunca entrou.
 *
 * Agora a conclusão da faxina lança, e reabrir a faxina estorna — desde que
 * ninguém tenha pago. Despesa já paga não se apaga por mudança de status: isso
 * é conciliação, e quem faz é a administração, à mão, vendo o que aconteceu.
 *
 * O valor vem de `properties.cleaningCost`, que é quanto se PAGA à diarista.
 * Não é o `cleaningFee`, que é quanto se COBRA do hóspede.
 */
import type { Prisma } from "@prisma/client";
import { registrar, type AutorAuditoria, dinheiro } from "./audit";

export const CLEANING_COST = "CLEANING_COST";

/** Quantos itens o modelo de conferência de um imóvel pode ter. */
export const MAX_ITENS_CHECKLIST = 60;

/**
 * Modelo de conferência do imóvel: uma lista de textos.
 *
 * Lança com mensagem clara em vez de salvar lista torta: o modelo é copiado
 * para cada faxina, e um item vazio apareceria como caixinha sem rótulo na mão
 * de quem está limpando a casa.
 */
export function lerModeloChecklist(bruto: unknown): string[] {
  if (bruto === undefined || bruto === null || bruto === "") return [];
  let lista = bruto;
  if (typeof lista === "string") {
    try {
      lista = JSON.parse(lista);
    } catch {
      // Texto solto: uma linha por item é o que se digita na tela.
      lista = (bruto as string).split("\n");
    }
  }
  if (!Array.isArray(lista)) throw new Error("O modelo de conferência deve ser uma lista de itens.");
  const itens = lista
    .map(item => String(item ?? "").trim().slice(0, 160))
    .filter(item => item.length > 0);
  if (itens.length > MAX_ITENS_CHECKLIST) {
    throw new Error(`O modelo de conferência não pode passar de ${MAX_ITENS_CHECKLIST} itens.`);
  }
  // Repetido é engano de digitação: duas caixinhas idênticas não ajudam ninguém.
  return [...new Set(itens)];
}

/** Id fixo por faxina: concluir duas vezes não lança duas despesas. */
export const idDoCusto = (cleaningId: string) => `faxina_${cleaningId}`.slice(0, 60);

export interface LimpezaParaCusto {
  id: string;
  status: string;
  propertyId: string;
  cleanerId: string | null;
  reservationId: string | null;
  scheduledDate: Date | string;
  property: { id: string; name: string; cleaningCost: number };
}

/**
 * Acerta o lançamento de custo conforme a situação da faxina.
 *
 * Devolve o que fez, para quem chamou poder contar na resposta e no histórico.
 */
export async function lancamentoDaLimpeza(
  tx: Prisma.TransactionClient,
  limpeza: LimpezaParaCusto,
  user?: AutorAuditoria | null,
): Promise<{ acao: "lancado" | "estornado" | "mantido" | "nenhum"; valor?: number; motivo?: string }> {
  const id = idDoCusto(limpeza.id);
  const existente = await tx.financialTransaction.findUnique({ where: { id } });

  if (limpeza.status === "DONE") {
    const valor = Math.round((Number(limpeza.property.cleaningCost) || 0) * 100) / 100;
    if (valor <= 0) {
      return { acao: "nenhum", motivo: "O imóvel está sem custo de limpeza cadastrado." };
    }
    if (existente) {
      // Já existe. Atualizar só o que não falseia histórico: a diarista, se a
      // faxina trocou de mão antes de ser paga. Valor pago não se mexe.
      if (!existente.isPaid && existente.payeeCleanerId !== limpeza.cleanerId) {
        await tx.financialTransaction.update({ where: { id }, data: { payeeCleanerId: limpeza.cleanerId } });
      }
      return { acao: "mantido", valor: existente.amount };
    }
    await tx.financialTransaction.create({
      data: {
        id,
        reservationId: limpeza.reservationId,
        propertyId: limpeza.propertyId,
        type: "EXPENSE",
        category: CLEANING_COST,
        description: `Limpeza — ${limpeza.property.name}`,
        amount: valor,
        dueDate: new Date(limpeza.scheduledDate),
        isPaid: false,
        payeeCleanerId: limpeza.cleanerId,
        createdById: user?.id ?? null,
      },
    });
    await registrar(tx, {
      entity: "cleaning",
      entityId: limpeza.id,
      action: "create",
      field: "custo",
      after: valor,
      summary: `Custo da limpeza lançado: ${dinheiro(valor)} — ${limpeza.property.name}`,
      user,
    });
    return { acao: "lancado", valor };
  }

  // Faxina reaberta: estorna o custo se ainda não foi pago.
  if (existente && !existente.isPaid) {
    await tx.financialTransaction.delete({ where: { id } });
    await registrar(tx, {
      entity: "cleaning",
      entityId: limpeza.id,
      action: "delete",
      field: "custo",
      before: existente.amount,
      summary: `Custo da limpeza estornado (faxina reaberta): ${dinheiro(existente.amount)}`,
      user,
    });
    return { acao: "estornado", valor: existente.amount };
  }

  if (existente?.isPaid) {
    return { acao: "mantido", valor: existente.amount, motivo: "O custo já foi pago e não se apaga por mudança de situação." };
  }

  return { acao: "nenhum" };
}

/**
 * Fechamento mensal.
 *
 * Nada impedia alterar um lançamento de um mês já conferido. Depois de o
 * contador fechar março e o proprietário receber o extrato, mexer num valor de
 * março faz o relatório de hoje discordar do que já foi entregue — e ninguém
 * descobre, porque o relatório é gerado na hora.
 *
 * O desenho é o mais simples que resolve: uma data limite. Tudo com data até
 * ela está fechado. Não há "reabrir março e deixar abril fechado", porque
 * fechamento com buracos é pior que nenhum: alguém sempre acha que o mês
 * estava fechado quando não estava.
 *
 * Reabrir é possível, mas é um ato: só administrador, e fica na auditoria com
 * o nome de quem reabriu. Reabrir sem rastro é o mesmo que não ter travado.
 */
import type { Prisma } from "@prisma/client";

export const CHAVE_FECHAMENTO = "financeiro_fechado_ate";

export class FechamentoError extends Error {
  constructor(message: string, public readonly status = 409) {
    super(message);
    this.name = "FechamentoError";
  }
}

const DIA = /^\d{4}-\d{2}-\d{2}$/;

export function validarFechamento(valor: unknown): string | null {
  if (valor === null || valor === "" || valor === undefined) return null;
  if (typeof valor !== "string" || !DIA.test(valor)) throw new FechamentoError("Informe a data no formato AAAA-MM-DD.", 400);
  const quando = new Date(valor + "T00:00:00.000Z");
  if (Number.isNaN(quando.getTime()) || quando.toISOString().slice(0, 10) !== valor) {
    throw new FechamentoError("Data inválida.", 400);
  }
  return valor;
}

/** Até quando o financeiro está fechado. `null` = nada fechado. */
export async function fechadoAte(tx: Prisma.TransactionClient): Promise<string | null> {
  const linha = await tx.setting.findUnique({ where: { key: CHAVE_FECHAMENTO } });
  if (!linha?.value || !DIA.test(linha.value)) return null;
  return linha.value;
}

/**
 * A data cai em período fechado?
 *
 * Compara o DIA, em UTC, porque é assim que o sistema guarda data de
 * calendário e de vencimento. Comparar instantes faria o último dia do mês
 * fechado escapar da trava por três horas de fuso.
 */
export function estaFechado(data: Date | string | null | undefined, limite: string | null): boolean {
  if (!limite || !data) return false;
  const dia = (typeof data === "string" ? data : data.toISOString()).slice(0, 10);
  return dia <= limite;
}

export interface LancamentoParaTrava {
  id?: string;
  dueDate?: Date | null;
  paidAt?: Date | null;
  createdAt?: Date | null;
  description?: string;
}

/**
 * Recusa mexer num lançamento de mês fechado.
 *
 * Qual data vale: a do PAGAMENTO quando existe, porque é a data que entrou no
 * relatório; senão o vencimento; senão o lançamento. É a mesma ordem que os
 * relatórios usam para dizer em que mês a linha caiu.
 */
export function dataDeCompetencia(lancamento: LancamentoParaTrava): Date | null {
  return lancamento.paidAt ?? lancamento.dueDate ?? lancamento.createdAt ?? null;
}

export async function assertAberto(
  tx: Prisma.TransactionClient,
  lancamento: LancamentoParaTrava,
  acao = "alterar este lançamento",
): Promise<void> {
  const limite = await fechadoAte(tx);
  if (!limite) return;
  const competencia = dataDeCompetencia(lancamento);
  if (!estaFechado(competencia, limite)) return;
  const dia = competencia!.toISOString().slice(0, 10).split("-").reverse().join("/");
  throw new FechamentoError(
    `O financeiro está fechado até ${limite.split("-").reverse().join("/")}, e este lançamento é de ${dia}. `
    + `Para ${acao}, reabra o período em Configurações.`,
  );
}

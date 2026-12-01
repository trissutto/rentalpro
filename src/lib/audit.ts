/**
 * Trilha de auditoria.
 *
 * Nenhuma alteração de preço, data, status ou perfil ficava registrada. Em
 * divergência com hóspede ou proprietário não havia a que recorrer, e uma
 * mudança de perfil de acesso não deixava rastro nenhum.
 *
 * Duas decisões que valem explicação:
 *
 * 1. O nome do autor fica COPIADO na linha, não só o id. Se a conta for
 *    apagada, o registro continua dizendo quem fez — é justamente o caso em
 *    que alguém mais quer olhar.
 *
 * 2. Gravar auditoria nunca derruba a operação. Se o registro falhar, a
 *    reserva ainda precisa ser salva. Mas a falha vai para o log do servidor:
 *    uma trilha que some em silêncio é pior que trilha nenhuma, porque passa a
 *    impressão de estar completa.
 */
import type { Prisma, PrismaClient } from "@prisma/client";

export type DbAuditavel = PrismaClient | Prisma.TransactionClient;

export interface AutorAuditoria {
  id?: string | null;
  name?: string | null;
}

export type AcaoAuditoria = "create" | "update" | "delete";

export interface Registro {
  entity: string;
  entityId: string;
  action: AcaoAuditoria;
  field?: string | null;
  before?: unknown;
  after?: unknown;
  summary: string;
  user?: AutorAuditoria | null;
}

const LIMITE_VALOR = 500;
const LIMITE_RESUMO = 500;

/** Valor legível e curto. `null`/`undefined` viram vazio, não "null". */
export function paraTexto(valor: unknown): string | null {
  if (valor === null || valor === undefined) return null;
  if (valor instanceof Date) return valor.toISOString();
  if (typeof valor === "object") {
    try {
      return JSON.stringify(valor).slice(0, LIMITE_VALOR);
    } catch {
      return "[não serializável]";
    }
  }
  return String(valor).slice(0, LIMITE_VALOR);
}

/** Grava uma linha. Nunca lança. */
export async function registrar(db: DbAuditavel, registro: Registro): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        entity: registro.entity,
        entityId: registro.entityId,
        action: registro.action,
        field: registro.field ?? null,
        before: paraTexto(registro.before),
        after: paraTexto(registro.after),
        summary: registro.summary.slice(0, LIMITE_RESUMO),
        userId: registro.user?.id ?? null,
        userName: registro.user?.name?.trim() || "Sistema",
      },
    });
  } catch (erro) {
    console.error("[auditoria] não foi possível registrar:", registro.entity, registro.entityId, erro);
  }
}

/** Grava várias linhas. Nunca lança. */
export async function registrarVarios(db: DbAuditavel, registros: Registro[]): Promise<void> {
  for (const registro of registros) await registrar(db, registro);
}

export interface CampoAuditado {
  /** Nome do campo no banco. */
  campo: string;
  /** Como o campo se chama para quem lê o histórico. */
  rotulo: string;
  /** Como mostrar o valor (dinheiro, data, situação…). */
  formatar?: (valor: unknown) => string;
}

const iguais = (a: unknown, b: unknown) => {
  if (a instanceof Date || b instanceof Date) {
    const x = a instanceof Date ? a.getTime() : Date.parse(String(a));
    const y = b instanceof Date ? b.getTime() : Date.parse(String(b));
    if (Number.isFinite(x) && Number.isFinite(y)) return x === y;
  }
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return (a ?? null) === (b ?? null);
};

const mostrar = (valor: unknown, campo: CampoAuditado) => {
  if (valor === null || valor === undefined || valor === "") return "vazio";
  return campo.formatar ? campo.formatar(valor) : String(valor);
};

/**
 * Compara antes e depois e devolve uma linha por campo que mudou.
 *
 * Campo que não está em `campos` é ignorado: a trilha serve para o que alguém
 * vai querer conferir, e `updatedAt` mudando em toda gravação só faria ruído.
 */
export function diferencas(
  antes: Record<string, unknown>,
  depois: Record<string, unknown>,
  campos: CampoAuditado[],
  contexto: { entity: string; entityId: string; user?: AutorAuditoria | null },
): Registro[] {
  const registros: Registro[] = [];
  for (const campo of campos) {
    if (!(campo.campo in depois)) continue;
    const valorAntes = antes[campo.campo];
    const valorDepois = depois[campo.campo];
    if (iguais(valorAntes, valorDepois)) continue;
    registros.push({
      entity: contexto.entity,
      entityId: contexto.entityId,
      action: "update",
      field: campo.campo,
      before: valorAntes,
      after: valorDepois,
      summary: `${campo.rotulo}: ${mostrar(valorAntes, campo)} → ${mostrar(valorDepois, campo)}`,
      user: contexto.user,
    });
  }
  return registros;
}

export const dinheiro = (valor: unknown) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(valor) || 0);

/**
 * Data de calendario (check-in, check-out, vencimento) na trilha.
 *
 * Em UTC de proposito: estes campos sao guardados a meia-noite UTC e o dia UTC
 * e o dia da reserva. Formatar no fuso do servidor faria "04/03 -> 04/03" numa
 * mudanca real de check-out, e um historico que diz que nada mudou e pior que
 * nenhum historico.
 */
export const data = (valor: unknown) => {
  const quando = valor instanceof Date ? valor : new Date(String(valor));
  return Number.isNaN(quando.getTime())
    ? String(valor)
    : quando.toLocaleDateString("pt-BR", { timeZone: "UTC" });
};

export const porcentagem = (valor: unknown) => `${Number(valor) || 0}%`;

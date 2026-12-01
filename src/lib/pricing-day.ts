/**
 * Preço dia a dia.
 *
 * O preço vem de regras, e era isso o problema: mexer num feriado específico
 * obrigava a criar outra regra, com nome, tipo, prioridade e período — para
 * mudar uma diária.
 *
 * A solução não é um modelo novo de preço. É uma regra de UM DIA, que a tela
 * cria, edita e apaga sem pedir nada disso. Por que não uma tabela nova:
 *
 * · o cálculo de preço continua num lugar só (`lib/pricing.ts`). Um segundo
 *   caminho de override seria o tipo de coisa que, meses depois, faz a cotação
 *   da tela discordar da cotação da reserva;
 * · o override aparece na lista de regras, onde alguém vai procurar quando o
 *   preço de um dia não fizer sentido;
 * · o histórico de preço do dia é o histórico da regra.
 *
 * A prioridade é alta de propósito: um preço posto à mão para um dia específico
 * ganha de qualquer regra de fim de semana, temporada ou feriado. Foi
 * justamente para vencer essas que alguém abriu o calendário.
 */
import type { Prisma } from "@prisma/client";
import { calculateDynamicTotal, roundMoney } from "./pricing";

/** Prioridade dos preços postos à mão, acima de qualquer regra automática. */
export const PRIORIDADE_DIA = 1000;

/** Tipo que identifica a regra de um dia só. */
export const TIPO_DIA = "CUSTOM";

/** O nome carrega a data: é como se reconhece a regra na lista. */
export const nomeDoDia = (dia: string) => `Preço do dia ${dia.split("-").reverse().join("/")}`;

/** A regra é de um dia só? */
export function ehRegraDeDia(regra: { type: string; priority: number; startDate: Date | null; endDate: Date | null }): boolean {
  if (regra.type !== TIPO_DIA || regra.priority !== PRIORIDADE_DIA) return false;
  if (!regra.startDate || !regra.endDate) return false;
  return regra.startDate.toISOString().slice(0, 10) === regra.endDate.toISOString().slice(0, 10);
}

export function validarDia(valor: unknown): string | null {
  if (typeof valor !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(valor)) return null;
  const quando = new Date(valor + "T12:00:00.000Z");
  return Number.isNaN(quando.getTime()) || quando.toISOString().slice(0, 10) !== valor ? null : valor;
}

export interface DiaDoCalendario {
  dia: string;
  /** Preço que o sistema cobra por esta diária. */
  preco: number;
  /** Preço base do imóvel, para comparação. */
  base: number;
  /** Regra que decidiu o preço, se alguma. */
  regra: { id: string; nome: string; tipo: string } | null;
  /** O preço deste dia foi posto à mão? */
  manual: boolean;
  /** Ocupação: reserva viva ou bloqueio. */
  situacao: "livre" | "reservado" | "bloqueado";
  /** Identificação do que ocupa, para a tela poder levar até lá. */
  reservaId?: string;
  code?: string;
  hospede?: string;
}

export interface RegraDePreco {
  id: string;
  name: string;
  type: string;
  daysOfWeek: string | null;
  startDate: Date | null;
  endDate: Date | null;
  priceType: string;
  value: number;
  priority: number;
  minNights: number;
  active: boolean;
}

/**
 * Monta o calendário de um período: preço por dia, de onde ele vem e o que
 * ocupa a data.
 *
 * O preço sai de `calculateDynamicTotal`, a MESMA função que calcula a cotação
 * de uma reserva. A tela não pode ter a sua própria conta de preço: é assim que
 * se chega num calendário que mostra um valor e numa reserva que cobra outro.
 */
export function montarCalendario(
  de: string,
  ate: string,
  basePrice: number,
  regras: RegraDePreco[],
  ocupacao: {
    reservas: { id: string; code: string; guestName: string; checkIn: Date; checkOut: Date; status: string }[];
    bloqueios: { startDate: Date; endDate: Date }[];
  },
): DiaDoCalendario[] {
  const inicio = new Date(de + "T12:00:00.000Z");
  const fim = new Date(ate + "T12:00:00.000Z");
  if (Number.isNaN(inicio.getTime()) || Number.isNaN(fim.getTime()) || fim < inicio) return [];

  const { nights } = calculateDynamicTotal(inicio, fim, basePrice, regras as never);
  const ativas = regras.filter(regra => regra.active && regra.type !== "PACKAGE");

  const vivas = ocupacao.reservas.filter(reserva => !["CANCELLED", "CANCELED"].includes(reserva.status));

  return nights.map(noite => {
    const quando = new Date(noite.date + "T12:00:00.000Z");
    const diaSemana = quando.getUTCDay();

    // A mesma escolha de `applyBestRule`: maior prioridade ganha.
    const candidatas = ativas
      .filter(regra => {
        if (regra.startDate && noite.date < regra.startDate.toISOString().slice(0, 10)) return false;
        if (regra.endDate && noite.date > regra.endDate.toISOString().slice(0, 10)) return false;
        if (regra.daysOfWeek) {
          try {
            const dias = JSON.parse(regra.daysOfWeek);
            if (Array.isArray(dias) && dias.length && !dias.includes(diaSemana)) return false;
          } catch {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => b.priority - a.priority);

    const escolhida = candidatas[0] ?? null;

    /*
     * Ocupação se compara por DIA, em texto, não por instante.
     *
     * checkIn, checkOut e as datas de bloqueio são guardados à meia-noite UTC,
     * e cada dia aqui é o meio-dia UTC (para não escorregar de fuso). Comparar
     * os dois direto deixa de fora o ÚLTIMO dia: meio-dia do dia 12 é depois
     * da meia-noite do dia 12. A última diária da reserva e o último dia do
     * bloqueio apareciam como livres — e livre no calendário é convite para
     * vender em cima.
     *
     * O check-out conta como diária ocupada de propósito: é o modelo de
     * diárias que o resto do sistema usa (`nights = noites + 1`).
     */
    const dia = noite.date;
    const reserva = vivas.find(r =>
      dia >= r.checkIn.toISOString().slice(0, 10) && dia <= r.checkOut.toISOString().slice(0, 10));
    const bloqueado = ocupacao.bloqueios.some(b =>
      dia >= b.startDate.toISOString().slice(0, 10) && dia <= b.endDate.toISOString().slice(0, 10));

    return {
      dia: noite.date,
      preco: roundMoney(noite.finalPrice),
      base: roundMoney(basePrice),
      regra: escolhida ? { id: escolhida.id, nome: escolhida.name, tipo: escolhida.type } : null,
      manual: !!escolhida && ehRegraDeDia(escolhida),
      situacao: reserva ? "reservado" : bloqueado ? "bloqueado" : "livre",
      ...(reserva ? { reservaId: reserva.id, code: reserva.code, hospede: reserva.guestName } : {}),
    };
  });
}

/**
 * Põe, muda ou tira o preço de um dia.
 *
 * `preco` nulo apaga o override e devolve o dia às regras automáticas — que é o
 * que se espera de um "desfazer", e não deixar uma regra de valor igual ao base
 * atravessada na lista para sempre.
 */
export async function definirPrecoDoDia(
  tx: Prisma.TransactionClient,
  propertyId: string,
  dia: string,
  preco: number | null,
): Promise<{ acao: "criado" | "alterado" | "removido" | "nada"; antes: number | null; depois: number | null }> {
  const inicio = new Date(dia + "T00:00:00.000Z");

  const existentes = await tx.pricingRule.findMany({
    where: { propertyId, type: TIPO_DIA, priority: PRIORIDADE_DIA, startDate: inicio, endDate: inicio },
  });
  const atual = existentes[0] ?? null;

  if (preco === null) {
    if (!existentes.length) return { acao: "nada", antes: null, depois: null };
    await tx.pricingRule.deleteMany({ where: { id: { in: existentes.map(regra => regra.id) } } });
    return { acao: "removido", antes: atual!.value, depois: null };
  }

  const valor = roundMoney(preco);

  if (atual) {
    // Duplicatas de um mesmo dia não deveriam existir; se existirem, ficam com
    // uma só, senão a prioridade empatada deixa o preço do dia indeterminado.
    if (existentes.length > 1) {
      await tx.pricingRule.deleteMany({ where: { id: { in: existentes.slice(1).map(regra => regra.id) } } });
    }
    if (roundMoney(atual.value) === valor && atual.active) return { acao: "nada", antes: atual.value, depois: valor };
    await tx.pricingRule.update({
      where: { id: atual.id },
      data: { value: valor, priceType: "FIXED", active: true, name: nomeDoDia(dia) },
    });
    return { acao: "alterado", antes: atual.value, depois: valor };
  }

  await tx.pricingRule.create({
    data: {
      propertyId,
      name: nomeDoDia(dia),
      type: TIPO_DIA,
      daysOfWeek: null,
      startDate: inicio,
      endDate: inicio,
      priceType: "FIXED",
      value: valor,
      priority: PRIORIDADE_DIA,
      minNights: 1,
      active: true,
    },
  });
  return { acao: "criado", antes: null, depois: valor };
}

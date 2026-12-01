/**
 * Regras de preco: leitura e validacao do que a tela manda.
 *
 * Mora numa lib, e nao na rota, por dois motivos: um arquivo de rota do Next so
 * pode exportar os handlers, e a mesma validacao vale para criar e para alterar
 * uma regra — duas copias dela acabariam divergindo exatamente no limite que
 * importa.
 *
 * As faixas sao estreitas de proposito. Um multiplicador de 0,1 digitado no
 * lugar de 1,0 nao e um preco baixo: e um erro que passa a cobrar errado em
 * toda cotacao, sem avisar ninguem.
 */
import { dinheiro } from "./audit";

export const TIPOS = ["WEEKEND", "SEASON", "HOLIDAY", "CUSTOM", "PACKAGE", "HOLIDAY_BASE"];
export const TIPOS_DE_PRECO = ["MULTIPLIER", "FIXED", "PACKAGE"];

/** Faixas plausíveis. Fora delas é engano de digitação, não preço. */
const MULTIPLICADOR_MAX = 20;
const VALOR_MAX = 1_000_000;

export interface RegraValidada {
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

/** Lê e valida o corpo. Lança com mensagem pronta para a tela. */
export function lerRegra(body: Record<string, unknown>, atual?: Partial<RegraValidada>): RegraValidada {
  const nome = typeof body.name === "string" ? body.name.trim().slice(0, 120) : atual?.name ?? "";
  if (!nome) throw new Error("Dê um nome à regra.");

  const tipo = body.type === undefined ? atual?.type ?? "CUSTOM" : String(body.type);
  if (!TIPOS.includes(tipo)) throw new Error("Tipo de regra desconhecido.");

  const tipoDePreco = body.priceType === undefined ? atual?.priceType ?? "MULTIPLIER" : String(body.priceType);
  if (!TIPOS_DE_PRECO.includes(tipoDePreco)) throw new Error("Tipo de preço desconhecido.");

  const bruto = body.value === undefined ? atual?.value : Number(String(body.value).replace(",", "."));
  const valor = Number(bruto);
  if (!Number.isFinite(valor) || valor <= 0) throw new Error("Informe um valor maior que zero.");
  if (tipoDePreco === "MULTIPLIER" && valor > MULTIPLICADOR_MAX) {
    throw new Error(`Multiplicador fora da faixa: use até ${MULTIPLICADOR_MAX}x.`);
  }
  if (tipoDePreco !== "MULTIPLIER" && valor > VALOR_MAX) throw new Error("Valor fora de qualquer faixa plausível.");

  let dias: string | null = atual?.daysOfWeek ?? null;
  if (body.daysOfWeek !== undefined) {
    if (body.daysOfWeek === null) dias = null;
    else {
      if (!Array.isArray(body.daysOfWeek)) throw new Error("Dias da semana inválidos.");
      const limpos = [...new Set(body.daysOfWeek.map(Number))];
      if (limpos.some(dia => !Number.isInteger(dia) || dia < 0 || dia > 6)) throw new Error("Dias da semana inválidos.");
      dias = limpos.length ? JSON.stringify(limpos.sort()) : null;
    }
  }

  const lerData = (valorBruto: unknown, anterior: Date | null | undefined): Date | null => {
    if (valorBruto === undefined) return anterior ?? null;
    if (valorBruto === null || valorBruto === "") return null;
    const quando = new Date(String(valorBruto).length === 10 ? String(valorBruto) + "T00:00:00.000Z" : String(valorBruto));
    if (Number.isNaN(quando.getTime())) throw new Error("Data inválida na regra.");
    return quando;
  };
  const inicio = lerData(body.startDate, atual?.startDate);
  const fim = lerData(body.endDate, atual?.endDate);
  if (inicio && fim && fim < inicio) throw new Error("A data final da regra é antes da inicial.");

  const prioridade = body.priority === undefined ? atual?.priority ?? 0 : Math.floor(Number(body.priority));
  if (!Number.isFinite(prioridade) || prioridade < 0 || prioridade > 10_000) throw new Error("Prioridade inválida.");

  const minimo = body.minNights === undefined ? atual?.minNights ?? 1 : Math.floor(Number(body.minNights));
  if (!Number.isFinite(minimo) || minimo < 1 || minimo > 365) throw new Error("Estadia mínima inválida.");

  return {
    name: nome, type: tipo, daysOfWeek: dias, startDate: inicio, endDate: fim,
    priceType: tipoDePreco, value: Math.round(valor * 100) / 100,
    priority: prioridade, minNights: minimo,
    active: body.active === undefined ? atual?.active ?? true : body.active !== false,
  };
}

/** Como a regra se lê num registro de auditoria. */
export const descreverRegra = (regra: RegraValidada) =>
  `${regra.name} (${regra.priceType === "MULTIPLIER" ? regra.value + "x" : dinheiro(regra.value)}`
  + `, prioridade ${regra.priority}${regra.active ? "" : ", desligada"})`;

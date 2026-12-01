/**
 * Despesas que se repetem todo mês: condomínio, luz, internet, seguro.
 *
 * Eram digitadas uma por uma, todo mês, para cada imóvel — e o que se digita
 * todo mês acaba esquecido num mês. Despesa esquecida faz o resultado sair
 * melhor do que foi, que é o pior tipo de erro de relatório: ninguém procura o
 * que parece bom.
 *
 * O modelo mora na tabela de configurações, como JSON, e não numa tabela nova.
 * A razão é o tamanho da coisa: são poucas linhas por imóvel, editadas de vez
 * em quando, nunca consultadas em volume. Uma tabela para isso custaria
 * migração e relação para não resolver nada que o JSON não resolva.
 *
 * O LANÇAMENTO, por outro lado, é uma linha normal do financeiro: entra em
 * relatório, extrato e exportação como qualquer despesa.
 */
import type { Prisma } from "@prisma/client";
import { roundMoney } from "./pricing";

export const CHAVE_RECORRENTES = "despesas_recorrentes";

export const CATEGORIAS = ["CONDO", "UTILITIES", "INSURANCE", "SUPPLIES", "MAINTENANCE", "OTHER"] as const;

export const ROTULO_CATEGORIA: Record<string, string> = {
  CONDO: "Condomínio",
  UTILITIES: "Luz, água, internet",
  INSURANCE: "Seguro",
  SUPPLIES: "Suprimentos",
  MAINTENANCE: "Manutenção",
  OTHER: "Outros",
};

export interface DespesaRecorrente {
  id: string;
  descricao: string;
  categoria: string;
  valor: number;
  /** Dia do vencimento no mês, de 1 a 28. */
  dia: number;
  propertyId: string | null;
  ativa: boolean;
}

export class RecorrenteError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "RecorrenteError";
  }
}

/**
 * Por que o dia para em 28: fevereiro.
 *
 * Aceitar 31 obrigaria a decidir, todo mês, se "dia 31" em fevereiro é o dia 28
 * ou o dia 1º do mês seguinte — e qualquer escolha surpreende alguém. Até 28,
 * a data existe em todo mês do ano e não há o que interpretar.
 */
export const DIA_MAXIMO = 28;

export function lerRecorrentes(bruto: unknown): DespesaRecorrente[] {
  const texto = typeof bruto === "string" ? bruto : null;
  if (!texto) return [];
  try {
    const lista = JSON.parse(texto);
    if (!Array.isArray(lista)) return [];
    return lista
      .map(linha => validarRecorrente(linha, false))
      .filter((linha): linha is DespesaRecorrente => !!linha);
  } catch {
    return [];
  }
}

function validarRecorrente(bruto: unknown, lancar: boolean): DespesaRecorrente | null {
  const falhar = (mensagem: string) => {
    if (lancar) throw new RecorrenteError(mensagem);
    return null;
  };
  if (!bruto || typeof bruto !== "object") return falhar("Despesa inválida.");
  const linha = bruto as Record<string, unknown>;

  const descricao = String(linha.descricao ?? "").trim().slice(0, 200);
  if (!descricao) return falhar("Dê uma descrição à despesa.");

  const categoria = String(linha.categoria ?? "OTHER");
  if (!(CATEGORIAS as readonly string[]).includes(categoria)) return falhar("Categoria desconhecida.");

  const valor = Number(String(linha.valor ?? "").replace(",", "."));
  if (!Number.isFinite(valor) || valor <= 0) return falhar("Informe um valor maior que zero.");
  if (valor > 1_000_000) return falhar("Valor fora de qualquer faixa plausível.");

  const dia = Math.floor(Number(linha.dia));
  if (!Number.isFinite(dia) || dia < 1 || dia > DIA_MAXIMO) {
    return falhar(`O dia do vencimento tem de ser de 1 a ${DIA_MAXIMO}.`);
  }

  const propertyId = linha.propertyId === null || linha.propertyId === "" || linha.propertyId === undefined
    ? null
    : String(linha.propertyId);

  const id = String(linha.id ?? "").trim() || `rec_${Math.random().toString(36).slice(2, 10)}`;

  return {
    id,
    descricao,
    categoria,
    valor: roundMoney(valor),
    dia,
    propertyId,
    ativa: linha.ativa !== false,
  };
}

/** Valida o que a tela manda gravar. Lança com mensagem pronta. */
export function validarLista(bruto: unknown): DespesaRecorrente[] {
  if (!Array.isArray(bruto)) throw new RecorrenteError("Envie a lista de despesas.");
  if (bruto.length > 100) throw new RecorrenteError("No máximo 100 despesas recorrentes.");
  const lista = bruto.map(linha => validarRecorrente(linha, true)!);
  const ids = new Set<string>();
  for (const linha of lista) {
    if (ids.has(linha.id)) throw new RecorrenteError("Há duas despesas com o mesmo identificador.");
    ids.add(linha.id);
  }
  return lista;
}

/**
 * Id do lançamento de um mês.
 *
 * Determinístico de propósito: é o que faz a rotina poder rodar duas vezes no
 * mesmo mês — ou ser disparada à mão depois de uma falha — sem lançar a conta
 * de luz em dobro.
 */
export const idDoLancamento = (recorrenteId: string, mes: string) =>
  `rec_${recorrenteId}_${mes}`.slice(0, 60);

export interface ResultadoGeracao {
  mes: string;
  lancadas: { id: string; descricao: string; valor: number }[];
  jaExistiam: number;
  puladas: { descricao: string; motivo: string }[];
  total: number;
}

/**
 * Lança as despesas do mês.
 *
 * `mes` é "AAAA-MM". Roda idempotente: lançamento que já existe é contado e
 * não é tocado — nem para corrigir valor. Mudar o valor de uma despesa já
 * lançada é decisão de quem olha o mês, não de uma rotina.
 */
export async function gerarDoMes(
  tx: Prisma.TransactionClient,
  mes: string,
  userId?: string | null,
): Promise<ResultadoGeracao> {
  if (!/^\d{4}-\d{2}$/.test(mes)) throw new RecorrenteError("Informe o mês no formato AAAA-MM.");

  const config = await tx.setting.findUnique({ where: { key: CHAVE_RECORRENTES } });
  const lista = lerRecorrentes(config?.value).filter(linha => linha.ativa);

  const lancadas: ResultadoGeracao["lancadas"] = [];
  const puladas: ResultadoGeracao["puladas"] = [];
  let jaExistiam = 0;

  // Imóveis que ainda existem: despesa apontando para imóvel apagado seria
  // lançada sem dono e sumiria de todo relatório por imóvel.
  const imoveis = new Set((await tx.property.findMany({ select: { id: true } })).map(imovel => imovel.id));

  for (const recorrente of lista) {
    if (recorrente.propertyId && !imoveis.has(recorrente.propertyId)) {
      puladas.push({ descricao: recorrente.descricao, motivo: "O imóvel desta despesa não existe mais." });
      continue;
    }

    const id = idDoLancamento(recorrente.id, mes);
    const existente = await tx.financialTransaction.findUnique({ where: { id } });
    if (existente) {
      jaExistiam += 1;
      continue;
    }

    const vencimento = new Date(`${mes}-${String(recorrente.dia).padStart(2, "0")}T00:00:00.000Z`);
    if (Number.isNaN(vencimento.getTime())) {
      puladas.push({ descricao: recorrente.descricao, motivo: "Data de vencimento inválida." });
      continue;
    }

    await tx.financialTransaction.create({
      data: {
        id,
        propertyId: recorrente.propertyId,
        type: "EXPENSE",
        category: recorrente.categoria,
        description: recorrente.descricao,
        amount: recorrente.valor,
        dueDate: vencimento,
        isPaid: false,
        createdById: userId ?? null,
      },
    });
    lancadas.push({ id, descricao: recorrente.descricao, valor: recorrente.valor });
  }

  return {
    mes,
    lancadas,
    jaExistiam,
    puladas,
    total: roundMoney(lancadas.reduce((soma, linha) => soma + linha.valor, 0)),
  };
}

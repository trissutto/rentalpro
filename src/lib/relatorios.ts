/**
 * Relatórios: ocupação e desempenho por colaborador.
 *
 * As contas moram aqui, fora das rotas, porque taxa de ocupação é o tipo de
 * número que todo mundo calcula de um jeito ligeiramente diferente — e aí duas
 * telas discordam sobre o mesmo mês.
 *
 * Duas decisões explicadas, porque mudam o número:
 *
 * 1. Diária ocupada inclui o dia do CHECK-OUT. É o modelo de diárias que o
 *    resto do sistema usa (`nights = noites + 1`), e usar outro aqui faria a
 *    ocupação não bater com o que foi cobrado.
 *
 * 2. A ocupação sai em DOIS números. Sobre os dias do período, que é a taxa
 *    "crua", e sobre os dias realmente oferecidos — descontando bloqueio e
 *    reforma. Um imóvel fechado meio mês tem 50% de ocupação crua e pode ter
 *    100% do que estava à venda, e misturar os dois esconde a informação que
 *    importa.
 */
import { roundMoney } from "./pricing";

const CANCELADAS = ["CANCELLED", "CANCELED"];
const dia = (valor: Date | string) => (typeof valor === "string" ? valor : valor.toISOString()).slice(0, 10);

/** Dias de um período, inclusive as duas pontas. */
export function diasDoPeriodo(de: string, ate: string): string[] {
  const dias: string[] = [];
  const atual = new Date(de + "T12:00:00.000Z");
  const fim = new Date(ate + "T12:00:00.000Z");
  if (Number.isNaN(atual.getTime()) || Number.isNaN(fim.getTime())) return dias;
  while (atual <= fim && dias.length <= 1100) {
    dias.push(atual.toISOString().slice(0, 10));
    atual.setUTCDate(atual.getUTCDate() + 1);
  }
  return dias;
}

export interface ReservaParaOcupacao {
  id: string;
  propertyId: string;
  checkIn: Date | string;
  checkOut: Date | string;
  status: string;
  totalAmount: number;
  cleaningFee: number;
  nights: number;
}

export interface BloqueioParaOcupacao {
  propertyId: string;
  startDate: Date | string;
  endDate: Date | string;
}

export interface OcupacaoDoImovel {
  propertyId: string;
  nome: string;
  cidade: string;
  ativo: boolean;
  diasNoPeriodo: number;
  diasBloqueados: number;
  diasOferecidos: number;
  diasOcupados: number;
  /** Ocupação sobre os dias do período. */
  taxaCrua: number;
  /** Ocupação sobre os dias que estavam realmente à venda. */
  taxaOferecida: number;
  reservas: number;
  receita: number;
  /** Receita por dia do período: compara imóveis de tamanhos diferentes. */
  receitaPorDia: number;
  /** Diária média das reservas, sem a taxa de limpeza. */
  diariaMedia: number;
}

export function calcularOcupacao(
  de: string,
  ate: string,
  imoveis: { id: string; name: string; city: string; active: boolean }[],
  reservas: ReservaParaOcupacao[],
  bloqueios: BloqueioParaOcupacao[],
): { linhas: OcupacaoDoImovel[]; total: Omit<OcupacaoDoImovel, "propertyId" | "nome" | "cidade" | "ativo"> } {
  const dias = diasDoPeriodo(de, ate);
  const vivas = reservas.filter(reserva => !CANCELADAS.includes(reserva.status));

  const linhas = imoveis.map(imovel => {
    const doImovel = vivas.filter(reserva => reserva.propertyId === imovel.id);
    const bloqueiosDoImovel = bloqueios.filter(bloqueio => bloqueio.propertyId === imovel.id);

    const ocupados = new Set<string>();
    const bloqueados = new Set<string>();

    for (const data of dias) {
      if (doImovel.some(reserva => data >= dia(reserva.checkIn) && data <= dia(reserva.checkOut))) {
        ocupados.add(data);
      } else if (bloqueiosDoImovel.some(b => data >= dia(b.startDate) && data <= dia(b.endDate))) {
        // Dia reservado conta como ocupado, não como bloqueado, mesmo que haja
        // bloqueio em cima: ocupado por reserva é o que gerou receita.
        bloqueados.add(data);
      }
    }

    // Só as reservas que começam no período entram na receita, senão uma
    // estadia a cavalo de dois meses seria contada duas vezes.
    const comReceita = doImovel.filter(reserva => {
      const entrada = dia(reserva.checkIn);
      return entrada >= de && entrada <= ate;
    });
    const receita = roundMoney(comReceita.reduce((soma, reserva) => soma + reserva.totalAmount, 0));
    const diarias = comReceita.reduce((soma, reserva) => soma + reserva.nights, 0);
    const semLimpeza = comReceita.reduce((soma, reserva) => soma + Math.max(0, reserva.totalAmount - reserva.cleaningFee), 0);

    const oferecidos = Math.max(0, dias.length - bloqueados.size);

    return {
      propertyId: imovel.id,
      nome: imovel.name,
      cidade: imovel.city,
      ativo: imovel.active,
      diasNoPeriodo: dias.length,
      diasBloqueados: bloqueados.size,
      diasOferecidos: oferecidos,
      diasOcupados: ocupados.size,
      taxaCrua: dias.length ? Math.round((ocupados.size / dias.length) * 1000) / 10 : 0,
      taxaOferecida: oferecidos ? Math.round((ocupados.size / oferecidos) * 1000) / 10 : 0,
      reservas: comReceita.length,
      receita,
      receitaPorDia: dias.length ? roundMoney(receita / dias.length) : 0,
      diariaMedia: diarias ? roundMoney(semLimpeza / diarias) : 0,
    };
  });

  const somar = (campo: (linha: OcupacaoDoImovel) => number) => linhas.reduce((soma, linha) => soma + campo(linha), 0);
  const diasNoPeriodo = somar(linha => linha.diasNoPeriodo);
  const diasOferecidos = somar(linha => linha.diasOferecidos);
  const diasOcupados = somar(linha => linha.diasOcupados);
  const receita = roundMoney(somar(linha => linha.receita));
  const diariasTotais = linhas.length ? somar(linha => linha.reservas) : 0;

  return {
    linhas: linhas.sort((a, b) => b.taxaOferecida - a.taxaOferecida || a.nome.localeCompare(b.nome)),
    total: {
      diasNoPeriodo,
      diasBloqueados: somar(linha => linha.diasBloqueados),
      diasOferecidos,
      diasOcupados,
      taxaCrua: diasNoPeriodo ? Math.round((diasOcupados / diasNoPeriodo) * 1000) / 10 : 0,
      taxaOferecida: diasOferecidos ? Math.round((diasOcupados / diasOferecidos) * 1000) / 10 : 0,
      reservas: diariasTotais,
      receita,
      receitaPorDia: diasNoPeriodo ? roundMoney(receita / diasNoPeriodo) : 0,
      diariaMedia: linhas.length
        ? roundMoney(linhas.reduce((soma, linha) => soma + linha.diariaMedia * linha.reservas, 0) / Math.max(1, diariasTotais))
        : 0,
    },
  };
}

export interface ReservaParaColaborador {
  collaboratorId: string | null;
  totalAmount: number;
  cleaningFee: number;
  nights: number;
  status: string;
  paymentStatus: string;
  collaboratorCommission: number;
  reviewRating?: number | null;
  checkIn: Date | string;
}

export interface DesempenhoColaborador {
  colaboradorId: string;
  nome: string;
  locacoes: number;
  canceladas: number;
  /** Quantas das reservas lançadas não foram canceladas. */
  aproveitamento: number;
  receita: number;
  ticketMedio: number;
  noites: number;
  estadiaMedia: number;
  comissaoPrevista: number;
  comissaoDevida: number;
  notaMedia: number | null;
  /** Quanto da receita do período passou pela mão desta pessoa. */
  fatia: number;
}

/**
 * Desempenho por colaborador.
 *
 * Sobre "conversão": o sistema não guarda contato que não virou reserva — não
 * há lead, consulta nem orçamento recusado em nenhuma tabela. Então conversão
 * de verdade não é mensurável aqui, e inventar um número com cara de conversão
 * seria pior que não ter. O que dá para medir honestamente é APROVEITAMENTO:
 * de tudo que a pessoa lançou, quanto não foi cancelado.
 */
export function calcularDesempenho(
  reservas: ReservaParaColaborador[],
  colaboradores: { id: string; name: string }[],
): DesempenhoColaborador[] {
  const receitaGeral = reservas
    .filter(reserva => !CANCELADAS.includes(reserva.status))
    .reduce((soma, reserva) => soma + reserva.totalAmount, 0);

  const linhas = colaboradores.map(pessoa => {
    const todas = reservas.filter(reserva => reserva.collaboratorId === pessoa.id);
    const vivas = todas.filter(reserva => !CANCELADAS.includes(reserva.status));
    const canceladas = todas.length - vivas.length;

    const receita = roundMoney(vivas.reduce((soma, reserva) => soma + reserva.totalAmount, 0));
    const noites = vivas.reduce((soma, reserva) => soma + reserva.nights, 0);
    const notas = vivas.map(reserva => reserva.reviewRating).filter((nota): nota is number => typeof nota === "number" && nota > 0);

    return {
      colaboradorId: pessoa.id,
      nome: pessoa.name,
      locacoes: vivas.length,
      canceladas,
      aproveitamento: todas.length ? Math.round((vivas.length / todas.length) * 1000) / 10 : 0,
      receita,
      ticketMedio: vivas.length ? roundMoney(receita / vivas.length) : 0,
      noites,
      estadiaMedia: vivas.length ? Math.round((noites / vivas.length) * 10) / 10 : 0,
      comissaoPrevista: roundMoney(vivas.reduce((soma, reserva) => soma + reserva.collaboratorCommission, 0)),
      comissaoDevida: roundMoney(
        vivas
          .filter(reserva => reserva.paymentStatus === "PAID")
          .reduce((soma, reserva) => soma + reserva.collaboratorCommission, 0),
      ),
      notaMedia: notas.length ? Math.round((notas.reduce((soma, nota) => soma + nota, 0) / notas.length) * 10) / 10 : null,
      fatia: receitaGeral > 0 ? Math.round((receita / receitaGeral) * 1000) / 10 : 0,
    };
  });

  return linhas.sort((a, b) => b.receita - a.receita || a.nome.localeCompare(b.nome));
}

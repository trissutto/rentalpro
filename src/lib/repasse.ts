/**
 * Repasses: o que a casa deve a terceiros.
 *
 * São duas obrigações com a mesma forma — repasse ao proprietário e pagamento
 * da diarista — e por isso compartilham um mecanismo só, o mesmo já usado na
 * comissão do colaborador: uma linha EXPENSE no razão, com beneficiário, e
 * `isPaid`/`paidAt` respondendo "já recebeu?". Antes era um lançamento por vez
 * na tela de Financeiro.
 *
 * Quem é o beneficiário muda conforme o tipo:
 *
 * · proprietário — vem do imóvel (`properties.ownerId`). Os lançamentos
 *   antigos nasceram sem `payeeUserId`, então resolver pelo imóvel é o único
 *   jeito que funciona para o que já existe.
 * · diarista — vem de `payeeCleanerId`, gravado quando a faxina é concluída.
 *
 * "Liberado" também muda: o repasse ao proprietário espera o hóspede pagar;
 * o pagamento da faxina já nasce liberado, porque a faxina foi feita.
 */
import type { Prisma } from "@prisma/client";
import { CLEANING_COST } from "./cleaning-cost";
import { GUEST_INCOME_CATEGORIES } from "./reservation-finance";
import { roundMoney } from "./pricing";
import { assertAberto } from "./fechamento";

export const OWNER_REPASSE = "OWNER_REPASSE";

export type TipoRepasse = "proprietario" | "diarista";

export const CATEGORIA_POR_TIPO: Record<TipoRepasse, string> = {
  proprietario: OWNER_REPASSE,
  diarista: CLEANING_COST,
};

export class RepasseError extends Error {
  constructor(message: string, public readonly status = 409) {
    super(message);
    this.name = "RepasseError";
  }
}

export interface LinhaRepasse {
  transactionId: string;
  tipo: TipoRepasse;
  beneficiarioId: string | null;
  beneficiario: string;
  imovelId: string | null;
  imovel: string;
  reservaId: string | null;
  code: string | null;
  hospede: string | null;
  descricao: string;
  valor: number;
  vencimento: string | null;
  pago: boolean;
  pagoEm: string | null;
  comprovante: string | null;
  /** Repasse ao proprietário: o hóspede já quitou a reserva? */
  liberado: boolean;
  /** Por que não está liberado, em uma linha, para a tela dizer. */
  pendencia: string | null;
}

export interface GrupoRepasse {
  beneficiarioId: string | null;
  beneficiario: string;
  tipo: TipoRepasse;
  emAberto: number;
  liberado: number;
  pago: number;
  quantidade: number;
  semComprovante: number;
}

const lancamentoSelect = {
  id: true, category: true, description: true, amount: true, dueDate: true,
  isPaid: true, paidAt: true, receiptUrl: true, payeeCleanerId: true, reservationId: true, propertyId: true,
  property: { select: { id: true, name: true, ownerId: true, owner: { select: { id: true, name: true } } } },
  reservation: { select: { id: true, code: true, guestName: true, totalAmount: true, paymentStatus: true } },
  payeeCleaner: { select: { id: true, name: true } },
} satisfies Prisma.FinancialTransactionSelect;

type LancamentoRepasse = Prisma.FinancialTransactionGetPayload<{ select: typeof lancamentoSelect }>;

const iso = (valor: Date | null) => (valor ? valor.toISOString() : null);

/**
 * Monta as linhas a partir dos lançamentos.
 *
 * `pagoPorReserva` diz quanto cada reserva recebeu do hóspede. Sem isso não se
 * sabe se o repasse está liberado, e liberar antes de o dinheiro entrar é
 * pagar o proprietário com dinheiro que ainda não chegou.
 */
export function montarRepasses(
  lancamentos: LancamentoRepasse[],
  pagoPorReserva: Map<string, number>,
): { linhas: LinhaRepasse[]; grupos: GrupoRepasse[] } {
  const linhas: LinhaRepasse[] = lancamentos.map(linha => {
    const tipo: TipoRepasse = linha.category === CLEANING_COST ? "diarista" : "proprietario";

    const beneficiarioId = tipo === "diarista"
      ? linha.payeeCleaner?.id ?? linha.payeeCleanerId ?? null
      : linha.property?.owner?.id ?? linha.property?.ownerId ?? null;
    const beneficiario = tipo === "diarista"
      ? linha.payeeCleaner?.name ?? "Diarista não informada"
      : linha.property?.owner?.name ?? "Proprietário não informado";

    let liberado = true;
    let pendencia: string | null = null;

    if (tipo === "proprietario") {
      if (!linha.reservation) {
        // Lançamento solto, sem reserva: não há recebimento para esperar.
        liberado = true;
      } else {
        const recebido = roundMoney(pagoPorReserva.get(linha.reservation.id) ?? 0);
        const falta = roundMoney(Math.max(0, linha.reservation.totalAmount - recebido));
        liberado = falta <= 0;
        if (!liberado) {
          pendencia = `O hóspede ainda deve ${new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(falta)} desta reserva.`;
        }
      }
    } else if (!beneficiarioId) {
      liberado = false;
      pendencia = "A faxina foi concluída sem diarista designada.";
    }

    return {
      transactionId: linha.id,
      tipo,
      beneficiarioId,
      beneficiario,
      imovelId: linha.property?.id ?? linha.propertyId ?? null,
      imovel: linha.property?.name ?? "—",
      reservaId: linha.reservation?.id ?? null,
      code: linha.reservation?.code ?? null,
      hospede: linha.reservation?.guestName ?? null,
      descricao: linha.description,
      valor: roundMoney(linha.amount),
      vencimento: iso(linha.dueDate),
      pago: linha.isPaid,
      pagoEm: iso(linha.paidAt),
      comprovante: linha.receiptUrl,
      liberado,
      pendencia,
    };
  });

  const porChave = new Map<string, GrupoRepasse>();
  for (const linha of linhas) {
    const chave = linha.tipo + ":" + (linha.beneficiarioId ?? "sem");
    const grupo = porChave.get(chave) ?? {
      beneficiarioId: linha.beneficiarioId,
      beneficiario: linha.beneficiario,
      tipo: linha.tipo,
      emAberto: 0, liberado: 0, pago: 0, quantidade: 0, semComprovante: 0,
    };
    grupo.quantidade += 1;
    if (linha.pago) {
      grupo.pago = roundMoney(grupo.pago + linha.valor);
      if (!linha.comprovante) grupo.semComprovante += 1;
    } else {
      grupo.emAberto = roundMoney(grupo.emAberto + linha.valor);
      if (linha.liberado) grupo.liberado = roundMoney(grupo.liberado + linha.valor);
    }
    porChave.set(chave, grupo);
  }

  // Maior valor liberado primeiro: é o acerto que está esperando.
  const grupos = [...porChave.values()].sort((a, b) => b.liberado - a.liberado || b.emAberto - a.emAberto);
  return { linhas, grupos };
}

/** Quanto cada reserva recebeu do hóspede, numa soma só. */
export async function pagoPorReserva(
  tx: Prisma.TransactionClient,
  reservationIds: string[],
): Promise<Map<string, number>> {
  const ids = [...new Set(reservationIds)];
  if (!ids.length) return new Map();
  const somas = await tx.financialTransaction.groupBy({
    by: ["reservationId"],
    where: { reservationId: { in: ids }, type: "INCOME", isPaid: true, category: { in: [...GUEST_INCOME_CATEGORIES] } },
    _sum: { amount: true },
  });
  return new Map(somas.map(linha => [linha.reservationId!, linha._sum.amount ?? 0]));
}

export const repasseSelect = lancamentoSelect;

export interface PagamentoRepasse {
  transactionId: string;
  beneficiario: string;
  valor: number;
  jaEstavaPago: boolean;
}

/**
 * Baixa de repasses em lote.
 *
 * `liberarSemRecebimento` existe porque a casa às vezes adianta o proprietário
 * antes de o hóspede quitar. Como no adiantamento de comissão, tem de ser
 * pedido de propósito e fica escrito na descrição do lançamento — não se
 * descobre depois, olhando o caixa, que o dinheiro saiu adiantado.
 */
export async function pagarRepasses(
  tx: Prisma.TransactionClient,
  input: {
    transactionIds: string[];
    userId: string;
    method: string;
    notes?: string | null;
    paidAt?: Date;
    liberarSemRecebimento?: boolean;
  },
): Promise<PagamentoRepasse[]> {
  const lancamentos = await tx.financialTransaction.findMany({
    where: { id: { in: input.transactionIds }, category: { in: [OWNER_REPASSE, CLEANING_COST] } },
    select: repasseSelect,
  });
  if (lancamentos.length !== new Set(input.transactionIds).size) {
    throw new RepasseError("Algum lançamento não é repasse ou não existe mais. Recarregue a tela.", 404);
  }

  const recebidos = await pagoPorReserva(
    tx,
    lancamentos.map(linha => linha.reservation?.id).filter((id): id is string => !!id),
  );
  const { linhas } = montarRepasses(lancamentos, recebidos);

  const naoLiberados = linhas.filter(linha => !linha.pago && !linha.liberado);
  if (naoLiberados.length && input.liberarSemRecebimento !== true) {
    throw new RepasseError(
      `${naoLiberados.length} repasse(s) ainda não estão liberados: ${naoLiberados[0].pendencia ?? "pendência no recebimento"}`,
    );
  }
  // Faxina sem diarista não tem a quem pagar: nem com autorização.
  const semBeneficiario = linhas.filter(linha => !linha.pago && !linha.beneficiarioId);
  if (semBeneficiario.length) {
    throw new RepasseError("Há pagamento sem beneficiário definido. Designe a diarista antes de pagar.", 422);
  }

  // Baixar um repasse com data dentro de mes fechado mudaria um relatorio ja
  // entregue. A trava fica aqui, no caminho unico de baixa, e nao em cada rota.
  // A data EFETIVA do pagamento, nunca null: omitir `paidAt` significa pagar
  // hoje, e um null aqui faria `dataDeCompetencia` devolver nada e a trava
  // passar batido. Travar pelo vencimento do lancamento seria outra coisa, e
  // errada: impediria para sempre de quitar uma obrigacao antiga depois de
  // fechar o mes dela.
  await assertAberto(tx, { paidAt: input.paidAt ?? new Date(), createdAt: null }, "registrar este pagamento");

  const quando = input.paidAt ?? new Date();
  const nota = input.notes?.trim().slice(0, 500);
  const saida: PagamentoRepasse[] = [];

  for (const linha of linhas) {
    if (linha.pago) {
      saida.push({ transactionId: linha.transactionId, beneficiario: linha.beneficiario, valor: linha.valor, jaEstavaPago: true });
      continue;
    }
    const marca = linha.liberado ? "" : " — ADIANTAMENTO (hóspede ainda não quitou)";
    await tx.financialTransaction.update({
      where: { id: linha.transactionId },
      data: {
        isPaid: true,
        paidAt: quando,
        createdById: input.userId,
        description: `${linha.descricao} — pago via ${input.method}${marca}${nota ? ` — ${nota}` : ""}`.slice(0, 1000),
      },
    });
    saida.push({ transactionId: linha.transactionId, beneficiario: linha.beneficiario, valor: linha.valor, jaEstavaPago: false });
  }

  return saida;
}

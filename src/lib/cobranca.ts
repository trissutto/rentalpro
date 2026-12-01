/**
 * Painel de cobrança: o que está vencido, o que vence e o que nunca andou.
 *
 * As datas de vencimento já estavam guardadas em cada reserva, dentro do plano
 * de parcelamento, e nenhuma tela lia. A cobrança dependia de alguém lembrar.
 *
 * O cálculo mora aqui, fora da rota, por dois motivos: a tela de reservas e o
 * painel precisam da mesma conta, e "quantos dias de atraso" é o tipo de coisa
 * que só se confere com teste — não abrindo a tela e olhando.
 *
 * Fuso: tudo que é vencimento se compara em data de operação (São Paulo), não
 * em UTC. Às 21h de Brasília o UTC já virou o dia e uma parcela que vence
 * amanhã apareceria como vencendo hoje.
 */
import { operatingToday, parseInstallmentPlan } from "./installments";

/** Reserva como o painel precisa dela. */
export interface ReservaCobranca {
  id: string;
  code: string;
  guestName: string;
  guestPhone: string | null;
  checkIn: Date | string;
  checkOut: Date | string;
  totalAmount: number;
  paymentStatus: string;
  status: string;
  installmentData: string | null;
  createdAt: Date | string;
  property: { id: string; name: string };
}

export type MotivoCobranca = "VENCIDA" | "A_VENCER" | "SEM_PLANO" | "PARADA";

export interface LinhaCobranca {
  reservaId: string;
  code: string;
  hospede: string;
  telefone: string | null;
  imovelId: string;
  imovel: string;
  checkIn: string;
  total: number;
  pago: number;
  saldo: number;
  motivo: MotivoCobranca;
  /** Dias até o vencimento. Negativo é atraso. */
  dias: number;
  parcela?: { seq: number; label: string; valor: number; vencimento: string };
}

export interface ResumoCobranca {
  vencidas: { quantidade: number; valor: number };
  aVencer: { quantidade: number; valor: number };
  semPlano: { quantidade: number; valor: number };
  paradas: { quantidade: number; valor: number };
}

export interface OpcoesCobranca {
  /** Data de operação, "AAAA-MM-DD". */
  hoje?: string;
  /** Até quantos dias à frente contar como "a vencer". */
  janelaDias?: number;
  /** A partir de quantos dias sem pagamento a reserva conta como parada. */
  paradaDias?: number;
}

/** Situações em que não se cobra: já quitou, cancelou ou está em conferência. */
const FORA_DE_COBRANCA_PAGAMENTO = ["PAID", "REVIEW"];
const FORA_DE_COBRANCA_STATUS = ["CANCELLED", "CANCELED", "PAYMENT_REVIEW"];

export function emCobranca(reserva: { paymentStatus: string; status: string }): boolean {
  return !FORA_DE_COBRANCA_PAGAMENTO.includes(reserva.paymentStatus)
    && !FORA_DE_COBRANCA_STATUS.includes(reserva.status);
}

const dia = 86_400_000;
const emDias = (de: string, para: string) =>
  Math.round((Date.parse(para + "T12:00:00Z") - Date.parse(de + "T12:00:00Z")) / dia);

const soData = (valor: Date | string) =>
  (typeof valor === "string" ? valor : valor.toISOString()).slice(0, 10);

const arredondar = (valor: number) => Math.round(valor * 100) / 100;

/**
 * Monta as linhas do painel.
 *
 * `pagoPorReserva` vem de uma soma única no banco — não de uma consulta por
 * reserva — e é o que define o saldo. O plano de parcelamento diz *quando*
 * cobrar; quanto falta sai sempre do razão.
 */
export function montarCobranca(
  reservas: ReservaCobranca[],
  pagoPorReserva: Map<string, number>,
  opcoes: OpcoesCobranca = {},
): { linhas: LinhaCobranca[]; resumo: ResumoCobranca } {
  const hoje = opcoes.hoje ?? operatingToday();
  const janelaDias = opcoes.janelaDias ?? 15;
  const paradaDias = opcoes.paradaDias ?? 3;

  const linhas: LinhaCobranca[] = [];

  for (const reserva of reservas) {
    if (!emCobranca(reserva)) continue;

    const pago = arredondar(pagoPorReserva.get(reserva.id) ?? 0);
    const saldo = arredondar(Math.max(0, reserva.totalAmount - pago));
    // Saldo zerado sem o paymentStatus ter virado PAID é divergência, não
    // cobrança: quem resolve isso é a conferência, não uma mensagem ao hóspede.
    if (saldo <= 0) continue;

    const base = {
      reservaId: reserva.id,
      code: reserva.code,
      hospede: reserva.guestName,
      telefone: reserva.guestPhone,
      imovelId: reserva.property.id,
      imovel: reserva.property.name,
      checkIn: soData(reserva.checkIn),
      total: arredondar(reserva.totalAmount),
      pago,
      saldo,
    };

    const plano = parseInstallmentPlan(reserva.installmentData);

    if (plano) {
      // Uma linha por parcela em aberto que já venceu ou vence na janela.
      for (const item of plano.items) {
        if (item.paid || !item.dueDate) continue;
        const dias = emDias(hoje, item.dueDate);
        if (dias > janelaDias) continue;
        linhas.push({
          ...base,
          motivo: dias < 0 ? "VENCIDA" : "A_VENCER",
          dias,
          parcela: { seq: item.seq, label: item.label, valor: arredondar(item.amount), vencimento: item.dueDate },
        });
      }
      continue;
    }

    // Sem plano de parcelamento: o vencimento de referência é a entrada.
    const checkIn = soData(reserva.checkIn);
    const diasAteEntrada = emDias(hoje, checkIn);
    const diasParada = emDias(soData(reserva.createdAt), hoje);

    if (diasAteEntrada <= janelaDias) {
      linhas.push({ ...base, motivo: diasAteEntrada < 0 ? "VENCIDA" : "SEM_PLANO", dias: diasAteEntrada });
    } else if (pago === 0 && diasParada >= paradaDias) {
      // Reserva lançada e nunca paga. Sem isto, só aparece quando a entrada
      // está chegando — e aí já é tarde para cobrar com calma.
      linhas.push({ ...base, motivo: "PARADA", dias: diasAteEntrada });
    }
  }

  // Mais urgente primeiro: maior atraso no topo.
  linhas.sort((a, b) => a.dias - b.dias || a.code.localeCompare(b.code));

  const somar = (quais: MotivoCobranca[]) => {
    const alvo = linhas.filter(l => quais.includes(l.motivo));
    return {
      quantidade: alvo.length,
      valor: arredondar(alvo.reduce((soma, l) => soma + (l.parcela?.valor ?? l.saldo), 0)),
    };
  };

  return {
    linhas,
    resumo: {
      vencidas: somar(["VENCIDA"]),
      aVencer: somar(["A_VENCER"]),
      semPlano: somar(["SEM_PLANO"]),
      paradas: somar(["PARADA"]),
    },
  };
}

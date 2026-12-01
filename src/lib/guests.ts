/**
 * Hóspedes: a pessoa por trás das reservas.
 *
 * Os dados do hóspede ficam guardados em cada reserva e no check-in online, mas
 * não havia tela para procurar uma pessoa: quem ligasse dizendo "sou o Carlos,
 * fiquei na Casa dos Coqueiros em janeiro" obrigava alguém a varrer reservas.
 *
 * Não há tabela de hóspedes como fonte da verdade, e isso é de propósito. A
 * identidade de um hóspede neste negócio é o telefone — é por ele que se fala
 * com a pessoa. O histórico sai das reservas agrupadas por essa chave; a tabela
 * `guest_profiles` guarda só as DECISÕES sobre a pessoa (restrição,
 * observações), que valem para todas as reservas e não cabem em nenhuma.
 *
 * Telefone brasileiro muda de forma: com 55, sem 55, com o 9 na frente do
 * celular, com parênteses. `chaveDoHospede` resolve isso para a mesma pessoa
 * não virar três fichas diferentes.
 */
import type { Prisma } from "@prisma/client";

export interface IdentidadeHospede {
  nome?: string | null;
  telefone?: string | null;
  email?: string | null;
}

/**
 * Chave de um hóspede: telefone só com dígitos, sem o 55 do país; na falta de
 * telefone, o e-mail em minúsculas; na falta dos dois, o nome normalizado.
 *
 * O 9 do celular NÃO é removido: dois números que diferem só nele podem ser de
 * pessoas diferentes, e juntar fichas por engano é pior que separar.
 */
export function chaveDoHospede(identidade: IdentidadeHospede): string | null {
  const digitos = String(identidade.telefone ?? "").replace(/\D/g, "");
  if (digitos.length >= 10) {
    // Tira o 55 do país quando sobra um número nacional plausível (10 ou 11).
    const nacional = digitos.startsWith("55") && digitos.length >= 12 ? digitos.slice(2) : digitos;
    return "tel:" + nacional.slice(-11);
  }
  const email = String(identidade.email ?? "").trim().toLowerCase();
  if (email.includes("@")) return "mail:" + email.slice(0, 160);
  const nome = String(identidade.nome ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return nome ? "nome:" + nome.slice(0, 120) : null;
}

/** Telefone como se escreve: (13) 99999-0000. */
export function telefoneLegivel(bruto: string | null | undefined): string | null {
  const digitos = String(bruto ?? "").replace(/\D/g, "");
  const nacional = digitos.startsWith("55") && digitos.length >= 12 ? digitos.slice(2) : digitos;
  if (nacional.length === 11) return `(${nacional.slice(0, 2)}) ${nacional.slice(2, 7)}-${nacional.slice(7)}`;
  if (nacional.length === 10) return `(${nacional.slice(0, 2)}) ${nacional.slice(2, 6)}-${nacional.slice(6)}`;
  return bruto ? String(bruto) : null;
}

export interface ReservaDoHospede {
  id: string;
  code: string;
  guestName: string;
  guestEmail: string | null;
  guestPhone: string | null;
  guestCpf?: string | null;
  checkIn: Date | string;
  checkOut: Date | string;
  nights: number;
  totalAmount: number;
  status: string;
  paymentStatus: string;
  reviewRating?: number | null;
  reviewComment?: string | null;
  property: { id: string; name: string };
}

export interface FichaHospede {
  chave: string;
  nome: string;
  telefone: string | null;
  telefoneFormatado: string | null;
  email: string | null;
  documento: string | null;
  /** Decisões gravadas sobre a pessoa. */
  restrito: boolean;
  motivoRestricao: string | null;
  observacoes: string | null;
  /** Derivado das reservas. */
  estadias: number;
  noites: number;
  totalGasto: number;
  primeira: string | null;
  ultima: string | null;
  cancelamentos: number;
  notaMedia: number | null;
  imoveis: string[];
  reservas: {
    id: string; code: string; checkIn: string; checkOut: string; nights: number;
    totalAmount: number; status: string; paymentStatus: string;
    reviewRating: number | null; imovel: string;
  }[];
}

const iso = (valor: Date | string) => (typeof valor === "string" ? valor : valor.toISOString());
const dia = (valor: Date | string) => iso(valor).slice(0, 10);
const arredondar = (valor: number) => Math.round(valor * 100) / 100;

const CANCELADAS = ["CANCELLED", "CANCELED"];

/**
 * Agrupa reservas em fichas de hóspede.
 *
 * `perfis` são as decisões já gravadas, por chave. Uma pessoa sem perfil
 * gravado aparece igual, só sem restrição e sem observação — o histórico não
 * depende de alguém ter criado a ficha antes.
 */
export function montarFichas(
  reservas: ReservaDoHospede[],
  perfis: Map<string, { restricted: boolean; restrictedReason: string | null; notes: string | null; name?: string }>,
): FichaHospede[] {
  const porChave = new Map<string, FichaHospede>();

  for (const reserva of reservas) {
    const chave = chaveDoHospede({ nome: reserva.guestName, telefone: reserva.guestPhone, email: reserva.guestEmail });
    if (!chave) continue;

    const perfil = perfis.get(chave);
    let ficha = porChave.get(chave);
    if (!ficha) {
      ficha = {
        chave,
        // O nome da reserva mais recente ganha: é o que a pessoa usou por último.
        nome: reserva.guestName,
        telefone: reserva.guestPhone,
        telefoneFormatado: telefoneLegivel(reserva.guestPhone),
        email: reserva.guestEmail,
        documento: reserva.guestCpf ?? null,
        restrito: perfil?.restricted ?? false,
        motivoRestricao: perfil?.restrictedReason ?? null,
        observacoes: perfil?.notes ?? null,
        estadias: 0, noites: 0, totalGasto: 0,
        primeira: null, ultima: null, cancelamentos: 0,
        notaMedia: null, imoveis: [], reservas: [],
      };
      porChave.set(chave, ficha);
    }

    const cancelada = CANCELADAS.includes(reserva.status);
    if (cancelada) ficha.cancelamentos += 1;
    else {
      ficha.estadias += 1;
      ficha.noites += reserva.nights;
      ficha.totalGasto = arredondar(ficha.totalGasto + reserva.totalAmount);
      const entrada = dia(reserva.checkIn);
      if (!ficha.primeira || entrada < ficha.primeira) ficha.primeira = entrada;
      if (!ficha.ultima || entrada > ficha.ultima) ficha.ultima = entrada;
      if (!ficha.imoveis.includes(reserva.property.name)) ficha.imoveis.push(reserva.property.name);
    }

    // Contato mais recente vence: a pessoa troca de telefone e de e-mail.
    if (!ficha.telefone && reserva.guestPhone) {
      ficha.telefone = reserva.guestPhone;
      ficha.telefoneFormatado = telefoneLegivel(reserva.guestPhone);
    }
    if (!ficha.email && reserva.guestEmail) ficha.email = reserva.guestEmail;
    if (!ficha.documento && reserva.guestCpf) ficha.documento = reserva.guestCpf;

    ficha.reservas.push({
      id: reserva.id, code: reserva.code, checkIn: iso(reserva.checkIn), checkOut: iso(reserva.checkOut),
      nights: reserva.nights, totalAmount: arredondar(reserva.totalAmount), status: reserva.status,
      paymentStatus: reserva.paymentStatus, reviewRating: reserva.reviewRating ?? null,
      imovel: reserva.property.name,
    });
  }

  for (const ficha of porChave.values()) {
    ficha.reservas.sort((a, b) => b.checkIn.localeCompare(a.checkIn));
    const notas = ficha.reservas.map(r => r.reviewRating).filter((n): n is number => typeof n === "number" && n > 0);
    ficha.notaMedia = notas.length ? arredondar(notas.reduce((s, n) => s + n, 0) / notas.length) : null;
  }

  // Quem gastou mais primeiro: é a lista de clientes, não um cadastro alfabético.
  return [...porChave.values()].sort((a, b) => b.totalGasto - a.totalGasto || a.nome.localeCompare(b.nome));
}

export interface CandidatoAVoltar {
  chave: string;
  nome: string;
  telefone: string | null;
  telefoneFormatado: string | null;
  /** A estadia que serve de referência. */
  anoPassado: { code: string; imovel: string; checkIn: string; noites: number; total: number };
  /** Dia equivalente neste ano. */
  equivalente: string;
  /** Quantos dias faltam para o dia equivalente. */
  dias: number;
  estadias: number;
  notaMedia: number | null;
}

/**
 * Quem passou o mesmo período no ano passado e ainda não voltou.
 *
 * O réveillon do ano passado é candidato natural deste ano, e ninguém lembra na
 * hora certa — quando lembra, a data já foi vendida ou o hóspede já fechou em
 * outro lugar.
 *
 * Como funciona: para cada estadia concluída, olha-se o mesmo dia do calendário
 * nos anos seguintes. Se esse dia cai dentro da janela (padrão: os próximos 90
 * dias) e a pessoa não tem reserva futura nenhuma, ela entra na lista.
 *
 * Quem está restrito nunca entra — convidar de volta quem deu problema é o
 * oposto do que a restrição serve.
 */
export function candidatosAVoltar(
  fichas: FichaHospede[],
  opcoes: { hoje: string; janelaDias?: number } ,
): CandidatoAVoltar[] {
  const janelaDias = opcoes.janelaDias ?? 90;
  const hoje = opcoes.hoje;
  const anoHoje = Number(hoje.slice(0, 4));
  const candidatos: CandidatoAVoltar[] = [];

  const emDias = (de: string, para: string) =>
    Math.round((Date.parse(para + "T12:00:00Z") - Date.parse(de + "T12:00:00Z")) / 86_400_000);

  for (const ficha of fichas) {
    if (ficha.restrito) continue;
    if (!ficha.estadias) continue;

    // Reserva futura significa que já voltou: não há o que lembrar.
    const temFuturo = ficha.reservas.some(
      reserva => !CANCELADAS.includes(reserva.status) && reserva.checkIn.slice(0, 10) > hoje,
    );
    if (temFuturo) continue;

    let melhor: CandidatoAVoltar | null = null;

    for (const reserva of ficha.reservas) {
      if (CANCELADAS.includes(reserva.status)) continue;
      const entrada = reserva.checkIn.slice(0, 10);
      if (entrada > hoje) continue;

      // O mesmo dia do calendário neste ano e no que vem.
      for (const ano of [anoHoje, anoHoje + 1]) {
        const equivalente = `${ano}${entrada.slice(4)}`;
        // 29 de fevereiro em ano comum não existe: a data cai fora e se ignora.
        if (Number.isNaN(Date.parse(equivalente + "T12:00:00Z"))) continue;
        const dias = emDias(hoje, equivalente);
        if (dias < 0 || dias > janelaDias) continue;
        if (melhor && melhor.dias <= dias) continue;
        melhor = {
          chave: ficha.chave,
          nome: ficha.nome,
          telefone: ficha.telefone,
          telefoneFormatado: ficha.telefoneFormatado,
          anoPassado: {
            code: reserva.code, imovel: reserva.imovel, checkIn: entrada,
            noites: reserva.nights, total: reserva.totalAmount,
          },
          equivalente,
          dias,
          estadias: ficha.estadias,
          notaMedia: ficha.notaMedia,
        };
      }
    }

    if (melhor) candidatos.push(melhor);
  }

  // O mais próximo primeiro: é quem precisa de telefonema hoje.
  return candidatos.sort((a, b) => a.dias - b.dias || b.estadias - a.estadias);
}

/** Busca o perfil gravado de um hóspede, se houver. */
export async function perfisPorChave(
  tx: Prisma.TransactionClient,
  chaves: string[],
): Promise<Map<string, { restricted: boolean; restrictedReason: string | null; notes: string | null; name: string }>> {
  const unicas = [...new Set(chaves)].filter(Boolean);
  if (!unicas.length) return new Map();
  const linhas = await tx.guestProfile.findMany({
    where: { key: { in: unicas } },
    select: { key: true, name: true, restricted: true, restrictedReason: true, notes: true },
  });
  return new Map(linhas.map(linha => [linha.key, linha]));
}

/** O hóspede desta reserva está restrito? Usado ao criar reserva. */
export async function restricaoDoHospede(
  tx: Prisma.TransactionClient,
  identidade: IdentidadeHospede,
): Promise<{ restrito: boolean; motivo: string | null; nome: string } | null> {
  const chave = chaveDoHospede(identidade);
  if (!chave) return null;
  const perfil = await tx.guestProfile.findUnique({
    where: { key: chave },
    select: { name: true, restricted: true, restrictedReason: true },
  });
  if (!perfil?.restricted) return null;
  return { restrito: true, motivo: perfil.restrictedReason, nome: perfil.name };
}

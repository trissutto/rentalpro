/**
 * Envio de WhatsApp (Evolution API / Z-API).
 *
 * Os textos saíram daqui para `lib/message-templates.ts`, de onde podem ser
 * editados em Configurações sem publicar o sistema. Este módulo cuida só do
 * envio: montar o telefone, falar com a API e dizer com honestidade o que
 * aconteceu.
 *
 * `simulado` existe porque sem credencial nada sai de verdade. Quem só avisa
 * (uma notificação de cortesia) pode seguir a vida; quem marca "mensagem
 * enviada" no banco — o cron — precisa saber que não foi, para não dar a
 * mensagem como entregue e nunca mais tentar.
 */
import { prisma } from "./prisma";
import { loadTemplates, renderTemplate, type TemplateName } from "./message-templates";

export interface EnvioResultado {
  ok: boolean;
  simulado: boolean;
  erro?: string;
}

interface ReservationNotification {
  guestName: string;
  guestPhone: string;
  propertyName: string;
  checkIn: Date;
  checkOut: Date;
  nights: number;
  totalAmount: number;
}

interface CleaningNotification {
  cleanerName: string;
  cleanerPhone: string;
  propertyName: string;
  propertyAddress: string;
  scheduledDate: Date;
  deadline: Date;
  notes?: string;
}

/** Telefone como a API espera: só dígitos, com o 55 na frente. */
export function normalizarTelefone(phone: string): string {
  const limpo = String(phone ?? "").replace(/\D/g, "");
  if (!limpo) return "";
  return limpo.startsWith("55") ? limpo : `55${limpo}`;
}

/** Manda um texto já pronto. Nunca lança. */
export async function enviarWhatsApp(phone: string, message: string): Promise<EnvioResultado> {
  const apiUrl = process.env.WHATSAPP_API_URL;
  const apiKey = process.env.WHATSAPP_API_KEY;
  const instance = process.env.WHATSAPP_INSTANCE;

  const numero = normalizarTelefone(phone);
  if (!numero) return { ok: false, simulado: false, erro: "Telefone não informado." };

  if (!apiUrl || !apiKey) {
    console.log("📱 WhatsApp [SIMULADO] →", numero, ":", message.slice(0, 60) + "…");
    return { ok: true, simulado: true };
  }

  try {
    const response = await fetch(`${apiUrl}/message/sendText/${instance}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: apiKey },
      body: JSON.stringify({ number: numero, textMessage: { text: message } }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return { ok: false, simulado: false, erro: `A API respondeu ${response.status}.` };
    return { ok: true, simulado: false };
  } catch (error) {
    console.error("Erro ao enviar WhatsApp:", error);
    return { ok: false, simulado: false, erro: "Não foi possível falar com a API de WhatsApp." };
  }
}

/** Monta o texto do modelo (com o que estiver gravado em Configurações). */
export async function montarMensagem(
  nome: TemplateName,
  valores: Record<string, string | number | undefined | null>,
): Promise<string> {
  const textos = await loadTemplates(key => prisma.setting.findUnique({ where: { key } }));
  return renderTemplate(textos[nome as string], valores);
}

/** Monta pelo modelo e manda. */
export async function enviarModelo(
  nome: TemplateName,
  phone: string,
  valores: Record<string, string | number | undefined | null>,
): Promise<EnvioResultado> {
  return enviarWhatsApp(phone, await montarMensagem(nome, valores));
}

export async function notifyNewReservation(data: ReservationNotification) {
  const { guestName, guestPhone, propertyName, checkIn, checkOut, nights, totalAmount } = data;
  if (!guestPhone) return;
  return enviarModelo("reserva_criada", guestPhone, {
    hospede: guestName,
    imovel: propertyName,
    checkin: formatDate(checkIn),
    checkout: formatDate(checkOut),
    noites: nights,
    total: formatCurrency(totalAmount),
  });
}

export async function notifyCleanerTask(data: CleaningNotification) {
  const { cleanerName, cleanerPhone, propertyName, propertyAddress, scheduledDate, deadline, notes } = data;
  return enviarModelo("tarefa_limpeza", cleanerPhone, {
    diarista: cleanerName,
    imovel: propertyName,
    endereco: propertyAddress,
    data: formatDate(scheduledDate),
    hora: formatTime(scheduledDate),
    prazo: formatTime(deadline),
    // Chega decorado: sem observação, a linha inteira sai da mensagem.
    observacoes: notes ? `\n📝 *Observações:* ${notes}` : "",
  });
}

export async function notifyCleaningLate(data: CleaningNotification) {
  const { cleanerName, cleanerPhone, propertyName } = data;
  return enviarModelo("limpeza_atrasada", cleanerPhone, { diarista: cleanerName, imovel: propertyName });
}

// Helpers
export function formatDate(date: Date): string {
  return new Date(date).toLocaleDateString("pt-BR");
}

function formatTime(date: Date): string {
  return new Date(date).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
}

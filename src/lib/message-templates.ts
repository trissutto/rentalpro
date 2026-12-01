/**
 * Modelos das mensagens de WhatsApp.
 *
 * Os textos estavam escritos dentro de `lib/whatsapp.ts` e, em cópia separada,
 * dentro da rota `api/cron/whatsapp`: mudar uma vírgula exigia publicar o
 * sistema inteiro. Agora o texto de fábrica continua aqui, no código, mas quem
 * quiser muda em Configurações e a alteração vale na hora.
 *
 * Os textos de fábrica abaixo são os que o sistema já enviava, palavra por
 * palavra. Esta troca não muda nenhuma mensagem que o hóspede recebe.
 *
 * A substituição é de texto puro: `{{hospede}}` vira o nome e nada mais é
 * interpretado. Não há expressão, condicional nem chamada de função dentro do
 * modelo — um texto digitado na tela nunca executa nada.
 *
 * Variável sem valor remove a própria linha, desde que a linha só tenha ela.
 * É por isso que valores opcionais chegam já decorados (`"📝 *Obs:* " + texto`
 * ou vazio) em vez de o rótulo ficar fixo no modelo: senão a mensagem sairia
 * com um rótulo solto e nenhum valor.
 */

export const TEMPLATE_SETTING_KEY = "message_templates";

export interface TemplateSpec {
  rotulo: string;
  /** Quando o sistema manda esta mensagem, em uma linha. */
  quando: string;
  /** Para quem vai. */
  para: "hospede" | "diarista" | "administracao";
  /** Variáveis que fazem sentido neste modelo. */
  variaveis: string[];
  padrao: string;
}

export const TEMPLATES: Record<string, TemplateSpec> = {
  reserva_criada: {
    rotulo: "Reserva criada",
    quando: "Assim que a reserva é lançada no sistema.",
    para: "hospede",
    variaveis: ["hospede", "imovel", "checkin", "checkout", "noites", "total"],
    padrao: `🏠 *Reserva Confirmada!*

Olá, {{hospede}}! Sua reserva foi confirmada.

📍 *Imóvel:* {{imovel}}
📅 *Check-in:* {{checkin}}
📅 *Check-out:* {{checkout}}
🌙 *Diárias cobradas:* {{noites}}
💰 *Total:* {{total}}

Em breve você receberá as instruções de acesso.
Qualquer dúvida, estamos à disposição! ✅`,
  },

  pagamento_confirmado: {
    rotulo: "Pagamento confirmado",
    quando: "Quando o pagamento integral entra e a reserva fica confirmada.",
    para: "hospede",
    variaveis: ["hospede", "imovel", "checkin", "horaCheckin", "checkout", "horaCheckout", "noites", "total", "codigo", "linkCheckin", "linkContrato"],
    padrao: `🏠 *Reserva Confirmada!*

Olá, {{hospede}}! Seu pagamento foi recebido e sua reserva está confirmada. ✅

📍 *Imóvel:* {{imovel}}
📅 *Check-in:* {{checkin}} a partir das {{horaCheckin}}
📅 *Check-out:* {{checkout}} até {{horaCheckout}}
🌙 *Diárias cobradas:* {{noites}}
💰 *Total pago:* {{total}}
🔑 *Código:* {{codigo}}

Acompanhe sua reserva e a liberação do check-in:
{{linkCheckin}}

📄 Contrato: {{linkContrato}}

Qualquer dúvida, estamos à disposição! 🎉`,
  },

  lembrete_checkin: {
    rotulo: "Lembrete de check-in",
    quando: "Dois dias antes da entrada.",
    para: "hospede",
    variaveis: ["hospede", "imovel", "checkin", "horaCheckin", "endereco", "linkCheckin"],
    padrao: `🌟 *Lembrete — Check-in em 2 dias!*

Olá, {{hospede}}! Sua estadia está chegando 😊

🏠 *Imóvel:* {{imovel}}
📅 *Check-in:* {{checkin}} a partir das {{horaCheckin}}
📍 *Endereço:* {{endereco}}



As instruções de acesso e o Wi-Fi ficam disponíveis no horário do check-in, após a confirmação do pagamento integral.
{{linkCheckin}}`,
  },

  checkout: {
    rotulo: "Dia do check-out",
    quando: "Na manhã do dia da saída.",
    para: "hospede",
    variaveis: ["hospede", "imovel", "horaCheckout", "linkPesquisa"],
    padrao: `👋 *Bom dia, {{hospede}}!*

Hoje é o dia do seu check-out. Esperamos que tenha aproveitado muito! 🏖️

🏠 *{{imovel}}*
📅 *Check-out:* até {{horaCheckout}}

Por favor, deixe as chaves conforme orientado e certifique-se de não esquecer nenhum pertence.

Foi um prazer receber você! ⭐ Se quiser, deixe sua avaliação — seu feedback é muito importante.
{{linkPesquisa}}

Até a próxima! 😊`,
  },

  cobranca_parcela: {
    rotulo: "Parcela a vencer",
    quando: "Três dias antes do vencimento de uma parcela.",
    para: "hospede",
    variaveis: ["hospede", "codigo", "parcela", "valor", "vencimento", "linkPagamento"],
    padrao: `⏰ *Lembrete de Pagamento*

Olá, {{hospede}}! Você tem uma parcela vencendo em 3 dias.

🏠 *Reserva:* {{codigo}}
📋 *Parcela:* {{parcela}}
💰 *Valor:* {{valor}}
📅 *Vencimento:* {{vencimento}}

👉 Acesse para pagar agora:
{{linkPagamento}}

Qualquer dúvida, estamos à disposição! 😊`,
  },

  alerta_parcela_vencida: {
    rotulo: "Aviso de parcela vencida",
    quando: "Para a administração, quando uma parcela passa do vencimento.",
    para: "administracao",
    variaveis: ["codigo", "hospede", "parcela", "valor", "vencimento", "atraso", "linkPainel"],
    padrao: `🚨 *Parcela Vencida — {{codigo}}*

👤 *Hóspede:* {{hospede}}
📋 *Parcela:* {{parcela}}
💰 *Valor:* {{valor}}
📅 *Venceu em:* {{vencimento}} ({{atraso}})

👉 {{linkPainel}}`,
  },

  link_pagamento: {
    rotulo: "Reenvio do link de pagamento",
    quando: "Quando alguém reenvia o link pela tela de Reservas.",
    para: "hospede",
    variaveis: ["hospede", "imovel", "codigo", "saldo", "linkPagamento"],
    padrao: `💳 *Pagamento da sua reserva*

Olá, {{hospede}}! Segue o link para o pagamento da reserva {{codigo}} — {{imovel}}.

Valor em aberto: *{{saldo}}*

👉 {{linkPagamento}}

Qualquer dúvida, é só responder esta mensagem.`,
  },

  tarefa_limpeza: {
    rotulo: "Tarefa de limpeza",
    quando: "Quando uma faxina é designada a alguém.",
    para: "diarista",
    variaveis: ["diarista", "imovel", "endereco", "data", "hora", "prazo", "observacoes"],
    padrao: `🧹 *Nova Tarefa de Limpeza*

Olá, {{diarista}}!

🏠 *Imóvel:* {{imovel}}
📍 *Endereço:* {{endereco}}
🕐 *Data:* {{data}} às {{hora}}
⏰ *Prazo:* até {{prazo}}
{{observacoes}}

Por favor, confirme o recebimento! ✅`,
  },

  limpeza_atrasada: {
    rotulo: "Limpeza atrasada",
    quando: "Quando a faxina passa do prazo.",
    para: "diarista",
    variaveis: ["diarista", "imovel"],
    padrao: `⚠️ *ALERTA - Limpeza Atrasada*

{{diarista}}, a limpeza do imóvel *{{imovel}}* está atrasada!

Por favor, atualize o status ou entre em contato.`,
  },

  mensagem_livre: {
    rotulo: "Mensagem livre",
    quando: "Ponto de partida do disparo manual pelo painel.",
    para: "hospede",
    variaveis: ["hospede", "imovel", "codigo", "checkin", "checkout"],
    padrao: `Olá, {{hospede}}! Aqui é da Reservas Ita, sobre a sua reserva {{codigo}} — {{imovel}}.`,
  },
};

export type TemplateName = keyof typeof TEMPLATES;

/** Os textos de fábrica, por nome. */
export function defaultTemplates(): Record<string, string> {
  return Object.fromEntries(Object.entries(TEMPLATES).map(([nome, spec]) => [nome, spec.padrao]));
}

/**
 * Lê os modelos gravados e coloca em cima dos de fábrica.
 *
 * Nunca lança: um JSON corrompido na tabela de configurações faria toda
 * mensagem do sistema parar de sair, e o texto de fábrica serve.
 */
export async function loadTemplates(
  buscarSetting: (key: string) => Promise<{ value: string } | null>,
): Promise<Record<string, string>> {
  const textos = defaultTemplates();
  try {
    const linha = await buscarSetting(TEMPLATE_SETTING_KEY);
    if (!linha?.value) return textos;
    const guardados = JSON.parse(linha.value);
    if (!guardados || typeof guardados !== "object" || Array.isArray(guardados)) return textos;
    for (const nome of Object.keys(textos)) {
      const texto = (guardados as Record<string, unknown>)[nome];
      // Modelo vazio é engano de digitação, não "não mandar nada": cai no padrão.
      if (typeof texto === "string" && texto.trim()) textos[nome] = texto.slice(0, 4000);
    }
  } catch {
    // Mantém o padrão.
  }
  return textos;
}

/**
 * Troca `{{variavel}}` pelo valor.
 *
 * Só mexe no espaçamento num caso: a linha que existia apenas para mostrar uma
 * variável e cujo valor veio vazio é removida. Nenhuma outra linha em branco é
 * tocada, para o texto que alguém escreveu sair como escreveu.
 */
export function renderTemplate(
  texto: string,
  valores: Record<string, string | number | undefined | null>,
): string {
  return texto
    .split("\n")
    .map(linha => {
      let tinhaVariavel = false;
      const rendida = linha.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g, (_inteiro, nome: string) => {
        tinhaVariavel = true;
        const valor = valores[nome];
        return valor === undefined || valor === null ? "" : String(valor);
      });
      return { rendida, tinhaVariavel };
    })
    .filter(({ rendida, tinhaVariavel }) => !(tinhaVariavel && rendida.trim() === ""))
    .map(({ rendida }) => rendida)
    .join("\n");
}

/** Valida o que a tela de Configurações manda gravar. */
export function parseTemplatePayload(bruto: unknown): { textos: Record<string, string> } | { erro: string } {
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) return { erro: "Envie um objeto com os modelos." };
  const textos: Record<string, string> = {};
  for (const [nome, valor] of Object.entries(bruto as Record<string, unknown>)) {
    if (!(nome in TEMPLATES)) return { erro: `Modelo desconhecido: ${nome}` };
    if (typeof valor !== "string") return { erro: `O modelo ${nome} precisa ser texto.` };
    if (valor.length > 4000) return { erro: `O modelo ${nome} passou de 4000 caracteres.` };
    const texto = valor.trim();
    // Guardar só o que foi mudado deixa o padrão evoluir junto com o sistema.
    if (texto && texto !== TEMPLATES[nome].padrao.trim()) textos[nome] = texto;
  }
  return { textos };
}

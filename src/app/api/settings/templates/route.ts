/**
 * Modelos das mensagens de WhatsApp.
 *
 * Os textos moravam dentro do código em duas cópias separadas. Esta porta
 * entrega os de fábrica junto com os editados, para a tela mostrar o que o
 * sistema realmente vai mandar e permitir voltar ao padrão.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import {
  TEMPLATES,
  TEMPLATE_SETTING_KEY,
  loadTemplates,
  parseTemplatePayload,
  renderTemplate,
} from "@/lib/message-templates";
import { registrar } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  const emUso = await loadTemplates(key => prisma.setting.findUnique({ where: { key } }));

  const modelos = Object.entries(TEMPLATES).map(([nome, spec]) => ({
    nome,
    rotulo: spec.rotulo,
    quando: spec.quando,
    para: spec.para,
    variaveis: spec.variaveis,
    padrao: spec.padrao,
    texto: emUso[nome],
    editado: emUso[nome] !== spec.padrao,
  }));

  return NextResponse.json({ modelos }, { headers });
}

export async function PUT(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  let corpo: unknown;
  try {
    corpo = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
  }

  const resultado = parseTemplatePayload((corpo as { modelos?: unknown })?.modelos ?? corpo);
  if ("erro" in resultado) return NextResponse.json({ error: resultado.erro }, { status: 400, headers });

  const anterior = await prisma.setting.findUnique({ where: { key: TEMPLATE_SETTING_KEY } });
  const valor = JSON.stringify(resultado.textos);

  await prisma.setting.upsert({
    where: { key: TEMPLATE_SETTING_KEY },
    create: { key: TEMPLATE_SETTING_KEY, value: valor },
    update: { value: valor },
  });

  const mudados = Object.keys(resultado.textos);
  await registrar(prisma, {
    entity: "settings",
    entityId: TEMPLATE_SETTING_KEY,
    action: "update",
    field: "modelos de mensagem",
    before: anterior?.value ? Object.keys(JSON.parse(anterior.value)).join(", ") : "todos no padrão",
    after: mudados.length ? mudados.join(", ") : "todos no padrão",
    summary: mudados.length
      ? `Modelos de mensagem alterados: ${mudados.join(", ")}`
      : "Modelos de mensagem voltaram ao texto de fábrica",
    user,
  });

  return NextResponse.json({ ok: true, editados: mudados }, { headers });
}

/** POST — pré-visualiza um modelo com valores de exemplo, sem enviar nada. */
export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  let corpo: { nome?: unknown; texto?: unknown };
  try {
    corpo = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
  }

  const nome = typeof corpo.nome === "string" ? corpo.nome : "";
  if (!(nome in TEMPLATES)) return NextResponse.json({ error: "Modelo desconhecido." }, { status: 400, headers });
  const texto = typeof corpo.texto === "string" && corpo.texto.trim() ? corpo.texto.slice(0, 4000) : TEMPLATES[nome].padrao;

  const exemplo: Record<string, string> = {
    hospede: "Maria Silva",
    diarista: "Ana Souza",
    imovel: "Casa dos Coqueiros",
    endereco: "Rua das Palmeiras, 120 — Itanhaém/SP",
    codigo: "RA7K2M91",
    checkin: "20/12/2026",
    checkout: "27/12/2026",
    horaCheckin: "14:00",
    horaCheckout: "12:00",
    noites: "7",
    total: "R$ 4.900,00",
    saldo: "R$ 2.450,00",
    valor: "R$ 1.225,00",
    parcela: "2ª parcela",
    vencimento: "10/12/2026",
    atraso: "3 dias atrás",
    data: "27/12/2026",
    hora: "12:00",
    prazo: "16:00",
    observacoes: "\n📝 *Observações:* conferir a churrasqueira",
    linkCheckin: "https://exemplo/checkin/RA7K2M91?access_token=…",
    linkContrato: "https://exemplo/contrato/RA7K2M91?access_token=…",
    linkPagamento: "https://exemplo/pagar/RA7K2M91?access_token=…",
    linkPainel: "https://exemplo/payments",
    linkPesquisa: "",
  };

  return NextResponse.json({ previa: renderTemplate(texto, exemplo) }, { headers });
}

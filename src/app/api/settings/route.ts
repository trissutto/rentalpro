import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";

const INTERNAL_PREFIXES = ["payment-attempt:", "payment-receipt:", "payment-binding:"];

/**
 * Estado interno do sistema que mora na tabela de configuração mas NÃO é
 * configuração: cada uma destas chaves tem a sua própria porta, com validação
 * e registro na auditoria.
 *
 * Esta porta aqui é genérica — grava qualquer chave com qualquer texto e não
 * registra nada. Sem esta lista, um administrador podia mover o fechamento
 * contábil por ela e passar por cima da recusa de fechar período futuro e do
 * registro de quem fechou o quê; podia reescrever a data da última cópia e
 * fazer o painel dizer que o backup está em dia sem existir backup; e podia
 * trocar a lista de despesas recorrentes sem a validação de valor e dia.
 *
 * Não é escalada de privilégio: quem chega aqui já é administrador. É perda de
 * rastro, que é o que a auditoria existe para evitar — inclusive do próprio
 * administrador, que é quem mais precisa poder provar o que fez.
 */
const INTERNAL_KEYS = new Set([
  "financeiro_fechado_ate",   // /api/fechamento
  "despesas_recorrentes",     // /api/despesas-recorrentes
  "message_templates",        // /api/settings/templates
  "backup_ultimo",            // /api/cron/backup
  "backup_ultima_falha",
  "backup_ultima_tentativa",
  "backup_em_andamento",
]);

const isInternalKey = (key: string) =>
  INTERNAL_KEYS.has(key) || INTERNAL_PREFIXES.some(prefix => key.startsWith(prefix));

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const settings = await prisma.setting.findMany();
  const map: Record<string, string> = {};
  for (const s of settings) {
    if (isInternalKey(s.key)) continue;
    // Mask secret tokens in response
    if (s.key === "mp_access_token" && s.value) {
      map[s.key] = s.value.slice(0, 8) + "••••••••••••••••••••••••••••";
    } else {
      map[s.key] = s.value;
    }
  }
  return NextResponse.json({ settings: map });
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  const body = await req.json();
  const { key, value } = body as { key: string; value: string };

  if (typeof key !== "string" || !key || typeof value !== "string" || isInternalKey(key)) {
    return NextResponse.json({ error: "key e value obrigatórios" }, { status: 400 });
  }

  // Don't allow overwriting with masked value
  if (value.includes("••••")) {
    return NextResponse.json({ success: true, message: "Sem alteração" });
  }

  // Trim whitespace from tokens to avoid silent auth failures
  const cleanValue = value.trim();

  const setting = await prisma.setting.upsert({
    where: { key },
    update: { value: cleanValue },
    create: { key, value: cleanValue },
  });

  return NextResponse.json({ setting });
}

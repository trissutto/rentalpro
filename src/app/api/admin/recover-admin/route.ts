/**
 * Recuperação de acesso de administrador.
 *
 * Existe por causa de 01/12/2026: um administrador trocou o próprio perfil
 * para proprietário e perdeu a tela de Usuários — a única que permitiria
 * desfazer. Sem outro administrador disponível, não havia caminho de volta.
 *
 * É a porta mais perigosa do sistema, porque devolve acesso total. Por isso
 * ela nasce fechada e exige três coisas ao mesmo tempo:
 *
 *  1. `ADMIN_RECOVERY_SECRET` — segredo só desta rota. NÃO reaproveita o
 *     CRON_SECRET, que vive nas tarefas agendadas da máquina do usuário:
 *     se aquele vazar, não vira promoção a administrador, e cada um gira
 *     no seu tempo.
 *  2. `ADMIN_RECOVERY_EMAIL` — a conta que pode ser recuperada. A rota só
 *     mexe nela, e em mais nenhuma.
 *  3. O segredo vindo em CABEÇALHO, nunca na URL: query string entra em log
 *     de proxy, histórico de navegador e cabeçalho Referer.
 *
 * Faltando qualquer das variáveis, responde 503 sem tocar no banco. A
 * comparação do segredo é em tempo constante e há limite de tentativas por IP.
 *
 * Toda recuperação que muda algo deixa uma notificação com IP, agente e
 * horário. Se alguém usar isto sem a equipe saber, o registro fica no painel.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { ipDaRequisicao, verificarLimite } from "@/lib/rate-limit";

const headers = { "Cache-Control": "no-store" };

/** Compara em tempo constante, sem vazar o tamanho do segredo pelo caminho. */
function segredoConfere(informado: string, esperado: string): boolean {
  const a = createHash("sha256").update(informado).digest();
  const b = createHash("sha256").update(esperado).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  const esperado = process.env.ADMIN_RECOVERY_SECRET?.trim();
  const alvo = process.env.ADMIN_RECOVERY_EMAIL?.trim().toLowerCase();
  if (!esperado || !alvo) {
    return NextResponse.json({
      error: "Recuperação desativada. Configure ADMIN_RECOVERY_SECRET e ADMIN_RECOVERY_EMAIL no servidor para abrir esta porta.",
    }, { status: 503, headers });
  }

  const ip = ipDaRequisicao(req);
  const limite = verificarLimite(`recover-admin:${ip}`, 5, 10 * 60_000, 30 * 60_000);
  if (!limite.permitido) {
    return NextResponse.json({ error: "Muitas tentativas. Aguarde e tente de novo." }, {
      status: 429, headers: { ...headers, "Retry-After": String(limite.esperarSegundos) },
    });
  }

  // Só cabeçalho: um segredo na URL sobrevive em lugares que ninguém limpa.
  const informado = req.headers.get("x-admin-recovery-secret")
    ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!informado || !segredoConfere(informado, esperado)) {
    console.error(`[recover-admin] tentativa recusada de ${ip}`);
    return NextResponse.json({ error: "Não autorizado" }, { status: 401, headers });
  }

  const user = await prisma.user.findUnique({
    where: { email: alvo },
    select: { id: true, name: true, role: true, active: true },
  });
  if (!user) {
    console.error("[recover-admin] ADMIN_RECOVERY_EMAIL não corresponde a nenhuma conta");
    return NextResponse.json({ error: "Conta de recuperação não encontrada." }, { status: 404, headers });
  }

  if (user.role === "ADMIN" && user.active) {
    return NextResponse.json({
      ok: true, changed: false, name: user.name,
      message: "A conta já é administradora e está ativa. Nada foi alterado.",
    }, { headers });
  }

  // Reativar faz parte: desativar a própria conta prende do mesmo jeito que
  // rebaixar o perfil, e esta rota é a saída para os dois casos. O estado
  // anterior fica registrado, então uma reativação indevida é visível.
  const anterior = { role: user.role, active: user.active };
  await prisma.$transaction(async tx => {
    await tx.user.update({ where: { id: user.id }, data: { role: "ADMIN", active: true } });
    await tx.notification.create({ data: {
      type: "ADMIN_RECOVERY",
      title: "Acesso de administrador recuperado",
      message: `A conta de ${user.name} voltou a ser administradora pela rota de recuperação.`,
      data: JSON.stringify({
        userId: user.id, anterior, em: new Date().toISOString(),
        ip, agente: req.headers.get("user-agent")?.slice(0, 200) ?? "desconhecido",
      }),
    } });
  });
  console.warn(`[recover-admin] perfil restaurado para ADMIN de ${ip} (antes: ${anterior.role}, ativo: ${anterior.active})`);

  return NextResponse.json({
    ok: true, changed: true, name: user.name, anterior,
    message: "Perfil restaurado para administrador. Saia e entre de novo no sistema para o menu voltar.",
  }, { headers });
}

/** A recuperação muda estado; GET existe só para dizer isso em voz alta. */
export async function GET() {
  return NextResponse.json({ error: "Use POST para recuperar o acesso." }, { status: 405, headers });
}

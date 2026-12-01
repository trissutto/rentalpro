/**
 * Recuperação de acesso de administrador.
 *
 * Existe por causa de 01/12/2026: um administrador trocou o próprio perfil
 * para proprietário e perdeu a tela de Usuários — a única que permitiria
 * desfazer. Sem outro administrador disponível, não havia caminho de volta.
 *
 * É uma porta de emergência, então nasce fechada e só abre com dois fatores:
 *
 *  1. o segredo de cron/admin (`CRON_SECRET`), o mesmo das rotas irmãs;
 *  2. `ADMIN_RECOVERY_EMAIL` configurada no servidor — a rota só devolve o
 *     perfil dessa conta, e de mais nenhuma. Sem a variável, responde 503.
 *
 * O e-mail fica no ambiente, não no código: assim a conta protegida não é
 * versionada e a porta pode ser fechada removendo a variável.
 *
 * Toda recuperação deixa uma notificação no sistema. Se alguém usar isto sem
 * que a equipe saiba, o registro aparece no painel.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkCronSecret } from "@/lib/cron-auth";

const headers = { "Cache-Control": "no-store" };

export async function POST(req: NextRequest) {
  const url = new URL(req.url);
  const denied = checkCronSecret(url.searchParams.get("secret") ?? req.headers.get("x-cron-secret"));
  if (denied) return denied;

  const alvo = process.env.ADMIN_RECOVERY_EMAIL?.trim().toLowerCase();
  if (!alvo) {
    return NextResponse.json({
      error: "Recuperação desativada. Configure ADMIN_RECOVERY_EMAIL no servidor com a conta que pode ser recuperada.",
    }, { status: 503, headers });
  }

  const user = await prisma.user.findUnique({
    where: { email: alvo },
    select: { id: true, name: true, role: true, active: true },
  });
  if (!user) {
    // Não revela se a conta existe para quem só adivinhou o segredo.
    console.error("[recover-admin] ADMIN_RECOVERY_EMAIL não corresponde a nenhuma conta");
    return NextResponse.json({ error: "Conta de recuperação não encontrada." }, { status: 404, headers });
  }

  if (user.role === "ADMIN" && user.active) {
    return NextResponse.json({
      ok: true, changed: false, name: user.name,
      message: "A conta já é administradora e está ativa. Nada foi alterado.",
    }, { headers });
  }

  const anterior = { role: user.role, active: user.active };
  await prisma.$transaction(async tx => {
    await tx.user.update({ where: { id: user.id }, data: { role: "ADMIN", active: true } });
    await tx.notification.create({ data: {
      type: "ADMIN_RECOVERY",
      title: "Acesso de administrador recuperado",
      message: `A conta de ${user.name} voltou a ser administradora pela rota de recuperação.`,
      data: JSON.stringify({ userId: user.id, anterior, em: new Date().toISOString() }),
    } });
  });
  console.warn(`[recover-admin] perfil restaurado para ADMIN (antes: ${anterior.role}, ativo: ${anterior.active})`);

  return NextResponse.json({
    ok: true, changed: true, name: user.name, anterior,
    message: "Perfil restaurado para administrador. Saia e entre de novo no sistema para o menu voltar.",
  }, { headers });
}

/** A recuperação muda estado; GET existe só para dizer isso em voz alta. */
export async function GET() {
  return NextResponse.json({ error: "Use POST para recuperar o acesso." }, { status: 405, headers });
}

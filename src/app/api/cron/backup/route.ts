/**
 * Backup diário, feito pelo servidor.
 *
 * O backup dependia de uma tarefa agendada no computador do usuário: com ele
 * desligado, não existia cópia daquele dia, e ninguém era avisado.
 *
 * Esta rota faz a cópia local (protege contra engano) e o workflow que a chama
 * baixa o arquivo para fora (protege contra perda do volume). As duas coisas
 * resolvem problemas diferentes e por isso as duas existem.
 *
 * Também serve de porta para o painel saber como está o backup: o GET sem
 * segredo, autenticado como administrador, só CONSULTA.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { checkCronSecret } from "@/lib/cron-auth";
import { estadoDoBackup, fazerBackup, HORAS_PARA_RECLAMAR, MANTER } from "@/lib/backup";
import { registrar } from "@/lib/audit";

export const maxDuration = 120;

const headers = { "Cache-Control": "private, no-store" };

/** Aviso interno de backup. Id fixo por dia para não encher a tela. */
const idDoAviso = (prefixo: string, dia: string) => `backup_${prefixo}_${dia}`;

export async function GET(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret");

  // Sem segredo, a rota é de consulta e só para administrador.
  if (!secret) {
    const user = await getAuthUser(req);
    if (!user || user.role !== "ADMIN") {
      return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
    }
    const estado = await estadoDoBackup(prisma);
    return NextResponse.json({ ...estado, manter: MANTER, horasParaReclamar: HORAS_PARA_RECLAMAR }, { headers });
  }

  const denied = checkCronSecret(secret);
  if (denied) return denied;

  const agora = new Date();
  const dia = agora.toISOString().slice(0, 10);
  const resultado = await fazerBackup(prisma, agora);

  if (resultado.ok) {
    // Avisa quando o backup voltou depois de um intervalo grande: é o sinal de
    // que a rotina estava parada, que é justamente o que não se percebia.
    if (resultado.desdeOUltimo !== null && resultado.desdeOUltimo !== undefined
      && resultado.desdeOUltimo >= HORAS_PARA_RECLAMAR) {
      await prisma.notification.upsert({
        where: { id: idDoAviso("retomado", dia) },
        create: {
          id: idDoAviso("retomado", dia),
          type: "BACKUP_ATRASADO",
          title: "Backup estava parado",
          message: `O backup voltou a rodar depois de ${resultado.desdeOUltimo} horas sem cópia nenhuma. `
            + "Confira se a rotina está agendada.",
          data: JSON.stringify({ horas: resultado.desdeOUltimo }),
        },
        update: {},
      });
    }
    await registrar(prisma, {
      entity: "settings",
      entityId: "backup",
      action: "create",
      field: "backup",
      after: resultado.arquivo,
      summary: `Backup gerado: ${resultado.arquivo} (${Math.round((resultado.bytes ?? 0) / 1024)} KB)`
        + (resultado.apagados?.length ? `, ${resultado.apagados.length} cópia(s) antiga(s) removida(s)` : ""),
      user: null,
    });
    return NextResponse.json(resultado, { headers });
  }

  // Falha de backup é aviso interno, não log silencioso: falha silenciosa é
  // exatamente o que se descobre no dia em que o backup faz falta.
  await prisma.notification.upsert({
    where: { id: idDoAviso("falha", dia) },
    create: {
      id: idDoAviso("falha", dia),
      type: "BACKUP_FALHOU",
      title: "Backup falhou",
      message: `A cópia do banco não foi concluída: ${String(resultado.erro).slice(0, 300)}`,
      data: JSON.stringify({ erro: resultado.erro }),
    },
    update: { message: `A cópia do banco não foi concluída: ${String(resultado.erro).slice(0, 300)}` },
  }).catch(() => {});

  console.error("[backup] falhou:", resultado.erro);
  // 503 de propósito: o workflow que chama precisa falhar visivelmente, senão
  // o backup "passa" todos os dias sem produzir arquivo.
  return NextResponse.json({ ok: false, erro: resultado.erro }, { status: 503, headers });
}

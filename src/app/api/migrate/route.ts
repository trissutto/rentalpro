import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkCronSecret } from "@/lib/cron-auth";
import { applyDbStatements } from "@/lib/db-migrations";

/**
 * GET /api/migrate?secret=XXX
 * Aplica a estrutura do banco sem precisar de `npx prisma db push`.
 * Pode ser chamada mais de uma vez — cada instrução é idempotente.
 *
 * A lista vem de `lib/db-migrations.ts`, a mesma que o arranque usa: antes
 * estava repetida aqui à mão e bastava esquecer uma linha para o banco da rota
 * ficar diferente do banco do arranque.
 *
 * Passou a exigir segredo: estava aberta na internet. Mesmo só adicionando
 * colunas, deixava qualquer um disparar alteração de schema à vontade e ainda
 * devolvia a estrutura do banco na resposta.
 */
export async function GET(req: NextRequest) {
  const denied = checkCronSecret(new URL(req.url).searchParams.get("secret"));
  if (denied) return denied;

  const resultados = await applyDbStatements(
    sql => prisma.$executeRawUnsafe(sql),
    sql => prisma.$queryRawUnsafe(sql),
  );
  const falhas = resultados.filter(r => r.status === "falhou").length;

  const escapar = (texto: string) =>
    texto.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

  const linhas = resultados
    .map(({ label, status, erro }) => {
      const marca = status === "aplicado" ? "✅" : status === "existia" ? "⏭" : "❌";
      const classe = status === "aplicado" ? "ok" : status === "existia" ? "skip" : "err";
      const texto = `${marca} ${label}${status === "existia" ? " (já existe)" : erro ? `: ${erro}` : ""}`;
      return `<li class="${classe}">${escapar(texto)}</li>`;
    })
    .join("\n    ");

  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <title>Migração do banco</title>
  <style>
    body { font-family: monospace; background: #0f172a; color: #e2e8f0; padding: 2rem; }
    h1 { color: #38bdf8; }
    li { margin: 4px 0; font-size: 1.1rem; }
    .ok { color: #4ade80; }
    .skip { color: #94a3b8; }
    .err { color: #f87171; }
    .done { margin-top: 2rem; padding: 1rem; background: #1e3a5f; border-radius: 8px; color: #7dd3fc; }
    .done.falha { background: #4c1d24; color: #fecaca; }
  </style>
</head>
<body>
  <h1>🗄 Estrutura do banco de dados</h1>
  <ul>
    ${linhas}
  </ul>
  <div class="done${falhas ? " falha" : ""}">
    ${falhas
      ? `⚠ ${falhas} instrução(ões) não puderam ser aplicadas. Confira a lista acima antes de usar o sistema.`
      : "✅ Banco em dia com o schema."}
    <br><br>
    <a href="/properties" style="color:#38bdf8">← Voltar para Imóveis</a>
  </div>
</body>
</html>`;

  return new NextResponse(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" },
  });
}

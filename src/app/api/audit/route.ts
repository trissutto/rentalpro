/**
 * Trilha de auditoria.
 *
 * Duas leituras diferentes saem da mesma porta:
 *
 * · histórico de UM registro (`entity` + `entityId`) — operacional. A equipe
 *   precisa disso para resolver divergência com hóspede: quem mudou a data,
 *   quem mudou o valor, quando.
 *
 * · o log inteiro, sem `entityId` — administração. Lista toda alteração do
 *   sistema, troca de perfil de acesso incluída, e isso não é assunto de
 *   equipe: é justamente o que se olha quando se desconfia de alguém.
 *
 * Os registros de usuário e de configuração são só do administrador em
 * qualquer das duas leituras.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";

const headers = { "Cache-Control": "private, no-store" };

/** Entidades cujo histórico é assunto de administrador, e de mais ninguém. */
const SO_ADMIN = ["user", "settings", "financial"];

const ENTIDADES = ["reservation", "property", "cleaning", "user", "settings", "financial"];

// Sem `export`: um arquivo de rota só pode exportar os handlers, e o Next
// recusa a compilação se houver qualquer outro export aqui.
const ROTULO_ENTIDADE: Record<string, string> = {
  reservation: "Reserva",
  property: "Imóvel",
  cleaning: "Limpeza",
  user: "Usuário",
  settings: "Configuração",
  financial: "Lançamento",
};

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const query = new URL(req.url).searchParams;
  const entity = query.get("entity");
  const entityId = query.get("entityId");
  const termo = (query.get("q") ?? "").trim().slice(0, 80);
  const autor = query.get("autor");
  const limite = Math.min(500, Math.max(1, Math.floor(Number(query.get("limit")) || 100)));
  const cursor = query.get("cursor");

  if (entity && !ENTIDADES.includes(entity)) {
    return NextResponse.json({ error: "Registro desconhecido." }, { status: 400, headers });
  }

  // Equipe só lê o histórico de um registro específico, e nunca dos sensíveis.
  if (user.role !== "ADMIN") {
    if (!entityId) {
      return NextResponse.json({
        error: "O log completo é do administrador. Abra o histórico de uma reserva.",
      }, { status: 403, headers });
    }
    if (!entity || SO_ADMIN.includes(entity)) {
      return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
    }
  }

  const de = query.get("de") ? new Date(query.get("de") + "T00:00:00") : null;
  const ate = query.get("ate") ? new Date(query.get("ate") + "T23:59:59") : null;
  if ((de && Number.isNaN(de.getTime())) || (ate && Number.isNaN(ate.getTime()))) {
    return NextResponse.json({ error: "Período inválido." }, { status: 400, headers });
  }

  const onde = {
    ...(entity ? { entity } : user.role === "ADMIN" ? {} : { entity: { notIn: SO_ADMIN } }),
    ...(entityId ? { entityId } : {}),
    ...(autor ? { userId: autor } : {}),
    ...(de || ate ? { createdAt: { ...(de ? { gte: de } : {}), ...(ate ? { lte: ate } : {}) } } : {}),
    ...(termo
      ? {
          OR: [
            { summary: { contains: termo } },
            { userName: { contains: termo } },
            { entityId: { contains: termo } },
          ],
        }
      : {}),
  };

  const linhas = await prisma.auditLog.findMany({
    where: onde,
    orderBy: { createdAt: "desc" },
    take: limite + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });

  const temMais = linhas.length > limite;
  const registros = temMais ? linhas.slice(0, limite) : linhas;

  // Autores que aparecem no recorte, para a tela poder filtrar por pessoa.
  const autores = user.role === "ADMIN" && !entityId
    ? (await prisma.auditLog.groupBy({ by: ["userId", "userName"], where: onde, _count: { _all: true } }))
        .filter(linha => !!linha.userId)
        .map(linha => ({ id: linha.userId!, nome: linha.userName, alteracoes: linha._count._all }))
        .sort((a, b) => b.alteracoes - a.alteracoes)
    : [];

  return NextResponse.json({
    registros,
    autores,
    proximo: temMais ? registros[registros.length - 1]?.id ?? null : null,
    rotulos: ROTULO_ENTIDADE,
  }, { headers });
}

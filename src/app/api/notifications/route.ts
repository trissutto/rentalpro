/**
 * Avisos internos do sistema.
 *
 * A tabela de notificações já era gravada — pagamento que precisa de
 * conferência, recuperação de acesso de administrador — e nenhuma tela lia.
 * Os avisos se acumulavam sem ninguém ver.
 *
 * Proprietário não entra aqui: o que se registra é operação interna.
 *
 * Nem todo aviso é operacional. O de recuperação de acesso é trilha de
 * auditoria: existe para o administrador descobrir que alguém devolveu
 * privilégio a uma conta. Se a equipe inteira pudesse vê-lo — e marcá-lo como
 * lido — quem usasse a porta de emergência apagaria o próprio rastro antes de
 * alguém notar. Esses tipos só aparecem para administrador, na leitura, na
 * contagem e na baixa.
 *
 * O campo `data` guarda contexto técnico (IP, agente, perfil anterior) e nunca
 * sai cru: a resposta entrega só o que a tela usa.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";

const headers = { "Cache-Control": "private, no-store" };

/** Avisos de segurança: administrador vê, mais ninguém. */
const SO_ADMIN = ["ADMIN_RECOVERY"];

const recorte = (role: string) => (role === "ADMIN" ? {} : { type: { notIn: SO_ADMIN } });

/** Só a reserva ligada ao aviso interessa à tela; o resto fica no servidor. */
function reservaDoAviso(bruto: string | null): string | null {
  if (!bruto) return null;
  try {
    const corpo = JSON.parse(bruto);
    return typeof corpo?.reservationId === "string" ? corpo.reservationId : null;
  } catch {
    return null;
  }
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  const query = new URL(req.url).searchParams;
  const somenteNaoLidos = query.get("naoLidos") === "1";
  const limite = Math.min(200, Math.max(1, Math.floor(Number(query.get("limit")) || 60)));
  const permitido = recorte(user.role);

  const [linhas, naoLidos] = await Promise.all([
    prisma.notification.findMany({
      where: { ...permitido, ...(somenteNaoLidos ? { readAt: null } : {}) },
      orderBy: { createdAt: "desc" },
      take: limite,
      select: { id: true, type: true, title: true, message: true, data: true, readAt: true, createdAt: true },
    }),
    prisma.notification.count({ where: { ...permitido, readAt: null } }),
  ]);

  const avisos = linhas.map(({ data, ...aviso }) => ({ ...aviso, reservaId: reservaDoAviso(data) }));
  return NextResponse.json({ avisos, naoLidos }, { headers });
}

/** Marca avisos como lidos: `{ ids: [...] }` ou `{ todos: true }`. */
export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  try {
    const body = await req.json();
    const agora = new Date();
    const permitido = recorte(user.role);

    if (body.todos === true) {
      const { count } = await prisma.notification.updateMany({ where: { ...permitido, readAt: null }, data: { readAt: agora } });
      return NextResponse.json({ ok: true, marcados: count }, { headers });
    }

    const ids = Array.isArray(body.ids) ? body.ids.filter((id: unknown) => typeof id === "string" && id.length <= 60) : [];
    if (!ids.length || ids.length > 200) return NextResponse.json({ error: "Informe de 1 a 200 avisos." }, { status: 400, headers });

    // O recorte vale também aqui: adivinhar o id de um aviso de segurança não
    // pode servir para dar baixa nele.
    const { count } = await prisma.notification.updateMany({
      where: { ...permitido, id: { in: ids }, readAt: null }, data: { readAt: agora },
    });
    return NextResponse.json({ ok: true, marcados: count }, { headers });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    return NextResponse.json({ error: "Não foi possível atualizar os avisos." }, { status: 503, headers });
  }
}

/**
 * Taxa de comissão dos colaboradores, em massa.
 *
 * Os colaboradores nasceram com 0% e, enquanto a taxa estiver zerada, toda
 * comissão calcula R$ 0,00 — o painel funciona e não mostra nada, o que é pior
 * do que mostrar um erro. Preencher um por um é o tipo de tarefa que fica pela
 * metade, então existe esta porta.
 *
 * O que ela NÃO faz: mexer em reserva já lançada. A taxa fica congelada em cada
 * reserva no momento da locação, de propósito — mudar o cadastro não reescreve
 * o que já foi combinado. Reserva antiga se ajusta pela atribuição de
 * colaborador (`/api/commissions/assign`), uma a uma e vendo o valor.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { CommissionError, parseCommissionRate } from "@/lib/commission";
import { registrar, porcentagem } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  try {
    const body = await req.json();
    const taxa = parseCommissionRate(body.taxa, "A taxa de comissão");
    const somenteZerados = body.somenteZerados === true;
    const incluirInativos = body.incluirInativos === true;

    const lista: unknown = body.userIds;
    let userIds: string[] | null = null;
    if (lista !== undefined && lista !== null) {
      if (!Array.isArray(lista) || lista.length === 0 || lista.length > 200
        || lista.some(id => typeof id !== "string" || !id || id.length > 60)) {
        return NextResponse.json({ error: "Informe de 1 a 200 usuários." }, { status: 400, headers });
      }
      userIds = [...new Set(lista as string[])];
    }

    const alvo = {
      // Proprietário não aluga: dar taxa de comissão a ele só confundiria as
      // telas, que já filtram OWNER da lista de colaboradores.
      role: { not: "OWNER" },
      ...(incluirInativos ? {} : { active: true }),
      ...(somenteZerados ? { commissionRate: 0 } : {}),
      ...(userIds ? { id: { in: userIds } } : {}),
    };

    const antes = await prisma.user.findMany({
      where: alvo,
      select: { id: true, name: true, commissionRate: true },
      orderBy: { name: "asc" },
    });
    const mudam = antes.filter(pessoa => pessoa.commissionRate !== taxa);

    if (!mudam.length) {
      return NextResponse.json({ atualizados: 0, taxa, mensagem: "Nenhum colaborador precisava de ajuste." }, { headers });
    }

    const { count } = await prisma.user.updateMany({ where: { id: { in: mudam.map(p => p.id) } }, data: { commissionRate: taxa } });

    for (const pessoa of mudam) {
      await registrar(prisma, {
        entity: "user",
        entityId: pessoa.id,
        action: "update",
        field: "commissionRate",
        before: pessoa.commissionRate,
        after: taxa,
        summary: `Taxa de comissão de ${pessoa.name}: ${porcentagem(pessoa.commissionRate)} → ${porcentagem(taxa)}`,
        user,
      });
    }

    return NextResponse.json({
      atualizados: count,
      taxa,
      nomes: mudam.map(p => p.name),
      // A tela avisa: isto não muda reserva antiga.
      aviso: "As reservas já lançadas mantêm a taxa congelada. Para corrigi-las, use a atribuição de colaborador.",
    }, { headers });
  } catch (error) {
    if (error instanceof CommissionError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    return NextResponse.json({ error: "Não foi possível aplicar a taxa." }, { status: 503, headers });
  }
}

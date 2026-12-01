/**
 * Taxa de comissão da administradora em vários imóveis de uma vez.
 *
 * 13 dos 15 imóveis estavam com 0%, o que faz toda reserva calcular repasse
 * integral ao proprietário. Corrigir um por um pela tela de edição é lento e
 * fácil de esquecer metade no caminho.
 *
 * `somenteZerados` existe para o caso comum: acertar quem está em 0% sem
 * mexer nos imóveis que já têm uma taxa negociada diferente.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { CommissionError, parseCommissionRate } from "@/lib/commission";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  try {
    const body = await req.json();
    const rate = parseCommissionRate(body.rate, "A taxa de comissão do imóvel");
    const somenteZerados = body.somenteZerados === true;
    const incluirArquivados = body.incluirArquivados === true;

    const where = {
      ...(somenteZerados ? { commissionRate: 0 } : {}),
      ...(incluirArquivados ? {} : { active: true }),
    };

    const alvos = await prisma.property.findMany({ where, select: { id: true, name: true, commissionRate: true } });
    const mudam = alvos.filter(imovel => imovel.commissionRate !== rate);
    if (!mudam.length) {
      return NextResponse.json({ ok: true, alterados: 0, mensagem: "Nenhum imóvel precisava de ajuste." }, { headers });
    }

    await prisma.property.updateMany({ where: { id: { in: mudam.map(imovel => imovel.id) } }, data: { commissionRate: rate } });

    // A taxa vale para reservas novas: as já lançadas guardam os valores
    // calculados no momento da locação e não são reescritas por aqui.
    return NextResponse.json({
      ok: true, rate, alterados: mudam.length, nomes: mudam.map(imovel => imovel.name).slice(0, 20),
      mensagem: "Vale para reservas novas; as já lançadas mantêm os valores do momento da locação.",
    }, { headers });
  } catch (error) {
    if (error instanceof CommissionError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    return NextResponse.json({ error: "Não foi possível atualizar as taxas." }, { status: 503, headers });
  }
}

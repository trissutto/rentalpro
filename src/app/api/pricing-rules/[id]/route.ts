/**
 * Alterar e remover uma regra de preço.
 *
 * A rota aceitava qualquer sessão autenticada e gravava o corpo quase direto:
 * um proprietário podia reescrever o preço de imóvel alheio, e nada validava
 * o valor.
 *
 * Preço é dinheiro: alterar é de administração e equipe, e tudo fica na
 * auditoria. Um preço que mudou sem rastro é discussão garantida depois.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { registrar } from "@/lib/audit";
import { descreverRegra, lerRegra } from "@/lib/pricing-rules";
import { ehRegraDeDia } from "@/lib/pricing-day";

const headers = { "Cache-Control": "private, no-store" };

async function carregar(id: string) {
  return prisma.pricingRule.findUnique({
    where: { id },
    select: {
      id: true, propertyId: true, name: true, type: true, daysOfWeek: true,
      startDate: true, endDate: true, priceType: true, value: true,
      priority: true, minNights: true, active: true,
      property: { select: { name: true } },
    },
  });
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const atual = await carregar(params.id);
    if (!atual) return NextResponse.json({ error: "Regra não encontrada." }, { status: 404, headers });

    const body = await req.json();
    // Campos ausentes mantêm o que estava: a tela manda um campo por vez
    // quando só liga ou desliga a regra.
    const dados = lerRegra(body, atual);

    const rule = await prisma.pricingRule.update({ where: { id: params.id }, data: dados });

    await registrar(prisma, {
      entity: "property",
      entityId: atual.propertyId,
      action: "update",
      field: "regra de preco",
      before: descreverRegra(atual),
      after: descreverRegra(dados),
      summary: `Regra de preço alterada em ${atual.property.name}: ${descreverRegra(atual)} → ${descreverRegra(dados)}`,
      user,
    });

    return NextResponse.json({ rule }, { headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    const mensagem = erro instanceof Error ? erro.message : "";
    if (mensagem && !/prisma|database/i.test(mensagem)) {
      return NextResponse.json({ error: mensagem }, { status: 400, headers });
    }
    console.error("Erro ao alterar regra de preço:", erro);
    return NextResponse.json({ error: "Não foi possível alterar a regra." }, { status: 503, headers });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const atual = await carregar(params.id);
    if (!atual) return NextResponse.json({ error: "Regra não encontrada." }, { status: 404, headers });

    await prisma.pricingRule.delete({ where: { id: params.id } });

    await registrar(prisma, {
      entity: "property",
      entityId: atual.propertyId,
      action: "delete",
      field: ehRegraDeDia(atual) ? "preco do dia" : "regra de preco",
      before: descreverRegra(atual),
      summary: `Regra de preço removida de ${atual.property.name}: ${descreverRegra(atual)}`,
      user,
    });

    return NextResponse.json({ success: true }, { headers });
  } catch (erro) {
    console.error("Erro ao remover regra de preço:", erro);
    return NextResponse.json({ error: "Não foi possível remover a regra." }, { status: 503, headers });
  }
}

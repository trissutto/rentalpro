/**
 * Regras de preço.
 *
 * A rota aceitava qualquer sessão autenticada e gravava o corpo quase direto:
 * um proprietário podia criar regra de preço em imóvel alheio, e nada checava
 * o valor — um multiplicador negativo ou um "0.1" digitado no lugar de "1.0"
 * entrava e passava a cobrar errado em toda cotação.
 *
 * Preço é dinheiro: criar e mudar regra é de administração e equipe; o
 * proprietário lê as regras dos imóveis dele.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { registrar } from "@/lib/audit";
import { descreverRegra, lerRegra } from "@/lib/pricing-rules";

const headers = { "Cache-Control": "private, no-store" };


export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401, headers });

  const propertyId = new URL(req.url).searchParams.get("propertyId");

  const rules = await prisma.pricingRule.findMany({
    where: {
      ...(propertyId ? { propertyId } : {}),
      // Proprietário lê as regras dos imóveis dele, e de mais ninguém.
      ...(user.role === "OWNER" ? { property: { ownerId: user.id } } : {}),
    },
    orderBy: [{ priority: "desc" }, { createdAt: "asc" }],
  });

  return NextResponse.json({ rules }, { headers });
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const body = await req.json();
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    if (!propertyId) return NextResponse.json({ error: "Informe o imóvel." }, { status: 400, headers });

    const imovel = await prisma.property.findUnique({ where: { id: propertyId }, select: { id: true, name: true } });
    if (!imovel) return NextResponse.json({ error: "Imóvel não encontrado." }, { status: 404, headers });

    const dados = lerRegra(body);
    const rule = await prisma.pricingRule.create({ data: { propertyId, ...dados } });

    await registrar(prisma, {
      entity: "property",
      entityId: propertyId,
      action: "create",
      field: "regra de preco",
      after: descreverRegra(dados),
      summary: `Regra de preço criada em ${imovel.name}: ${descreverRegra(dados)}`,
      user,
    });

    return NextResponse.json({ rule }, { status: 201, headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    const mensagem = erro instanceof Error ? erro.message : "";
    if (mensagem && !/prisma|database/i.test(mensagem)) {
      return NextResponse.json({ error: mensagem }, { status: 400, headers });
    }
    console.error("Erro ao criar regra de preço:", erro);
    return NextResponse.json({ error: "Não foi possível criar a regra." }, { status: 503, headers });
  }
}

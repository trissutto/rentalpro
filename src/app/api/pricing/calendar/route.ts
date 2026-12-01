/**
 * Calendário de preços: o preço de cada diária e de onde ele vem.
 *
 * O GET monta o mês; o PUT põe ou tira o preço de um dia. A regra de um dia só
 * existe e aparece na lista de regras — veja o porquê em `lib/pricing-day.ts`.
 *
 * Preço é dinheiro: só administração e equipe. Proprietário não define preço do
 * imóvel por aqui.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { definirPrecoDoDia, montarCalendario, validarDia } from "@/lib/pricing-day";
import { registrar, dinheiro } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

const LIMITE_DIAS = 180;

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const query = new URL(req.url).searchParams;
  const propertyId = query.get("propertyId") ?? "";
  const de = validarDia(query.get("de"));
  const ate = validarDia(query.get("ate"));
  if (!propertyId || !de || !ate) {
    return NextResponse.json({ error: "Informe o imóvel e o período (AAAA-MM-DD)." }, { status: 400, headers });
  }
  const dias = Math.round((Date.parse(ate + "T12:00:00Z") - Date.parse(de + "T12:00:00Z")) / 86_400_000) + 1;
  if (dias < 1 || dias > LIMITE_DIAS) {
    return NextResponse.json({ error: `O período tem de ter de 1 a ${LIMITE_DIAS} dias.` }, { status: 400, headers });
  }

  const imovel = await prisma.property.findUnique({
    where: { id: propertyId },
    select: { id: true, name: true, basePrice: true, cleaningFee: true, pricingRules: true },
  });
  if (!imovel) return NextResponse.json({ error: "Imóvel não encontrado." }, { status: 404, headers });

  const inicio = new Date(de + "T00:00:00.000Z");
  const fim = new Date(ate + "T23:59:59.999Z");

  const [reservas, bloqueios] = await Promise.all([
    prisma.reservation.findMany({
      where: { propertyId, checkIn: { lte: fim }, checkOut: { gte: inicio } },
      select: { id: true, code: true, guestName: true, checkIn: true, checkOut: true, status: true },
    }),
    prisma.dateBlock.findMany({
      where: { propertyId, startDate: { lte: fim }, endDate: { gte: inicio } },
      select: { startDate: true, endDate: true },
    }),
  ]);

  const calendario = montarCalendario(de, ate, imovel.basePrice, imovel.pricingRules, { reservas, bloqueios });
  const precos = calendario.map(dia => dia.preco);

  return NextResponse.json({
    imovel: { id: imovel.id, name: imovel.name, basePrice: imovel.basePrice, cleaningFee: imovel.cleaningFee },
    dias: calendario,
    resumo: {
      menor: precos.length ? Math.min(...precos) : 0,
      maior: precos.length ? Math.max(...precos) : 0,
      manuais: calendario.filter(dia => dia.manual).length,
      ocupados: calendario.filter(dia => dia.situacao !== "livre").length,
    },
  }, { headers });
}

export async function PUT(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const body = await req.json();
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    if (!propertyId) return NextResponse.json({ error: "Informe o imóvel." }, { status: 400, headers });

    // Aceita um dia ou uma lista: marcar um feriado inteiro é um pedido só.
    const brutos: unknown[] = Array.isArray(body.dias) ? body.dias : [body.dia];
    const dias = brutos.map(valor => validarDia(valor)).filter((valor): valor is string => !!valor);
    if (!dias.length || dias.length !== brutos.length) {
      return NextResponse.json({ error: "Informe as datas no formato AAAA-MM-DD." }, { status: 400, headers });
    }
    if (dias.length > 62) return NextResponse.json({ error: "No máximo 62 dias por vez." }, { status: 400, headers });

    // `null` apaga o preço do dia e devolve a data às regras automáticas.
    let preco: number | null = null;
    if (body.preco !== null && body.preco !== undefined && body.preco !== "") {
      preco = Number(String(body.preco).replace(",", "."));
      if (!Number.isFinite(preco) || preco <= 0) {
        return NextResponse.json({ error: "Informe um preço maior que zero." }, { status: 400, headers });
      }
      if (preco > 1_000_000) {
        return NextResponse.json({ error: "Preço fora de qualquer faixa plausível." }, { status: 400, headers });
      }
    }

    const imovel = await prisma.property.findUnique({ where: { id: propertyId }, select: { id: true, name: true } });
    if (!imovel) return NextResponse.json({ error: "Imóvel não encontrado." }, { status: 404, headers });

    const resultados = await prisma.$transaction(
      async tx => {
        const saida = [];
        for (const dia of [...new Set(dias)].sort()) {
          saida.push({ dia, ...(await definirPrecoDoDia(tx, propertyId, dia, preco)) });
        }
        return saida;
      },
      { maxWait: 5000, timeout: 20000 },
    );

    const mudaram = resultados.filter(linha => linha.acao !== "nada");
    for (const linha of mudaram) {
      await registrar(prisma, {
        entity: "property",
        entityId: propertyId,
        action: linha.acao === "removido" ? "delete" : linha.acao === "criado" ? "create" : "update",
        field: "preco:" + linha.dia,
        before: linha.antes,
        after: linha.depois,
        summary: linha.acao === "removido"
          ? `Preço do dia ${linha.dia} em ${imovel.name} removido (volta às regras): era ${dinheiro(linha.antes)}`
          : `Preço do dia ${linha.dia} em ${imovel.name}: ${linha.antes === null ? "regra automática" : dinheiro(linha.antes)} → ${dinheiro(linha.depois)}`,
        user,
      });
    }

    return NextResponse.json({ ok: true, alterados: mudaram.length, resultados }, { headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao definir preço do dia:", erro);
    return NextResponse.json({ error: "Não foi possível definir o preço." }, { status: 503, headers });
  }
}

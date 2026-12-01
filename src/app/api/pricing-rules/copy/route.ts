/**
 * Copiar regras de preço de um imóvel para outro.
 *
 * Cada imóvel tinha as suas, redigitadas uma a uma: fim de semana, temporada,
 * feriado, pacote de Natal. Três casas parecidas significam três vezes o mesmo
 * trabalho, e a terceira sempre sai diferente.
 *
 * Duas decisões que valem explicação:
 *
 * · Regras MULTIPLIER copiam sem pensar: "fim de semana +50%" vale igual em
 *   qualquer casa, porque multiplica o preço base de cada uma.
 *
 * · Regras FIXED carregam o valor em reais da casa de origem. Copiar "R$ 1.200
 *   no réveillon" para uma casa cujo base é metade põe um preço que ninguém
 *   decidiu. Por isso elas vêm desligadas por padrão, e quem quiser copiar tem
 *   de pedir — a resposta diz quantas foram e por quanto, para o valor ser
 *   revisto antes de valer.
 *
 * Preço do dia (regra de um dia só) não é copiado nunca: é uma decisão sobre
 * uma data daquela casa, não uma política de preço.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { ehRegraDeDia } from "@/lib/pricing-day";
import { registrar } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const body = await req.json();
    const origemId = typeof body.origemId === "string" ? body.origemId : "";
    const lista: unknown = body.destinoIds ?? (body.destinoId ? [body.destinoId] : null);
    if (!origemId || !Array.isArray(lista) || !lista.length || lista.length > 50
      || lista.some(id => typeof id !== "string" || !id)) {
      return NextResponse.json({ error: "Informe a origem e de 1 a 50 destinos." }, { status: 400, headers });
    }
    const destinoIds = [...new Set(lista as string[])].filter(id => id !== origemId);
    if (!destinoIds.length) {
      return NextResponse.json({ error: "O destino é o mesmo imóvel da origem." }, { status: 400, headers });
    }

    const comValorFixo = body.incluirValorFixo === true;
    // Por padrão as regras existentes do destino ficam; `substituir` apaga as
    // automáticas antes de copiar, para o destino ficar igual à origem.
    const substituir = body.substituir === true;

    const origem = await prisma.property.findUnique({
      where: { id: origemId },
      select: { id: true, name: true, basePrice: true, pricingRules: true },
    });
    if (!origem) return NextResponse.json({ error: "Imóvel de origem não encontrado." }, { status: 404, headers });

    const destinos = await prisma.property.findMany({
      where: { id: { in: destinoIds } },
      select: { id: true, name: true, basePrice: true },
    });
    if (destinos.length !== destinoIds.length) {
      return NextResponse.json({ error: "Algum imóvel de destino não existe." }, { status: 404, headers });
    }

    const copiaveis = origem.pricingRules.filter(regra => !ehRegraDeDia(regra));
    const fixas = copiaveis.filter(regra => regra.priceType !== "MULTIPLIER");
    const aCopiar = comValorFixo ? copiaveis : copiaveis.filter(regra => regra.priceType === "MULTIPLIER");

    if (!aCopiar.length) {
      return NextResponse.json({
        error: fixas.length
          ? "A origem só tem regras de valor fixo. Marque a opção para copiá-las e revise os valores depois."
          : "A origem não tem regras de preço para copiar.",
      }, { status: 409, headers });
    }

    const resultado = await prisma.$transaction(async tx => {
      const feitos: { id: string; nome: string; copiadas: number; apagadas: number }[] = [];
      for (const destino of destinos) {
        let apagadas = 0;
        if (substituir) {
          // Nunca apaga preço de dia do destino: aquilo é decisão sobre datas
          // daquela casa, e some sem ninguém pedir.
          const existentes = await tx.pricingRule.findMany({ where: { propertyId: destino.id } });
          const alvo = existentes.filter(regra => !ehRegraDeDia(regra));
          if (alvo.length) {
            await tx.pricingRule.deleteMany({ where: { id: { in: alvo.map(regra => regra.id) } } });
            apagadas = alvo.length;
          }
        }
        await tx.pricingRule.createMany({
          data: aCopiar.map(regra => ({
            propertyId: destino.id,
            name: regra.name,
            type: regra.type,
            daysOfWeek: regra.daysOfWeek,
            startDate: regra.startDate,
            endDate: regra.endDate,
            priceType: regra.priceType,
            value: regra.value,
            priority: regra.priority,
            minNights: regra.minNights,
            active: regra.active,
          })),
        });
        await registrar(tx, {
          entity: "property",
          entityId: destino.id,
          action: "create",
          field: "regras de preco",
          after: `${aCopiar.length} regra(s) de ${origem.name}`,
          summary: `${aCopiar.length} regra(s) de preço copiada(s) de ${origem.name} para ${destino.name}`
            + (apagadas ? ` (${apagadas} regra(s) anterior(es) removida(s))` : ""),
          user,
        });
        feitos.push({ id: destino.id, nome: destino.name, copiadas: aCopiar.length, apagadas });
      }
      return feitos;
    }, { maxWait: 5000, timeout: 30000 });

    // O aviso só aparece quando há motivo: valor em reais atravessando para uma
    // casa de base diferente é onde o preço errado nasce.
    const avisoFixas = comValorFixo && fixas.length
      ? `${fixas.length} regra(s) de valor fixo foram copiadas com o valor em reais de ${origem.name} `
        + `(base ${origem.basePrice}). Revise esses valores em cada destino.`
      : !comValorFixo && fixas.length
        ? `${fixas.length} regra(s) de valor fixo NÃO foram copiadas: elas carregam o valor em reais da origem.`
        : null;

    return NextResponse.json({
      origem: { id: origem.id, name: origem.name },
      destinos: resultado,
      copiadas: aCopiar.length,
      ...(avisoFixas ? { aviso: avisoFixas } : {}),
    }, { headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao copiar regras de preço:", erro);
    return NextResponse.json({ error: "Não foi possível copiar as regras." }, { status: 503, headers });
  }
}

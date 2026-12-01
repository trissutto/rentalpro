/**
 * Preços dos imóveis numa grade.
 *
 * Para saber se um imóvel está fora da curva, era preciso abrir um por um — e
 * comparar de cabeça preços que vêm de regras diferentes em cada casa.
 *
 * A grade mostra a diária de cada imóvel em cada dia do período, com a média do
 * dia ao lado, para a discrepância aparecer sem ninguém procurar.
 *
 * O preço sai de `calculateDynamicTotal`, a mesma função da cotação de reserva:
 * uma segunda conta aqui seria o jeito de ter uma grade que diz um valor e uma
 * reserva que cobra outro.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { montarCalendario, validarDia } from "@/lib/pricing-day";
import { roundMoney } from "@/lib/pricing";

const headers = { "Cache-Control": "private, no-store" };

const LIMITE_DIAS = 62;

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const query = new URL(req.url).searchParams;
  const de = validarDia(query.get("de"));
  const ate = validarDia(query.get("ate"));
  if (!de || !ate) return NextResponse.json({ error: "Informe o período (AAAA-MM-DD)." }, { status: 400, headers });

  const dias = Math.round((Date.parse(ate + "T12:00:00Z") - Date.parse(de + "T12:00:00Z")) / 86_400_000) + 1;
  if (dias < 1 || dias > LIMITE_DIAS) {
    return NextResponse.json({ error: `O período tem de ter de 1 a ${LIMITE_DIAS} dias.` }, { status: 400, headers });
  }

  const inicio = new Date(de + "T00:00:00.000Z");
  const fim = new Date(ate + "T23:59:59.999Z");

  const imoveis = await prisma.property.findMany({
    where: query.get("incluirArquivados") === "1" ? {} : { active: true },
    select: {
      id: true, name: true, city: true, active: true, basePrice: true, cleaningFee: true,
      capacity: true, bedrooms: true, idealGuests: true, maxGuests: true, extraGuestFee: true,
      pricingRules: true,
    },
    orderBy: { name: "asc" },
  });

  const [reservas, bloqueios] = await Promise.all([
    prisma.reservation.findMany({
      where: { checkIn: { lte: fim }, checkOut: { gte: inicio } },
      select: { id: true, code: true, guestName: true, checkIn: true, checkOut: true, status: true, propertyId: true },
    }),
    prisma.dateBlock.findMany({
      where: { startDate: { lte: fim }, endDate: { gte: inicio } },
      select: { propertyId: true, startDate: true, endDate: true },
    }),
  ]);

  const linhas = imoveis.map(imovel => {
    const calendario = montarCalendario(de, ate, imovel.basePrice, imovel.pricingRules, {
      reservas: reservas.filter(reserva => reserva.propertyId === imovel.id),
      bloqueios: bloqueios.filter(bloqueio => bloqueio.propertyId === imovel.id),
    });
    const precos = calendario.map(dia => dia.preco);
    const soma = precos.reduce((total, preco) => total + preco, 0);
    return {
      imovel: {
        id: imovel.id, name: imovel.name, city: imovel.city, active: imovel.active,
        basePrice: roundMoney(imovel.basePrice), cleaningFee: roundMoney(imovel.cleaningFee),
        capacity: imovel.capacity, bedrooms: imovel.bedrooms,
        idealGuests: imovel.idealGuests, maxGuests: imovel.maxGuests,
        extraGuestFee: roundMoney(imovel.extraGuestFee),
      },
      dias: calendario.map(dia => ({
        dia: dia.dia, preco: dia.preco, manual: dia.manual, situacao: dia.situacao,
        regra: dia.regra?.nome ?? null,
      })),
      menor: precos.length ? Math.min(...precos) : 0,
      maior: precos.length ? Math.max(...precos) : 0,
      media: precos.length ? roundMoney(soma / precos.length) : 0,
      // Soma do período, para comparar o que uma estadia inteira custaria.
      periodo: roundMoney(soma),
      // Por pessoa na capacidade ideal: um imóvel caro para 12 pessoas pode ser
      // mais barato por cabeça que um barato para 4.
      porPessoa: imovel.idealGuests > 0 && precos.length
        ? roundMoney(soma / precos.length / imovel.idealGuests)
        : null,
      ocupados: calendario.filter(dia => dia.situacao !== "livre").length,
    };
  });

  // Média do dia entre os imóveis: é a referência que mostra quem está fora.
  const porDia = (validarDia(de) ? linhas[0]?.dias ?? [] : []).map((_, indice) => {
    const doDia = linhas.map(linha => linha.dias[indice]?.preco ?? 0).filter(preco => preco > 0);
    const soma = doDia.reduce((total, preco) => total + preco, 0);
    return {
      dia: linhas[0].dias[indice].dia,
      media: doDia.length ? roundMoney(soma / doDia.length) : 0,
      menor: doDia.length ? Math.min(...doDia) : 0,
      maior: doDia.length ? Math.max(...doDia) : 0,
    };
  });

  return NextResponse.json({ periodo: { de, ate, dias }, linhas, porDia }, { headers });
}

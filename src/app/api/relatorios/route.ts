/**
 * Relatórios: ocupação e desempenho por colaborador.
 *
 * A ocupação era calculada e aparecia num gráfico, mas não havia versão para
 * imprimir ou mandar — e com a comissão no lugar passou a dar para medir cada
 * colaborador, o que não existia em tela nenhuma.
 *
 * As contas moram em `lib/relatorios.ts`. Taxa de ocupação é o tipo de número
 * que cada um calcula um pouco diferente, e aí duas telas discordam sobre o
 * mesmo mês.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { calcularDesempenho, calcularOcupacao } from "@/lib/relatorios";

const headers = { "Cache-Control": "private, no-store" };

const validarDia = (valor: string | null) => (valor && /^\d{4}-\d{2}-\d{2}$/.test(valor) ? valor : null);

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401, headers });

  const query = new URL(req.url).searchParams;
  const tipo = query.get("tipo") ?? "ocupacao";
  if (!["ocupacao", "colaboradores"].includes(tipo)) {
    return NextResponse.json({ error: "Relatório desconhecido." }, { status: 400, headers });
  }
  // Desempenho de colaborador não é assunto de proprietário.
  if (tipo === "colaboradores" && user.role === "OWNER") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const hoje = new Date();
  const primeiroDoMes = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 1)).toISOString().slice(0, 10);
  const ultimoDoMes = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);

  const de = validarDia(query.get("de")) ?? primeiroDoMes;
  const ate = validarDia(query.get("ate")) ?? ultimoDoMes;
  if (ate < de) return NextResponse.json({ error: "A data final é antes da inicial." }, { status: 400, headers });
  const dias = Math.round((Date.parse(ate + "T12:00:00Z") - Date.parse(de + "T12:00:00Z")) / 86_400_000) + 1;
  if (dias > 1096) return NextResponse.json({ error: "O período não pode passar de 3 anos." }, { status: 400, headers });

  const inicio = new Date(de + "T00:00:00.000Z");
  const fim = new Date(ate + "T23:59:59.999Z");

  if (tipo === "ocupacao") {
    const doProprietario = user.role === "OWNER" ? { ownerId: user.id } : {};

    const imoveis = await prisma.property.findMany({
      where: { ...doProprietario, ...(query.get("incluirArquivados") === "1" ? {} : { active: true }) },
      select: { id: true, name: true, city: true, active: true },
      orderBy: { name: "asc" },
    });
    const ids = imoveis.map(imovel => imovel.id);

    const [reservas, bloqueios] = ids.length
      ? await Promise.all([
          prisma.reservation.findMany({
            where: { propertyId: { in: ids }, checkIn: { lte: fim }, checkOut: { gte: inicio } },
            select: {
              id: true, propertyId: true, checkIn: true, checkOut: true, status: true,
              totalAmount: true, cleaningFee: true, nights: true,
            },
          }),
          prisma.dateBlock.findMany({
            where: { propertyId: { in: ids }, startDate: { lte: fim }, endDate: { gte: inicio } },
            select: { propertyId: true, startDate: true, endDate: true },
          }),
        ])
      : [[], []];

    const { linhas, total } = calcularOcupacao(de, ate, imoveis, reservas, bloqueios);
    return NextResponse.json({
      tipo, periodo: { de, ate, dias }, linhas, total,
      gerado: new Date().toISOString(),
      // A tela imprime isto no rodapé: um relatório na mão de alguém precisa
      // dizer de quando é e quem tirou.
      por: user.name ?? "—",
    }, { headers });
  }

  const colaboradores = await prisma.user.findMany({
    where: { role: { not: "OWNER" }, ...(user.role === "TEAM" ? { id: user.id } : {}) },
    select: { id: true, name: true },
    orderBy: { name: "asc" },
  });

  const reservas = await prisma.reservation.findMany({
    where: {
      checkIn: { gte: inicio, lte: fim },
      // Equipe vê o desempenho dela, não o dos colegas.
      ...(user.role === "TEAM" ? { collaboratorId: user.id } : {}),
    },
    select: {
      collaboratorId: true, totalAmount: true, cleaningFee: true, nights: true,
      status: true, paymentStatus: true, collaboratorCommission: true, reviewRating: true, checkIn: true,
    },
  });

  const linhas = calcularDesempenho(reservas, colaboradores);
  const semColaborador = reservas.filter(reserva => !reserva.collaboratorId
    && !["CANCELLED", "CANCELED"].includes(reserva.status));

  return NextResponse.json({
    tipo,
    periodo: { de, ate, dias },
    linhas,
    semColaborador: {
      quantidade: semColaborador.length,
      receita: Math.round(semColaborador.reduce((soma, reserva) => soma + reserva.totalAmount, 0) * 100) / 100,
    },
    // Dito na resposta porque é a pergunta que a tela vai receber: conversão de
    // verdade exige guardar contato que não virou reserva, e o sistema não
    // guarda nenhum. Aproveitamento é o que dá para medir honestamente.
    nota: "Conversão não é mensurável: o sistema não registra contato que não virou reserva. "
      + "Aproveitamento é quanto do que a pessoa lançou não foi cancelado.",
    gerado: new Date().toISOString(),
    por: user.name ?? "—",
  }, { headers });
}

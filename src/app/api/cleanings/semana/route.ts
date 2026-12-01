/**
 * Agenda semanal da equipe de limpeza.
 *
 * Dava para ver limpeza por situação, não quem faz o quê na semana — e é essa
 * a pergunta de domingo à noite: a semana está coberta, e quem está com quanto.
 *
 * O que aparece primeiro é o que dá problema: faxina sem diarista designada.
 * A escolha é automática por região; se nenhuma bate com a cidade do imóvel, a
 * reserva segue sem ninguém e ninguém era avisado.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { operatingToday } from "@/lib/installments";

const headers = { "Cache-Control": "private, no-store" };

const CONCLUIDA = "DONE";
const ABERTAS = ["PENDING", "IN_PROGRESS", "LATE"];

/** Segunda-feira da semana de uma data, em UTC. */
function segundaDe(dia: string): string {
  const quando = new Date(dia + "T12:00:00.000Z");
  if (Number.isNaN(quando.getTime())) return dia;
  // getUTCDay: 0 = domingo. A semana começa na segunda.
  const recuo = (quando.getUTCDay() + 6) % 7;
  quando.setUTCDate(quando.getUTCDate() - recuo);
  return quando.toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const pedido = new URL(req.url).searchParams.get("de");
  const base = pedido && /^\d{4}-\d{2}-\d{2}$/.test(pedido) ? pedido : operatingToday();
  const segunda = segundaDe(base);
  const domingo = new Date(segunda + "T12:00:00.000Z");
  domingo.setUTCDate(domingo.getUTCDate() + 6);
  const fimDaSemana = domingo.toISOString().slice(0, 10);

  const inicio = new Date(segunda + "T00:00:00.000Z");
  const fim = new Date(fimDaSemana + "T23:59:59.999Z");

  const [limpezas, diaristas] = await Promise.all([
    prisma.cleaning.findMany({
      where: {
        OR: [
          { scheduledDate: { gte: inicio, lte: fim } },
          // Atraso de semana passada continua sendo trabalho desta semana.
          { status: { in: ABERTAS }, scheduledDate: { lt: inicio } },
        ],
      },
      select: {
        id: true, status: true, scheduledDate: true, deadline: true, notes: true,
        startedAt: true, completedAt: true,
        property: { select: { id: true, name: true, city: true, cleaningCost: true } },
        cleaner: { select: { id: true, name: true, phone: true, region: true } },
        reservation: { select: { id: true, code: true, guestName: true, guestCount: true } },
      },
      orderBy: [{ scheduledDate: "asc" }],
      take: 500,
    }),
    prisma.cleaner.findMany({
      where: { active: true },
      select: { id: true, name: true, phone: true, region: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const dias: string[] = [];
  for (let i = 0; i < 7; i += 1) {
    const quando = new Date(segunda + "T12:00:00.000Z");
    quando.setUTCDate(quando.getUTCDate() + i);
    dias.push(quando.toISOString().slice(0, 10));
  }

  const linhas = limpezas.map(limpeza => {
    const dia = limpeza.scheduledDate.toISOString().slice(0, 10);
    return {
      id: limpeza.id,
      dia,
      // Atrasada de outra semana entra no primeiro dia, senão não aparece.
      diaNaGrade: dias.includes(dia) ? dia : segunda,
      atrasadaDeAntes: !dias.includes(dia),
      status: limpeza.status,
      prazo: limpeza.deadline?.toISOString() ?? null,
      iniciada: limpeza.startedAt?.toISOString() ?? null,
      concluida: limpeza.completedAt?.toISOString() ?? null,
      observacoes: limpeza.notes,
      imovel: limpeza.property,
      diarista: limpeza.cleaner,
      reserva: limpeza.reservation,
    };
  });

  const semDiarista = linhas.filter(linha => !linha.diarista && linha.status !== CONCLUIDA);

  // Carga de cada diarista na semana, para saber quem está sobrecarregado.
  const porDiarista = diaristas.map(diarista => {
    const dela = linhas.filter(linha => linha.diarista?.id === diarista.id);
    return {
      diarista,
      total: dela.length,
      concluidas: dela.filter(linha => linha.status === CONCLUIDA).length,
      abertas: dela.filter(linha => linha.status !== CONCLUIDA).length,
      porDia: Object.fromEntries(dias.map(dia => [dia, dela.filter(linha => linha.diaNaGrade === dia).length])),
    };
  }).sort((a, b) => b.abertas - a.abertas || a.diarista.name.localeCompare(b.diarista.name));

  return NextResponse.json({
    semana: { segunda, domingo: fimDaSemana, dias },
    hoje: operatingToday(),
    linhas,
    diaristas: porDiarista,
    resumo: {
      total: linhas.length,
      concluidas: linhas.filter(linha => linha.status === CONCLUIDA).length,
      abertas: linhas.filter(linha => linha.status !== CONCLUIDA).length,
      semDiarista: semDiarista.length,
      atrasadas: linhas.filter(linha => linha.status === "LATE" || linha.atrasadaDeAntes).length,
      // Cidades onde há faxina sem diarista: é o que falta cadastrar.
      cidadesSemCobertura: [...new Set(semDiarista.map(linha => linha.imovel.city))],
    },
  }, { headers });
}

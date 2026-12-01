/**
 * Alterar e remover bloqueio de datas.
 *
 * Aceitava qualquer sessão autenticada: um proprietário podia apagar o
 * bloqueio de qualquer imóvel e abrir a data para reserva. É operação interna.
 *
 * Bloqueio vindo de iCal (Airbnb, Booking) não se edita à mão: a importação
 * roda a cada 30 minutos e reescreve o que foi mexido, então editar aqui dá a
 * impressão de ter funcionado e volta sozinho depois.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { registrar, data as comoData } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };
const TIPOS = ["MANUAL", "MAINTENANCE", "OWNER_USE"];

/**
 * Dia de bloqueio, à meia-noite UTC.
 *
 * É assim que o sistema guarda data de calendário em todo lugar, e é assim que
 * a grade do calendário compara (`startDate.slice(0, 10)`). Usar meia-noite
 * local jogaria o dia para o anterior ou o seguinte, dependendo do fuso.
 */
function lerDia(valor: unknown): Date | null {
  if (valor instanceof Date) return valor;
  if (typeof valor !== "string") return null;
  const dia = valor.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return null;
  const quando = new Date(dia + "T00:00:00.000Z");
  return Number.isNaN(quando.getTime()) ? null : quando;
}

/** Instante logo depois do último dia bloqueado, para comparar com reserva. */
const depoisDe = (dia: Date) => new Date(dia.getTime() + 86_400_000);

async function carregar(id: string) {
  return prisma.dateBlock.findUnique({
    where: { id },
    select: {
      id: true, propertyId: true, startDate: true, endDate: true, reason: true, type: true, source: true,
      property: { select: { name: true } },
    },
  });
}

// DELETE /api/date-blocks/[id]
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const bloqueio = await carregar(params.id);
    if (!bloqueio) return NextResponse.json({ error: "Bloqueio não encontrado." }, { status: 404, headers });
    if (bloqueio.type === "ICAL") {
      return NextResponse.json({
        error: "Este bloqueio vem do calendário do anúncio e volta na próxima sincronização. Libere a data no Airbnb/Booking.",
      }, { status: 409, headers });
    }

    await prisma.dateBlock.delete({ where: { id: params.id } });
    await registrar(prisma, {
      entity: "property",
      entityId: bloqueio.propertyId,
      action: "delete",
      field: "bloqueio",
      before: `${comoData(bloqueio.startDate)} a ${comoData(bloqueio.endDate)}`,
      summary: `Bloqueio removido em ${bloqueio.property.name}: ${comoData(bloqueio.startDate)} a ${comoData(bloqueio.endDate)} (${bloqueio.reason})`,
      user,
    });

    return NextResponse.json({ ok: true }, { headers });
  } catch (erro) {
    console.error("Erro ao remover bloqueio:", erro);
    return NextResponse.json({ error: "Não foi possível remover o bloqueio." }, { status: 503, headers });
  }
}

// PATCH /api/date-blocks/[id]
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const body = await req.json();
    const bloqueio = await carregar(params.id);
    if (!bloqueio) return NextResponse.json({ error: "Bloqueio não encontrado." }, { status: 404, headers });
    if (bloqueio.type === "ICAL") {
      return NextResponse.json({
        error: "Este bloqueio vem do calendário do anúncio e a sincronização reescreve qualquer alteração.",
      }, { status: 409, headers });
    }

    const dados: Record<string, unknown> = {};
    if (body.reason !== undefined) {
      if (typeof body.reason !== "string" || !body.reason.trim()) {
        return NextResponse.json({ error: "Motivo inválido." }, { status: 400, headers });
      }
      dados.reason = body.reason.trim().slice(0, 200);
    }
    if (body.type !== undefined) {
      if (!TIPOS.includes(body.type)) return NextResponse.json({ error: "Tipo inválido." }, { status: 400, headers });
      dados.type = body.type;
    }
    if (body.startDate !== undefined) {
      const inicio = lerDia(body.startDate);
      if (!inicio) return NextResponse.json({ error: "Data inicial inválida." }, { status: 400, headers });
      dados.startDate = inicio;
    }
    if (body.endDate !== undefined) {
      const fim = lerDia(body.endDate);
      if (!fim) return NextResponse.json({ error: "Data final inválida." }, { status: 400, headers });
      dados.endDate = fim;
    }
    if (!Object.keys(dados).length) return NextResponse.json({ error: "Nada para atualizar." }, { status: 400, headers });

    const inicio = (dados.startDate as Date) ?? bloqueio.startDate;
    const fim = (dados.endDate as Date) ?? bloqueio.endDate;
    if (fim < inicio) return NextResponse.json({ error: "A data final é antes da inicial." }, { status: 400, headers });

    // Esticar o bloqueio por cima de reserva viva esconderia a reserva.
    const ocupada = await prisma.reservation.findFirst({
      where: {
        propertyId: bloqueio.propertyId,
        status: { notIn: ["CANCELLED", "CANCELED"] },
        checkIn: { lt: depoisDe(fim) },
        checkOut: { gt: inicio },
      },
      select: { code: true, guestName: true },
    });
    if (ocupada) {
      return NextResponse.json({
        error: `Há reserva nesse período: ${ocupada.code} — ${ocupada.guestName}.`,
      }, { status: 409, headers });
    }

    const block = await prisma.dateBlock.update({ where: { id: params.id }, data: dados });
    await registrar(prisma, {
      entity: "property",
      entityId: bloqueio.propertyId,
      action: "update",
      field: "bloqueio",
      before: `${comoData(bloqueio.startDate)} a ${comoData(bloqueio.endDate)} (${bloqueio.reason})`,
      after: `${comoData(block.startDate)} a ${comoData(block.endDate)} (${block.reason})`,
      summary: `Bloqueio alterado em ${bloqueio.property.name}: ${comoData(bloqueio.startDate)}–${comoData(bloqueio.endDate)} → ${comoData(block.startDate)}–${comoData(block.endDate)}`,
      user,
    });

    return NextResponse.json({ ok: true, block }, { headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao alterar bloqueio:", erro);
    return NextResponse.json({ error: "Não foi possível alterar o bloqueio." }, { status: 503, headers });
  }
}

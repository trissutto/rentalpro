/**
 * Bloqueio de datas.
 *
 * Três coisas estavam erradas aqui e valem registro:
 *
 * 1. A rota aceitava qualquer sessão autenticada. Um proprietário podia
 *    bloquear datas de imóvel alheio e, pior, DESBLOQUEAR as do próprio para
 *    abrir espaço — bloqueio mexe em disponibilidade, e disponibilidade é
 *    dinheiro. Agora é operação interna; o proprietário lê os bloqueios dos
 *    imóveis dele e nada mais.
 *
 * 2. Devolvia a mensagem de erro do banco para o cliente, inclusive o nome de
 *    um script de migração que não existe mais.
 *
 * 3. Usava SQL cru porque a tabela podia não existir. A tabela está no schema e
 *    na estrutura de arranque (`lib/db-migrations.ts`), então dá para usar o
 *    Prisma e ganhar os tipos de volta.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { registrar, data as comoData } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

const TIPOS = ["MANUAL", "MAINTENANCE", "OWNER_USE", "ICAL"];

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

// GET /api/date-blocks?propertyId=X&from=ISO&to=ISO
export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401, headers });

  const query = new URL(req.url).searchParams;
  const propertyId = query.get("propertyId");
  const de = lerDia(query.get("from"));
  const ate = lerDia(query.get("to"));

  try {
    const blocks = await prisma.dateBlock.findMany({
      where: {
        ...(propertyId ? { propertyId } : {}),
        ...(de ? { endDate: { gte: de } } : {}),
        ...(ate ? { startDate: { lte: ate } } : {}),
        ...(user.role === "OWNER" ? { property: { ownerId: user.id } } : {}),
      },
      orderBy: { startDate: "asc" },
      take: 2000,
    });
    return NextResponse.json({ blocks }, { headers });
  } catch (erro) {
    // Falha de leitura não pode devolver calendário vazio: um calendário sem
    // bloqueios é um calendário livre, e alguém reservaria em cima.
    console.error("Erro ao ler bloqueios:", erro);
    return NextResponse.json({ error: "Não foi possível ler os bloqueios agora." }, { status: 503, headers });
  }
}

// POST /api/date-blocks
export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const body = await req.json();
    const propertyId = typeof body.propertyId === "string" ? body.propertyId : "";
    const inicio = lerDia(body.startDate);
    const fim = lerDia(body.endDate);

    if (!propertyId || !inicio || !fim) {
      return NextResponse.json({ error: "Informe o imóvel e as datas." }, { status: 400, headers });
    }
    if (fim < inicio) return NextResponse.json({ error: "A data final é antes da inicial." }, { status: 400, headers });

    const tipo = typeof body.type === "string" && TIPOS.includes(body.type) ? body.type : "MANUAL";
    const motivo = typeof body.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 200)
      : "Bloqueio";
    const origem = typeof body.source === "string" ? body.source.slice(0, 60) : null;

    const imovel = await prisma.property.findUnique({ where: { id: propertyId }, select: { id: true, name: true } });
    if (!imovel) return NextResponse.json({ error: "Imóvel não encontrado." }, { status: 404, headers });

    // Bloquear em cima de reserva viva esconde a reserva do calendário e deixa
    // a casa achando que a data está livre para outra coisa.
    const ocupada = await prisma.reservation.findFirst({
      where: {
        propertyId,
        status: { notIn: ["CANCELLED", "CANCELED"] },
        // `fim` e o ultimo DIA bloqueado; o periodo vai ate o fim dele.
        checkIn: { lt: depoisDe(fim) },
        checkOut: { gt: inicio },
      },
      select: { code: true, guestName: true },
    });
    if (ocupada) {
      return NextResponse.json({
        error: `Há reserva nesse período: ${ocupada.code} — ${ocupada.guestName}. Cancele a reserva antes de bloquear.`,
      }, { status: 409, headers });
    }

    const block = await prisma.dateBlock.create({
      data: { propertyId, startDate: inicio, endDate: fim, reason: motivo, type: tipo, source: origem },
    });

    await registrar(prisma, {
      entity: "property",
      entityId: propertyId,
      action: "create",
      field: "bloqueio",
      after: `${comoData(inicio)} a ${comoData(fim)}`,
      summary: `Datas bloqueadas em ${imovel.name}: ${comoData(inicio)} a ${comoData(fim)} (${motivo})`,
      user,
    });

    return NextResponse.json({ block }, { status: 201, headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao bloquear datas:", erro);
    return NextResponse.json({ error: "Não foi possível bloquear as datas." }, { status: 503, headers });
  }
}

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { lerModeloChecklist } from "@/lib/cleaning-cost";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  const property = await prisma.property.findUnique({
    where: { id: params.id },
    include: {
      owner: { select: { id: true, name: true, email: true, phone: true } },
      reservations: {
        where: { status: { notIn: ["CANCELLED"] } },
        orderBy: { checkIn: "desc" },
        take: 10,
      },
    },
  });

  if (!property) return NextResponse.json({ error: "Imóvel não encontrado" }, { status: 404 });
  if (user.role === "OWNER" && property.ownerId !== user.id) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  // Inject extra fields via raw SQL (in case Prisma client is stale)
  try {
    const extra = await prisma.$queryRawUnsafe<{ idealGuests: number; maxGuests: number; extraGuestFee: number }[]>(
      `SELECT idealGuests, maxGuests, extraGuestFee FROM properties WHERE id = ?`,
      params.id
    );
    if (extra[0]) {
      (property as Record<string, unknown>).idealGuests   = extra[0].idealGuests;
      (property as Record<string, unknown>).maxGuests     = extra[0].maxGuests;
      (property as Record<string, unknown>).extraGuestFee = extra[0].extraGuestFee;
    }
  } catch {
    // Columns don't exist yet — will be created on next PUT
  }

  return NextResponse.json({ property });
}

function parseMoney(value: string | number | undefined): number {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value === "number") return value;
  return parseFloat(String(value).replace(/\./g, "").replace(",", ".")) || 0;
}

/** Ensure the three capacity columns exist in SQLite */
async function ensureCapacityColumns() {
  const stmts = [
    `ALTER TABLE properties ADD COLUMN idealGuests   INTEGER NOT NULL DEFAULT 2`,
    `ALTER TABLE properties ADD COLUMN maxGuests     INTEGER NOT NULL DEFAULT 6`,
    `ALTER TABLE properties ADD COLUMN extraGuestFee REAL    NOT NULL DEFAULT 0`,
  ];
  for (const sql of stmts) {
    try { await prisma.$executeRawUnsafe(sql); } catch { /* already exists */ }
  }
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || user.role === "OWNER") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }

  try {
    const body = await req.json() as Record<string, unknown>;

    // Amenidades
    let amenities = body.amenities;
    if (Array.isArray(amenities)) {
      amenities = JSON.stringify(amenities);
    } else if (typeof amenities === "string" && !amenities.startsWith("[")) {
      amenities = JSON.stringify(amenities.split(",").map((s) => s.trim()).filter(Boolean));
    }
    const rooms = JSON.stringify(Array.isArray(body.rooms) ? body.rooms : []);

    // ── 1. Save all standard Prisma fields ──────────────────────────────────
    const property = await prisma.property.update({
      where: { id: params.id },
      data: {
        ...(body.name        !== undefined && { name: String(body.name) }),
        ...(body.description !== undefined && { description: body.description ? String(body.description) : null }),
        ...(body.address     !== undefined && { address: String(body.address) }),
        ...(body.city        !== undefined && { city: String(body.city) }),
        ...(body.state       !== undefined && { state: String(body.state) }),
        ...(body.zipCode     !== undefined && { zipCode: body.zipCode ? String(body.zipCode) : null }),
        ...(body.ownerId     !== undefined && { ownerId: String(body.ownerId) }),
        ...(body.active      !== undefined && { active: Boolean(body.active) }),
        ...(body.bedrooms    !== undefined && { bedrooms: Number(body.bedrooms) }),
        ...(body.bathrooms   !== undefined && { bathrooms: Number(body.bathrooms) }),
        ...(body.capacity    !== undefined && { capacity: Number(body.capacity) }),
        ...(body.basePrice   !== undefined && { basePrice: parseMoney(body.basePrice as string) }),
        ...(body.cleaningFee    !== undefined && { cleaningFee: parseMoney(body.cleaningFee as string) }),
        ...(body.cleaningCost   !== undefined && { cleaningCost: parseMoney(body.cleaningCost as string) }),
        ...(body.cleaningChecklist !== undefined && { cleaningChecklist: JSON.stringify(lerModeloChecklist(body.cleaningChecklist)) }),
        ...(body.commissionRate !== undefined && { commissionRate: Number(body.commissionRate) }),
        ...(body.checkInTime    !== undefined && { checkInTime: String(body.checkInTime) }),
        ...(body.checkOutTime   !== undefined && { checkOutTime: String(body.checkOutTime) }),
        ...(body.accessInstructions !== undefined && { accessInstructions: body.accessInstructions ? String(body.accessInstructions) : null }),
        ...(body.wifiName     !== undefined && { wifiName: body.wifiName ? String(body.wifiName) : null }),
        ...(body.wifiPassword !== undefined && { wifiPassword: body.wifiPassword ? String(body.wifiPassword) : null }),
        ...(body.rules        !== undefined && { rules: body.rules ? String(body.rules) : null }),
        amenities: String(amenities ?? "[]"),
        rooms,
      },
    });

    // ── 2. Save capacity fields via raw SQL (100% reliable) ─────────────────
    if (body.idealGuests !== undefined || body.maxGuests !== undefined || body.extraGuestFee !== undefined) {
      const ig  = Number(body.idealGuests   ?? 2);
      const mg  = Number(body.maxGuests     ?? 6);
      const egf = Number(body.extraGuestFee ?? 0);

      try {
        await prisma.$executeRawUnsafe(
          `UPDATE properties SET idealGuests = ?, maxGuests = ?, extraGuestFee = ? WHERE id = ?`,
          ig, mg, egf, params.id
        );
        // Inject into return object so client gets fresh values immediately
        (property as Record<string, unknown>).idealGuests   = ig;
        (property as Record<string, unknown>).maxGuests     = mg;
        (property as Record<string, unknown>).extraGuestFee = egf;
      } catch {
        // Columns missing — create them and retry
        await ensureCapacityColumns();
        await prisma.$executeRawUnsafe(
          `UPDATE properties SET idealGuests = ?, maxGuests = ?, extraGuestFee = ? WHERE id = ?`,
          ig, mg, egf, params.id
        );
        (property as Record<string, unknown>).idealGuests   = ig;
        (property as Record<string, unknown>).maxGuests     = mg;
        (property as Record<string, unknown>).extraGuestFee = egf;
      }
    }

    return NextResponse.json({ property });
  } catch (err) {
    console.error("Erro ao atualizar imóvel:", err);
    return NextResponse.json({ error: "Erro ao atualizar imóvel" }, { status: 500 });
  }
}

/**
 * DELETE sem parametro arquiva o imovel (desativa) — e o caminho seguro e
 * reversivel, usado pelo botao "Desativar".
 *
 * DELETE ?purge=1 remove de vez, para o imovel que saiu da carteira. So e
 * permitido quando nao ha historico a preservar: reserva, limpeza ou
 * lancamento financeiro ligado ao imovel. Com historico, o imovel continua
 * arquivado — apagar levaria junto a memoria do dinheiro que passou por ele.
 */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  }
  const property = await prisma.property.findUnique({ where: { id: params.id }, select: { id: true, name: true, active: true } });
  if (!property) return NextResponse.json({ error: "Imóvel não encontrado" }, { status: 404 });

  if (new URL(req.url).searchParams.get("purge") !== "1") {
    await prisma.property.update({ where: { id: property.id }, data: { active: false } });
    return NextResponse.json({ success: true, archived: true });
  }

  // Imóvel ativo ainda recebe reserva. Arquivar primeiro fecha a janela entre
  // conferir o histórico e apagar — e é o mesmo caminho de dois passos do painel.
  if (property.active) {
    return NextResponse.json({
      error: "Desative o imóvel antes de excluir definitivamente.",
    }, { status: 409 });
  }

  // Conferência e exclusão na MESMA transação: a escrita de abertura toma o
  // lock de escritor do SQLite, então uma reserva criada em paralelo espera e
  // depois falha contra o imóvel já removido, em vez de ficar órfã.
  const history = await prisma.$transaction(async tx => {
    await tx.$executeRawUnsafe("UPDATE properties SET active = 0 WHERE id = ?", property.id);
    const [reservations, cleanings, transactions] = await Promise.all([
      tx.reservation.count({ where: { propertyId: property.id } }),
      tx.cleaning.count({ where: { propertyId: property.id } }),
      tx.financialTransaction.count({ where: { propertyId: property.id } }),
    ]);
    if (reservations || cleanings || transactions) return { reservations, cleanings, transactions };
    // Sem histórico: remove o imóvel e os cadastros que só existem por causa
    // dele. As fotos enviadas permanecem em disco de propósito, para não apagar
    // arquivo que possa estar sendo usado em outro lugar.
    await tx.propertyItem.deleteMany({ where: { propertyId: property.id } });
    await tx.room.deleteMany({ where: { propertyId: property.id } });
    await tx.dateBlock.deleteMany({ where: { propertyId: property.id } });
    await tx.pricingRule.deleteMany({ where: { propertyId: property.id } });
    await tx.property.delete({ where: { id: property.id } });
    return null;
  }, { maxWait: 5000, timeout: 15000 });

  if (history) {
    const resumo = [
      history.reservations ? history.reservations + " reserva(s)" : null,
      history.cleanings ? history.cleanings + " limpeza(s)" : null,
      history.transactions ? history.transactions + " lançamento(s) financeiro(s)" : null,
    ].filter(Boolean).join(", ");
    return NextResponse.json({
      error: "Este imóvel tem histórico (" + resumo + ") e não pode ser excluído. Ele continua arquivado, fora da lista ativa.",
      archived: true, history,
    }, { status: 409 });
  }
  return NextResponse.json({ success: true, purged: true });
}

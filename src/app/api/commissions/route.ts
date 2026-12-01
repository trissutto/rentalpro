/**
 * Painel de comissões: quem alugou, quanto rendeu, se já recebeu.
 *
 * A resposta junta três coisas que hoje ficavam separadas:
 *  · a reserva (colaborador responsável, taxa congelada e valor da comissão);
 *  · o pagamento do hóspede (soma das receitas baixadas — fonte do "devida");
 *  · o razão da comissão (EXPENSE/AGENT_COMMISSION) — fonte do "já recebeu".
 *
 * ADMIN vê todos. TEAM vê apenas as próprias comissões. OWNER não vê comissão.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { roundMoney, parseReservationDate, PricingError } from "@/lib/pricing";
import { AGENT_COMMISSION, commissionBase, commissionStatus, type CommissionStatus } from "@/lib/commission";
import { GUEST_INCOME_CATEGORIES } from "@/lib/reservation-finance";
import { nextInstallmentDue } from "@/lib/installments";

const STATUSES: CommissionStatus[] = ["NONE", "FORECAST", "PAYABLE", "PAID", "VOID"];
const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  try {
    const query = new URL(req.url).searchParams;
    const unassigned = query.get("unassigned") === "1";
    const statusFilter = query.get("status");
    if (statusFilter && !STATUSES.includes(statusFilter as CommissionStatus)) throw new PricingError("Situação de comissão inválida.", 400);
    // Um colaborador enxerga só o que é dele, por qualquer caminho: nem outro
    // id na URL nem a fila de reservas sem colaborador tiram esse recorte.
    const requested = query.get("collaboratorId");
    const scoped = user.role === "TEAM" ? user.id : requested && requested !== "all" ? requested : null;
    if (user.role === "TEAM" && unassigned) {
      return NextResponse.json({ error: "A fila de reservas sem colaborador é do administrador." }, { status: 403, headers });
    }

    const where = {
      ...(scoped ? { collaboratorId: scoped } : unassigned ? { collaboratorId: null } : { collaboratorId: { not: null } }),
      ...(query.get("propertyId") ? { propertyId: query.get("propertyId")! } : {}),
      ...(query.get("from") || query.get("to") ? { checkIn: {
        ...(query.get("from") ? { gte: parseReservationDate(query.get("from")) } : {}),
        ...(query.get("to") ? { lte: parseReservationDate(query.get("to")) } : {}),
      } } : {}),
    };

    const reservations = await prisma.reservation.findMany({
      where,
      select: {
        id: true, code: true, guestName: true, checkIn: true, checkOut: true, nights: true,
        totalAmount: true, cleaningFee: true, status: true, paymentStatus: true, paidAt: true, installmentData: true,
        collaboratorId: true, collaboratorRate: true, collaboratorCommission: true,
        collaborator: { select: { id: true, name: true } },
        property: { select: { id: true, name: true } },
      },
      orderBy: { checkIn: "desc" },
      take: 500,
    });

    const ids = reservations.map(reservation => reservation.id);
    const entries = ids.length ? await prisma.financialTransaction.findMany({
      where: { reservationId: { in: ids }, OR: [
        { category: AGENT_COMMISSION },
        { type: "INCOME", isPaid: true, category: { in: [...GUEST_INCOME_CATEGORIES] } },
      ] },
      select: { id: true, reservationId: true, category: true, amount: true, isPaid: true, paidAt: true, receiptUrl: true, receiptAt: true, description: true },
    }) : [];

    const items = reservations.map(reservation => {
      const own = entries.filter(entry => entry.reservationId === reservation.id);
      const ledger = own.find(entry => entry.category === AGENT_COMMISSION && entry.isPaid)
        ?? own.find(entry => entry.category === AGENT_COMMISSION) ?? null;
      const guestPaid = roundMoney(own.filter(entry => entry.category !== AGENT_COMMISSION).reduce((sum, entry) => sum + entry.amount, 0));
      return {
        reservationId: reservation.id, code: reservation.code, guestName: reservation.guestName,
        property: reservation.property, checkIn: reservation.checkIn, checkOut: reservation.checkOut, nights: reservation.nights,
        reservationStatus: reservation.status, paymentStatus: reservation.paymentStatus,
        totalAmount: reservation.totalAmount, cleaningFee: reservation.cleaningFee,
        commissionBase: commissionBase(reservation.totalAmount, reservation.cleaningFee),
        guestPaid, guestBalance: roundMoney(Math.max(0, reservation.totalAmount - guestPaid)),
        nextInstallment: nextInstallmentDue(reservation.installmentData),
        collaborator: reservation.collaborator, rate: reservation.collaboratorRate, amount: reservation.collaboratorCommission,
        status: commissionStatus(reservation, ledger),
        transactionId: ledger?.id ?? null,
        commissionPaidAt: ledger?.isPaid ? ledger.paidAt : null,
        receiptUrl: ledger?.receiptUrl ?? null, receiptAt: ledger?.receiptAt ?? null,
      };
    }).filter(item => !statusFilter || item.status === statusFilter);

    const bucket = () => ({ count: 0, amount: 0 });
    const summary = { forecast: bucket(), payable: bucket(), paid: bucket(), void: bucket(), missingReceipt: bucket() };
    const byCollaborator = new Map<string, { id: string; name: string; reservations: number; volume: number; forecast: number; payable: number; paid: number }>();
    for (const item of items) {
      const target = item.status === "PAID" ? summary.paid : item.status === "PAYABLE" ? summary.payable
        : item.status === "FORECAST" ? summary.forecast : item.status === "VOID" ? summary.void : null;
      if (target) { target.count++; target.amount = roundMoney(target.amount + item.amount); }
      if (item.status === "PAID" && !item.receiptUrl) { summary.missingReceipt.count++; summary.missingReceipt.amount = roundMoney(summary.missingReceipt.amount + item.amount); }
      if (!item.collaborator) continue;
      const row = byCollaborator.get(item.collaborator.id)
        ?? { id: item.collaborator.id, name: item.collaborator.name, reservations: 0, volume: 0, forecast: 0, payable: 0, paid: 0 };
      row.reservations++;
      row.volume = roundMoney(row.volume + item.totalAmount);
      if (item.status === "PAID") row.paid = roundMoney(row.paid + item.amount);
      else if (item.status === "PAYABLE") row.payable = roundMoney(row.payable + item.amount);
      else if (item.status === "FORECAST") row.forecast = roundMoney(row.forecast + item.amount);
      byCollaborator.set(item.collaborator.id, row);
    }

    return NextResponse.json({
      items, summary,
      collaborators: [...byCollaborator.values()].sort((a, b) => b.payable - a.payable || b.paid - a.paid),
      scope: { role: user.role, collaboratorId: scoped, unassigned },
    }, { headers });
  } catch (error) {
    const status = error instanceof PricingError ? error.status : 500;
    return NextResponse.json({ error: error instanceof PricingError ? error.message : "Erro ao carregar comissões" }, { status, headers });
  }
}

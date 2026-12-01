import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { startOfDay, endOfDay, startOfMonth, endOfMonth } from "date-fns";
import { backupAutomatico } from "@/lib/backup";

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401 });

  // Backup do dia, disparado pelo uso: o sistema é aberto todo dia por quem
  // administra as reservas, e isso serve de relógio melhor do que uma tarefa
  // agendada num computador que fica desligado.
  //
  // Só a visita do ADMINISTRADOR dispara. Copiar o banco é operação de dono do
  // sistema, e deixar que a visita de um proprietário a dispare seria dar a um
  // perfil de fora o poder de fazer o servidor trabalhar — ainda que a janela
  // e a trava limitem o estrago. Quem administra abre o painel todo dia, que é
  // justamente a premissa de usar o uso como relógio.
  //
  // Sem `await` de propósito: a cópia leva segundos e o painel não espera por
  // ela. `backupAutomatico` nunca lança, mas o catch fica aqui de qualquer
  // forma — promessa solta que rejeita derruba o processo no Node.
  if (user.role === "ADMIN") void backupAutomatico(prisma).catch(() => {});

  const today = new Date();
  const todayStart = startOfDay(today);
  const todayEnd = endOfDay(today);
  const monthStart = startOfMonth(today);
  const monthEnd = endOfMonth(today);

  const propertyFilter = user.role === "OWNER" ? { property: { ownerId: user.id } } : {};

  const [
    totalProperties,
    todayCheckins,
    todayCheckouts,
    pendingCleanings,
    lateCleanings,
    activeReservations,
    monthlyIncome,
    monthlyExpenses,
    occupancyData,
    recentReservations,
    upcomingCleanings,
  ] = await Promise.all([
    prisma.property.count({ where: { active: true, ...(user.role === "OWNER" ? { ownerId: user.id } : {}) } }),

    prisma.reservation.count({
      where: { ...propertyFilter, checkIn: { gte: todayStart, lte: todayEnd }, status: { notIn: ["CANCELLED"] } },
    }),

    prisma.reservation.count({
      where: { ...propertyFilter, checkOut: { gte: todayStart, lte: todayEnd }, status: { notIn: ["CANCELLED"] } },
    }),

    prisma.cleaning.count({ where: { status: "PENDING", ...propertyFilter } }),

    prisma.cleaning.count({ where: { status: "LATE", ...propertyFilter } }),

    prisma.reservation.count({
      where: { ...propertyFilter, status: { in: ["CONFIRMED", "CHECKED_IN"] } },
    }),

    prisma.financialTransaction.aggregate({
      where: { type: "INCOME", createdAt: { gte: monthStart, lte: monthEnd } },
      _sum: { amount: true },
    }),

    prisma.financialTransaction.aggregate({
      where: { type: "EXPENSE", createdAt: { gte: monthStart, lte: monthEnd } },
      _sum: { amount: true },
    }),

    // Occupancy: properties with active reservations today
    prisma.reservation.count({
      where: {
        ...propertyFilter,
        status: { in: ["CONFIRMED", "CHECKED_IN"] },
        checkIn: { lte: today },
        checkOut: { gte: today },
      },
    }),

    prisma.reservation.findMany({
      where: { ...propertyFilter, status: { notIn: ["CANCELLED"] } },
      include: { property: { select: { id: true, name: true } } },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),

    prisma.cleaning.findMany({
      where: { status: { in: ["PENDING", "IN_PROGRESS", "LATE"] }, ...propertyFilter },
      include: {
        property: { select: { id: true, name: true } },
        cleaner: { select: { id: true, name: true } },
      },
      orderBy: { scheduledDate: "asc" },
      take: 5,
    }),
  ]);

  const totalProps = totalProperties || 1;
  const occupancyRate = Math.round((occupancyData / totalProps) * 100);
  const income = Number(monthlyIncome._sum.amount || 0);
  const expenses = Number(monthlyExpenses._sum.amount || 0);

  return NextResponse.json({
    stats: {
      totalProperties,
      todayCheckins,
      todayCheckouts,
      pendingCleanings,
      lateCleanings,
      activeReservations,
      occupancyRate,
      monthlyIncome: income,
      monthlyExpenses: expenses,
      monthlyProfit: income - expenses,
    },
    recentReservations,
    upcomingCleanings,
  });
}

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser, hashPassword } from "@/lib/auth";
import { CommissionError, parseCommissionRate } from "@/lib/commission";

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });

  try {
    const body = await req.json();
    const { name, phone, role, specialty, password } = body;

    const data: Record<string, unknown> = {
      name,
      phone,
      role,
      specialty: role === "TEAM" ? specialty || "Outros" : null,
    };

    // Alterar a taxa aqui nao mexe em reserva ja lancada: a reserva guarda a
    // taxa combinada no momento da locacao (collaboratorRate).
    if (body.commissionRate !== undefined) data.commissionRate = body.commissionRate === "" ? 0 : parseCommissionRate(body.commissionRate);

    if (password && password.length >= 6) {
      data.password = await hashPassword(password);
    }

    const updated = await prisma.user.update({
      where: { id: params.id },
      data,
      select: { id: true, name: true, email: true, role: true, phone: true, specialty: true, commissionRate: true },
    });

    return NextResponse.json({ user: updated });
  } catch (err) {
    if (err instanceof CommissionError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error(err);
    return NextResponse.json({ error: "Erro ao atualizar usuário" }, { status: 500 });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });

  // Não pode desativar a si mesmo
  if (user.id === params.id) {
    return NextResponse.json({ error: "Não é possível desativar sua própria conta" }, { status: 400 });
  }

  await prisma.user.update({ where: { id: params.id }, data: { active: false } });
  return NextResponse.json({ success: true });
}

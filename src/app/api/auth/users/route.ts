import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser, hashPassword } from "@/lib/auth";
import { CommissionError, parseCommissionRate } from "@/lib/commission";

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });

  const { searchParams } = new URL(req.url);
  const role = searchParams.get("role");

  const users = await prisma.user.findMany({
    where: { active: true, ...(role ? { role } : {}) },
    select: { id: true, name: true, email: true, role: true, phone: true, specialty: true, commissionRate: true, createdAt: true },
    orderBy: { name: "asc" },
  });

  return NextResponse.json({ users });
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });

  try {
    const body = await req.json();
    const { name, email, password, role, phone, specialty } = body;
    if (!name || !email || !password || !role) {
      return NextResponse.json({ error: "Campos obrigatórios faltando" }, { status: 400 });
    }
    // Taxa de comissao do colaborador sobre (total da reserva - limpeza).
    const commissionRate = body.commissionRate === undefined || body.commissionRate === "" ? 0 : parseCommissionRate(body.commissionRate);

    const emailNorm = String(email).trim().toLowerCase();
    const hashed = await hashPassword(password);
    const dados = {
      name,
      password: hashed,
      role,
      phone,
      specialty: role === "TEAM" ? specialty || "Outros" : null,
      commissionRate,
    };
    const selecao = { id: true, name: true, email: true, role: true, specialty: true, commissionRate: true };

    // Excluir usuario so desativa (active: false) e a lista mostra apenas os
    // ativos. Sem isto, recadastrar alguem excluido batia no email unico e
    // dava erro sem o usuario aparecer em lugar nenhum.
    const existente = await prisma.user.findUnique({ where: { email: emailNorm }, select: { id: true, active: true } });
    if (existente?.active) {
      return NextResponse.json({ error: "Este e-mail já pertence a um usuário ativo." }, { status: 409 });
    }
    if (existente) {
      const reativado = await prisma.user.update({
        where: { id: existente.id },
        data: { ...dados, active: true },
        select: selecao,
      });
      return NextResponse.json({ user: reativado, reativado: true }, { status: 201 });
    }

    const newUser = await prisma.user.create({
      data: { ...dados, email: emailNorm },
      select: selecao,
    });

    return NextResponse.json({ user: newUser }, { status: 201 });
  } catch (error) {
    if (error instanceof CommissionError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[POST /api/auth/users]", error);
    return NextResponse.json({ error: "Erro ao criar usuário. Tente novamente." }, { status: 500 });
  }
}

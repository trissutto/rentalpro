import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser, hashPassword } from "@/lib/auth";
import { CommissionError, parseCommissionRate } from "@/lib/commission";
import { diferencas, porcentagem, registrarVarios, type CampoAuditado } from "@/lib/audit";

/**
 * Perfil de acesso e taxa de comissao nao deixavam rastro nenhum. Foi
 * justamente uma troca de perfil que derrubou o acesso do administrador em
 * 01/12/2026, e nao havia onde olhar para saber quem trocou.
 */
const AUDITADOS_USUARIO: CampoAuditado[] = [
  { campo: "name", rotulo: "Nome" },
  { campo: "email", rotulo: "E-mail" },
  { campo: "phone", rotulo: "Telefone" },
  { campo: "role", rotulo: "Perfil de acesso" },
  { campo: "specialty", rotulo: "Especialidade" },
  { campo: "commissionRate", rotulo: "Taxa de comissao", formatar: porcentagem },
  { campo: "active", rotulo: "Ativo" },
];

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });

  try {
    const body = await req.json();
    const { name, phone, role, specialty, password } = body;

    // Administrador nao rebaixa o proprio perfil. Quem faz isso perde a tela de
    // Usuarios e fica sem como voltar atras — foi o que aconteceu em 01/12/2026.
    // Mesma protecao que o DELETE ja faz contra desativar a propria conta.
    if (user.id === params.id && role && role !== user.role) {
      return NextResponse.json({
        error: "Voce nao pode trocar o proprio perfil de acesso. Peca a outro administrador.",
      }, { status: 400 });
    }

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

    const antes = await prisma.user.findUnique({
      where: { id: params.id },
      select: { id: true, name: true, email: true, role: true, phone: true, specialty: true, commissionRate: true, active: true },
    });
    if (!antes) return NextResponse.json({ error: "Usuário não encontrado" }, { status: 404 });

    const updated = await prisma.user.update({
      where: { id: params.id },
      data,
      select: { id: true, name: true, email: true, role: true, phone: true, specialty: true, commissionRate: true, active: true },
    });

    await registrarVarios(prisma, diferencas(antes, updated, AUDITADOS_USUARIO, {
      entity: "user", entityId: updated.id, user,
    }));
    // Senha trocada fica registrada; o valor, nunca.
    if (data.password) {
      await registrarVarios(prisma, [{
        entity: "user", entityId: updated.id, action: "update", field: "password",
        summary: `Senha de ${updated.name} redefinida`, user,
      }]);
    }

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

  const antes = await prisma.user.findUnique({ where: { id: params.id }, select: { name: true, active: true } });
  if (!antes) return NextResponse.json({ error: "Usuário não encontrado" }, { status: 404 });

  await prisma.user.update({ where: { id: params.id }, data: { active: false } });
  await registrarVarios(prisma, [{
    entity: "user", entityId: params.id, action: "update", field: "active",
    before: antes.active, after: false,
    summary: `Conta de ${antes.name} desativada`, user,
  }]);
  return NextResponse.json({ success: true });
}

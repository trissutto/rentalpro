import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { roundMoney } from "@/lib/pricing";
import { AGENT_COMMISSION } from "@/lib/commission";
import { GUEST_INCOME_CATEGORIES } from "@/lib/reservation-finance";
import { diferencas, dinheiro, registrarVarios, type CampoAuditado } from "@/lib/audit";
import { assertAberto, FechamentoError } from "@/lib/fechamento";

/** Mexer num lancamento ja conferido e exatamente o que se quer poder auditar. */
const AUDITADOS_LANCAMENTO: CampoAuditado[] = [
  { campo: "description", rotulo: "Descricao" },
  { campo: "amount", rotulo: "Valor", formatar: dinheiro },
  { campo: "category", rotulo: "Categoria" },
  { campo: "dueDate", rotulo: "Vencimento" },
  { campo: "isPaid", rotulo: "Pago" },
  { campo: "paidAt", rotulo: "Data do pagamento" },
];

/**
 * Atualização de um lançamento financeiro.
 *
 * A rota gravava `data: body` direto. Isso permitia a qualquer sessão do painel
 * reescrever valor, categoria, beneficiário e a reserva de um lançamento — e,
 * com a comissão morando nesta tabela, baixar comissão por fora das regras.
 * Agora só os campos abaixo são aceitos, e a comissão tem porta própria.
 */
const DERIVED = ["RESERVATION_INCOME", "INSTALLMENT", "PARTIAL_PAYMENT", "PAYMENT_REVIEW", "OWNER_REPASSE", AGENT_COMMISSION];

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });

  try {
    const body = await req.json();
    const current = await prisma.financialTransaction.findUnique({
      where: { id: params.id },
      select: { id: true, category: true, description: true, amount: true, dueDate: true, isPaid: true, paidAt: true, createdAt: true },
    });
    if (!current) return NextResponse.json({ error: "Lançamento não encontrado" }, { status: 404 });
    if (current.category === AGENT_COMMISSION) {
      return NextResponse.json({ error: "A comissão do colaborador é baixada no painel de comissões." }, { status: 409 });
    }

    // Recebimento do hóspede tem caminho próprio (PIX conferido ou gateway),
    // que atualiza a reserva junto. Baixar a receita solta aqui deixaria o
    // pagamento da reserva e o caixa contando coisas diferentes.
    const guestIncome = (GUEST_INCOME_CATEGORIES as readonly string[]).includes(current.category);
    if (guestIncome && (body.isPaid !== undefined || body.paidAt !== undefined)) {
      return NextResponse.json({
        error: "Confirme o recebimento do hóspede pela tela de pagamentos, para a reserva ser atualizada junto.",
      }, { status: 409 });
    }

    const data: Record<string, unknown> = {};
    if (body.isPaid !== undefined) {
      if (typeof body.isPaid !== "boolean") return NextResponse.json({ error: "isPaid inválido" }, { status: 400 });
      data.isPaid = body.isPaid;
      data.paidAt = body.isPaid ? new Date() : null;
    }
    if (body.paidAt !== undefined && body.isPaid !== false) {
      if (body.paidAt === null) data.paidAt = null;
      else {
        const paidAt = new Date(String(body.paidAt));
        if (!Number.isFinite(paidAt.getTime())) return NextResponse.json({ error: "Data de pagamento inválida" }, { status: 400 });
        data.paidAt = paidAt;
      }
    }
    if (body.dueDate !== undefined) {
      if (body.dueDate === null) data.dueDate = null;
      else {
        const dueDate = new Date(String(body.dueDate));
        if (!Number.isFinite(dueDate.getTime())) return NextResponse.json({ error: "Vencimento inválido" }, { status: 400 });
        data.dueDate = dueDate;
      }
    }
    if (body.description !== undefined) {
      if (typeof body.description !== "string" || !body.description.trim() || body.description.length > 500) {
        return NextResponse.json({ error: "Descrição inválida" }, { status: 400 });
      }
      data.description = body.description.trim();
    }
    // Valor de lançamento derivado de reserva vem do cálculo do servidor; só
    // despesa avulsa pode ter o valor corrigido por aqui.
    if (body.amount !== undefined) {
      if (DERIVED.includes(current.category)) {
        return NextResponse.json({ error: "O valor deste lançamento vem da reserva e não é editável aqui." }, { status: 409 });
      }
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) return NextResponse.json({ error: "Valor inválido" }, { status: 400 });
      data.amount = roundMoney(amount);
    }
    if (Object.keys(data).length === 0) return NextResponse.json({ error: "Nada para atualizar" }, { status: 400 });

    /*
     * Mes conferido nao se altera, nos DOIS sentidos.
     *
     * A primeira checagem olha o lancamento como esta: nao se mexe no que ja
     * foi para o relatorio. A segunda olha como ele FICARIA: sem ela, daria
     * para antedatar um pagamento para dentro do mes fechado — pegar uma linha
     * de dezembro e marcar paidAt em marco — que e exatamente o que a trava
     * existe para impedir.
     */
    await assertAberto(prisma, current, "corrigir este lancamento");
    await assertAberto(prisma, {
      paidAt: (data.paidAt as Date | null | undefined) ?? current.paidAt,
      dueDate: (data.dueDate as Date | null | undefined) ?? current.dueDate,
      createdAt: current.createdAt,
    }, "lancar com esta data");

    const transaction = await prisma.financialTransaction.update({ where: { id: params.id }, data });

    await registrarVarios(prisma, diferencas(current, transaction, AUDITADOS_LANCAMENTO, {
      entity: "financial", entityId: transaction.id, user,
    }));

    return NextResponse.json({ transaction }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof FechamentoError) return NextResponse.json({ error: error.message }, { status: error.status });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400 });
    return NextResponse.json({ error: "Erro ao atualizar" }, { status: 500 });
  }
}

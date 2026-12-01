/**
 * Atribuir colaborador a reservas já lançadas, em lote.
 *
 * Nenhuma das reservas existentes tinha responsável: a aba "Sem colaborador"
 * do painel foi feita para esse mutirão, e fazer uma por uma pela tela de
 * reservas é o que faz o mutirão nunca acabar.
 *
 * Três coisas que esta porta protege:
 *
 * · A taxa é lida do cadastro AGORA e congelada na reserva. É o mesmo que
 *   acontece quando a reserva nasce — e é por isso que mudar a taxa do cadastro
 *   depois não mexe no que já foi combinado.
 *
 * · Comissão já PAGA não se mexe. Trocar o colaborador de uma reserva cuja
 *   comissão já saiu do caixa faria o dinheiro aparecer no nome de outra
 *   pessoa. Essas reservas voltam recusadas, com o motivo, em vez de serem
 *   ignoradas em silêncio.
 *
 * · Só administrador. Um colaborador se nomeando responsável por reservas
 *   alheias é exatamente o que não pode acontecer aqui.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import {
  AGENT_COMMISSION,
  CommissionError,
  calculateCollaboratorCommission,
  syncCommissionLedger,
} from "@/lib/commission";
import { registrar, dinheiro } from "@/lib/audit";
import { roundMoney } from "@/lib/pricing";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  try {
    const body = await req.json();

    const lista: unknown = body.reservationIds ?? (body.reservationId ? [body.reservationId] : null);
    if (!Array.isArray(lista) || lista.length === 0 || lista.length > 200
      || lista.some(id => typeof id !== "string" || !id || id.length > 60)) {
      return NextResponse.json({ error: "Informe de 1 a 200 reservas." }, { status: 400, headers });
    }
    const reservationIds = [...new Set(lista as string[])];

    // `null` tira o colaborador da reserva — serve para desfazer um engano.
    const collaboratorId = body.collaboratorId === null || body.collaboratorId === ""
      ? null
      : typeof body.collaboratorId === "string" ? body.collaboratorId : undefined;
    if (collaboratorId === undefined) {
      return NextResponse.json({ error: "Informe o colaborador (ou null para remover)." }, { status: 400, headers });
    }

    let colaborador: { id: string; name: string; commissionRate: number } | null = null;
    if (collaboratorId) {
      colaborador = await prisma.user.findFirst({
        where: { id: collaboratorId, active: true, role: { not: "OWNER" } },
        select: { id: true, name: true, commissionRate: true },
      });
      if (!colaborador) {
        return NextResponse.json({ error: "Colaborador não encontrado entre os usuários ativos." }, { status: 404, headers });
      }
    }

    const resultado = await prisma.$transaction(async tx => {
      const aplicadas: { id: string; code: string; valor: number }[] = [];
      const recusadas: { code: string; motivo: string }[] = [];

      for (const id of reservationIds) {
        const reserva = await tx.reservation.findUnique({
          where: { id },
          select: {
            id: true, code: true, totalAmount: true, cleaningFee: true, status: true, paymentStatus: true,
            collaboratorId: true, collaboratorRate: true, collaboratorCommission: true,
            collaborator: { select: { name: true } },
          },
        });
        if (!reserva) {
          recusadas.push({ code: id, motivo: "Reserva não encontrada." });
          continue;
        }

        const paga = await tx.financialTransaction.findFirst({
          where: { reservationId: reserva.id, category: AGENT_COMMISSION, isPaid: true },
        });
        if (paga) {
          recusadas.push({ code: reserva.code, motivo: "A comissão desta reserva já foi paga." });
          continue;
        }

        const taxa = colaborador ? colaborador.commissionRate : 0;
        const valor = colaborador
          ? calculateCollaboratorCommission(reserva.totalAmount, reserva.cleaningFee, taxa)
          : 0;

        const semMudanca = (reserva.collaboratorId ?? null) === (colaborador?.id ?? null)
          && roundMoney(reserva.collaboratorRate) === roundMoney(taxa)
          && roundMoney(reserva.collaboratorCommission) === valor;
        if (semMudanca) continue;

        await tx.reservation.update({
          where: { id: reserva.id },
          data: { collaboratorId: colaborador?.id ?? null, collaboratorRate: taxa, collaboratorCommission: valor },
        });
        await syncCommissionLedger(tx, reserva.id, user.id);

        await registrar(tx, {
          entity: "reservation",
          entityId: reserva.id,
          action: "update",
          field: "collaboratorId",
          before: reserva.collaborator?.name ?? null,
          after: colaborador?.name ?? null,
          summary: colaborador
            ? `Colaborador da reserva ${reserva.code}: ${reserva.collaborator?.name ?? "sem colaborador"} → ${colaborador.name} (${taxa}% = ${dinheiro(valor)})`
            : `Colaborador removido da reserva ${reserva.code} (era ${reserva.collaborator?.name ?? "ninguém"})`,
          user,
        });

        aplicadas.push({ id: reserva.id, code: reserva.code, valor });
      }

      return { aplicadas, recusadas };
    }, { maxWait: 5000, timeout: 30000 });

    return NextResponse.json({
      colaborador: colaborador ? { id: colaborador.id, name: colaborador.name, commissionRate: colaborador.commissionRate } : null,
      aplicadas: resultado.aplicadas,
      recusadas: resultado.recusadas,
      total: roundMoney(resultado.aplicadas.reduce((soma, linha) => soma + linha.valor, 0)),
      ...(colaborador && colaborador.commissionRate === 0
        ? { aviso: `${colaborador.name} está com 0% no cadastro, então a comissão sai R$ 0,00. Ajuste a taxa em Usuários e repita.` }
        : {}),
    }, { headers });
  } catch (error) {
    if (error instanceof CommissionError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao atribuir colaborador:", error);
    return NextResponse.json({ error: "Não foi possível atribuir o colaborador." }, { status: 503, headers });
  }
}

/**
 * Baixa de comissão: registra que o colaborador recebeu.
 *
 * Aceita várias reservas numa chamada para fechar o acerto do colaborador de
 * uma vez. Tudo numa transação: ou todas as comissões do lote são baixadas, ou
 * nenhuma. Comissão não devida (hóspede ainda não pagou 100%) é recusada aqui,
 * não "ajustada" — a regra mora em `src/lib/commission.ts`.
 *
 * Os ids de lançamento voltam na resposta para o painel anexar o comprovante.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { CommissionError, payCommission } from "@/lib/commission";
import { roundMoney } from "@/lib/pricing";
import { registrar, dinheiro } from "@/lib/audit";
import { FechamentoError } from "@/lib/fechamento";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403 });
  try {
    const body = await req.json();
    const list: unknown = body.reservationIds ?? (body.reservationId ? [body.reservationId] : null);
    if (!Array.isArray(list) || list.length === 0 || list.length > 100 || list.some(id => typeof id !== "string" || !id || id.length > 60)) {
      return NextResponse.json({ error: "Informe de 1 a 100 reservas." }, { status: 400, headers });
    }
    const reservationIds = [...new Set(list as string[])];
    const method = typeof body.method === "string" && body.method.trim() ? body.method.trim().slice(0, 40) : "PIX";
    const notes = typeof body.notes === "string" ? body.notes : null;
    // Adiantar paga antes de o hóspede quitar. Tem de ser pedido de propósito:
    // a regra do negócio continua sendo pagar depois do pagamento integral.
    const adiantar = body.adiantar === true;
    let paidAt: Date | undefined;
    if (body.paidAt !== undefined) {
      const parsed = new Date(String(body.paidAt));
      if (!Number.isFinite(parsed.getTime())) return NextResponse.json({ error: "Data de pagamento inválida." }, { status: 400, headers });
      if (parsed.getTime() > Date.now() + 86400000) return NextResponse.json({ error: "A data de pagamento não pode ser futura." }, { status: 400, headers });
      paidAt = parsed;
    }

    const results = await prisma.$transaction(
      async tx => {
        const output = [];
        for (const reservationId of reservationIds) {
          output.push(await payCommission(tx, { reservationId, userId: user.id, method, notes, paidAt, adiantar }));
        }
        return output;
      },
      { maxWait: 5000, timeout: 20000 },
    );

    const settled = results.filter(result => !result.alreadyPaid);

    // Adiantamento é exceção à regra do negócio: fica registrado com autor.
    for (const resultado of settled) {
      await registrar(prisma, {
        entity: "reservation",
        entityId: resultado.reservationId,
        action: "update",
        field: "comissao",
        after: resultado.amount,
        summary: resultado.adiantado
          ? `Comissão ADIANTADA de ${dinheiro(resultado.amount)} paga via ${method} — o hóspede ainda não quitou a reserva ${resultado.code}`
          : `Comissão de ${dinheiro(resultado.amount)} paga via ${method} — reserva ${resultado.code}`,
        user,
      });
    }

    return NextResponse.json({
      paid: settled, alreadyPaid: results.filter(result => result.alreadyPaid),
      adiantados: settled.filter(result => result.adiantado).length,
      total: roundMoney(settled.reduce((sum, result) => sum + result.amount, 0)),
    }, { headers });
  } catch (error) {
    // Mes fechado recusa com a mesma clareza do resto: o erro tem de chegar na
    // tela dizendo ate quando esta fechado, nao virar 503.
    if (error instanceof FechamentoError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof CommissionError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    return NextResponse.json({ error: "Não foi possível registrar o pagamento da comissão." }, { status: 503, headers });
  }
}

/**
 * Fechamento mensal do financeiro.
 *
 * Nada impedia alterar um lançamento de um mês já conferido. Depois de o
 * contador fechar março e o proprietário receber o extrato, mexer num valor de
 * março faz o relatório de hoje discordar do que já foi entregue.
 *
 * Fechar é um ato de administrador e fica na auditoria — reabrir também.
 * Reabrir sem rastro é o mesmo que não ter travado.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { CHAVE_FECHAMENTO, FechamentoError, estaFechado, fechadoAte, validarFechamento } from "@/lib/fechamento";
import { registrar } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const limite = await fechadoAte(prisma);

  // O que está dentro do período fechado, para a tela dizer o tamanho da coisa.
  const dentro = limite
    ? await prisma.financialTransaction.count({
        where: {
          OR: [
            { paidAt: { lte: new Date(limite + "T23:59:59.999Z") } },
            { paidAt: null, dueDate: { lte: new Date(limite + "T23:59:59.999Z") } },
          ],
        },
      })
    : 0;

  // Sugestão: o último mês inteiro que já passou é o candidato natural.
  const hoje = new Date();
  const ultimoDiaDoMesAnterior = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 0));

  return NextResponse.json({
    fechadoAte: limite,
    lancamentosFechados: dentro,
    sugestao: ultimoDiaDoMesAnterior.toISOString().slice(0, 10),
    podeFechar: user.role === "ADMIN",
  }, { headers });
}

export async function PUT(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Somente administrador fecha ou reabre o financeiro." }, { status: 403, headers });
  }

  try {
    const body = await req.json();
    const novo = validarFechamento(body.ate);
    const anterior = await fechadoAte(prisma);

    if (novo === anterior) {
      return NextResponse.json({ fechadoAte: novo, mensagem: "Nada mudou." }, { headers });
    }

    // Fechar data futura trancaria lançamento que ainda vai acontecer.
    const hoje = new Date().toISOString().slice(0, 10);
    if (novo && novo > hoje) {
      return NextResponse.json({ error: "Não se fecha um período que ainda não terminou." }, { status: 400, headers });
    }

    // Reabrir (ou encurtar o fechamento) é o que mais merece rastro.
    const reabrindo = !novo || (anterior !== null && novo < anterior);

    if (novo) {
      await prisma.setting.upsert({
        where: { key: CHAVE_FECHAMENTO },
        create: { key: CHAVE_FECHAMENTO, value: novo },
        update: { value: novo },
      });
    } else {
      await prisma.setting.deleteMany({ where: { key: CHAVE_FECHAMENTO } });
    }

    await registrar(prisma, {
      entity: "settings",
      entityId: CHAVE_FECHAMENTO,
      action: "update",
      field: "fechamento do financeiro",
      before: anterior,
      after: novo,
      summary: reabrindo
        ? `Financeiro REABERTO: estava fechado até ${anterior ?? "—"}, agora até ${novo ?? "nada fechado"}`
        : `Financeiro fechado até ${novo}`,
      user,
    });

    return NextResponse.json({ fechadoAte: novo, reaberto: reabrindo }, { headers });
  } catch (erro) {
    if (erro instanceof FechamentoError) return NextResponse.json({ error: erro.message }, { status: erro.status, headers });
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao fechar o financeiro:", erro);
    return NextResponse.json({ error: "Não foi possível alterar o fechamento." }, { status: 503, headers });
  }
}

/** Usado pela tela para avisar antes de tentar: esta data está fechada? */
export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }
  try {
    const body = await req.json();
    const limite = await fechadoAte(prisma);
    return NextResponse.json({ fechado: estaFechado(String(body.data ?? ""), limite), fechadoAte: limite }, { headers });
  } catch {
    return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
  }
}

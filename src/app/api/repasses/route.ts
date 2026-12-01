/**
 * Repasses: proprietário e diarista, numa tela só.
 *
 * Antes era um lançamento por vez na tela de Financeiro. Aqui o acerto é por
 * beneficiário, em lote, com comprovante — o mesmo desenho do painel de
 * comissões, porque a obrigação tem a mesma forma.
 *
 * Quem vê o quê:
 * · ADMIN — tudo, e é o único que paga.
 * · TEAM — vê, não paga: faz parte de saber o que a casa deve.
 * · OWNER — só os repasses dos imóveis dele, e nunca os pagamentos de faxina.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import {
  CATEGORIA_POR_TIPO,
  OWNER_REPASSE,
  RepasseError,
  montarRepasses,
  pagarRepasses,
  pagoPorReserva,
  repasseSelect,
  type TipoRepasse,
} from "@/lib/repasse";
import { CLEANING_COST } from "@/lib/cleaning-cost";
import { registrar, dinheiro } from "@/lib/audit";
import { roundMoney } from "@/lib/pricing";
import { FechamentoError } from "@/lib/fechamento";

const headers = { "Cache-Control": "private, no-store" };

const ehTipo = (valor: string | null): valor is TipoRepasse =>
  valor === "proprietario" || valor === "diarista";

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401, headers });

  const query = new URL(req.url).searchParams;
  const tipo = query.get("tipo");
  const situacao = query.get("situacao"); // "aberto" | "pago" | ""
  const beneficiarioId = query.get("beneficiario");
  const de = query.get("de");
  const ate = query.get("ate");

  // Proprietário nunca vê pagamento de faxina, e só os imóveis dele.
  const categorias = user.role === "OWNER"
    ? [OWNER_REPASSE]
    : ehTipo(tipo) ? [CATEGORIA_POR_TIPO[tipo]] : [OWNER_REPASSE, CLEANING_COST];

  const periodo = (() => {
    const inicio = de ? new Date(de + "T00:00:00") : null;
    const fim = ate ? new Date(ate + "T23:59:59") : null;
    if (inicio && Number.isNaN(inicio.getTime())) return null;
    if (fim && Number.isNaN(fim.getTime())) return null;
    if (!inicio && !fim) return {};
    // Vencimento é o que importa num acerto; lançamento sem vencimento entra
    // pela data de criação, para não desaparecer do período.
    return {
      OR: [
        { dueDate: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } },
        { dueDate: null, createdAt: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } },
      ],
    };
  })();
  if (periodo === null) return NextResponse.json({ error: "Período inválido." }, { status: 400, headers });

  const lancamentos = await prisma.financialTransaction.findMany({
    where: {
      type: "EXPENSE",
      category: { in: categorias },
      ...(situacao === "aberto" ? { isPaid: false } : situacao === "pago" ? { isPaid: true } : {}),
      ...(user.role === "OWNER" ? { property: { ownerId: user.id } } : {}),
      ...periodo,
    },
    select: repasseSelect,
    orderBy: [{ isPaid: "asc" }, { dueDate: "asc" }],
    take: 1000,
  });

  const recebidos = await pagoPorReserva(
    prisma,
    lancamentos.map(linha => linha.reservation?.id).filter((id): id is string => !!id),
  );
  let { linhas, grupos } = montarRepasses(lancamentos, recebidos);

  if (beneficiarioId) {
    linhas = linhas.filter(linha => linha.beneficiarioId === beneficiarioId);
    grupos = grupos.filter(grupo => grupo.beneficiarioId === beneficiarioId);
  }

  const abertas = linhas.filter(linha => !linha.pago);
  const resumo = {
    emAberto: roundMoney(abertas.reduce((soma, linha) => soma + linha.valor, 0)),
    liberado: roundMoney(abertas.filter(l => l.liberado).reduce((soma, linha) => soma + linha.valor, 0)),
    aguardandoHospede: roundMoney(abertas.filter(l => !l.liberado).reduce((soma, linha) => soma + linha.valor, 0)),
    pago: roundMoney(linhas.filter(l => l.pago).reduce((soma, linha) => soma + linha.valor, 0)),
    semComprovante: linhas.filter(l => l.pago && !l.comprovante).length,
  };

  return NextResponse.json({
    linhas, grupos, resumo,
    escopo: { role: user.role, podePagar: user.role === "ADMIN" },
  }, { headers });
}

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  try {
    const body = await req.json();
    const lista: unknown = body.transactionIds ?? (body.transactionId ? [body.transactionId] : null);
    if (!Array.isArray(lista) || lista.length === 0 || lista.length > 200
      || lista.some(id => typeof id !== "string" || !id || id.length > 60)) {
      return NextResponse.json({ error: "Informe de 1 a 200 lançamentos." }, { status: 400, headers });
    }
    const transactionIds = [...new Set(lista as string[])];
    const method = typeof body.method === "string" && body.method.trim() ? body.method.trim().slice(0, 40) : "PIX";
    const notes = typeof body.notes === "string" ? body.notes : null;

    let paidAt: Date | undefined;
    if (body.paidAt !== undefined) {
      const quando = new Date(String(body.paidAt));
      if (!Number.isFinite(quando.getTime())) return NextResponse.json({ error: "Data de pagamento inválida." }, { status: 400, headers });
      if (quando.getTime() > Date.now() + 86400000) return NextResponse.json({ error: "A data de pagamento não pode ser futura." }, { status: 400, headers });
      paidAt = quando;
    }

    const pagos = await prisma.$transaction(
      async tx => pagarRepasses(tx, {
        transactionIds, userId: user.id, method, notes, paidAt,
        liberarSemRecebimento: body.liberarSemRecebimento === true,
      }),
      { maxWait: 5000, timeout: 30000 },
    );

    const novos = pagos.filter(linha => !linha.jaEstavaPago);
    for (const linha of novos) {
      await registrar(prisma, {
        entity: "financial",
        entityId: linha.transactionId,
        action: "update",
        field: "isPaid",
        before: false,
        after: true,
        summary: `Repasse de ${dinheiro(linha.valor)} para ${linha.beneficiario} pago via ${method}`
          + (body.liberarSemRecebimento === true ? " (liberado sem o recebimento do hóspede)" : ""),
        user,
      });
    }

    return NextResponse.json({
      pagos: novos,
      jaEstavamPagos: pagos.filter(linha => linha.jaEstavaPago),
      total: roundMoney(novos.reduce((soma, linha) => soma + linha.valor, 0)),
    }, { headers });
  } catch (error) {
    // Mes fechado recusa com a mesma clareza do resto: o erro tem de chegar na
    // tela dizendo ate quando esta fechado, nao virar 503.
    if (error instanceof FechamentoError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof RepasseError) return NextResponse.json({ error: error.message }, { status: error.status, headers });
    if (error instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao pagar repasses:", error);
    return NextResponse.json({ error: "Não foi possível registrar o pagamento." }, { status: 503, headers });
  }
}

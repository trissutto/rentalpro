/**
 * Despesas recorrentes: o modelo e o lançamento do mês.
 *
 * Condomínio, luz e internet eram digitados todo mês, um por um, para cada
 * imóvel. O que se digita todo mês acaba esquecido num mês — e despesa
 * esquecida faz o resultado sair melhor do que foi.
 *
 * O POST lança o mês. É idempotente: pode ser chamado de novo sem duplicar, o
 * que é o que permite disparar à mão depois de uma falha da rotina.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { checkCronSecret } from "@/lib/cron-auth";
import {
  CATEGORIAS,
  CHAVE_RECORRENTES,
  DIA_MAXIMO,
  RecorrenteError,
  ROTULO_CATEGORIA,
  gerarDoMes,
  lerRecorrentes,
  validarLista,
} from "@/lib/despesas-recorrentes";
import { registrar, dinheiro } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

const mesAtual = () => new Date().toISOString().slice(0, 7);

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  const config = await prisma.setting.findUnique({ where: { key: CHAVE_RECORRENTES } });
  const lista = lerRecorrentes(config?.value);

  const imoveis = await prisma.property.findMany({
    select: { id: true, name: true, active: true },
    orderBy: { name: "asc" },
  });

  // Quanto do mês já foi lançado: é a pergunta que a tela recebe.
  const mes = mesAtual();
  const lancados = await prisma.financialTransaction.findMany({
    where: { id: { startsWith: "rec_" }, dueDate: { gte: new Date(mes + "-01T00:00:00.000Z") } },
    select: { id: true, description: true, amount: true, dueDate: true, isPaid: true },
    orderBy: { dueDate: "asc" },
  });

  return NextResponse.json({
    despesas: lista,
    imoveis,
    categorias: (CATEGORIAS as readonly string[]).map(chave => ({ chave, rotulo: ROTULO_CATEGORIA[chave] })),
    diaMaximo: DIA_MAXIMO,
    mes,
    lancadosNoMes: lancados,
    totalMensal: Math.round(lista.filter(l => l.ativa).reduce((soma, l) => soma + l.valor, 0) * 100) / 100,
  }, { headers });
}

export async function PUT(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  try {
    const body = await req.json();
    const lista = validarLista(body.despesas);

    const anterior = lerRecorrentes(
      (await prisma.setting.findUnique({ where: { key: CHAVE_RECORRENTES } }))?.value,
    );

    const valor = JSON.stringify(lista);
    await prisma.setting.upsert({
      where: { key: CHAVE_RECORRENTES },
      create: { key: CHAVE_RECORRENTES, value: valor },
      update: { value: valor },
    });

    const antes = anterior.filter(l => l.ativa).reduce((soma, l) => soma + l.valor, 0);
    const depois = lista.filter(l => l.ativa).reduce((soma, l) => soma + l.valor, 0);
    await registrar(prisma, {
      entity: "settings",
      entityId: CHAVE_RECORRENTES,
      action: "update",
      field: "despesas recorrentes",
      before: `${anterior.length} despesa(s), ${dinheiro(antes)}/mês`,
      after: `${lista.length} despesa(s), ${dinheiro(depois)}/mês`,
      summary: `Despesas recorrentes: ${anterior.length} → ${lista.length} `
        + `(${dinheiro(antes)} → ${dinheiro(depois)} por mês)`,
      user,
    });

    return NextResponse.json({ despesas: lista, totalMensal: Math.round(depois * 100) / 100 }, { headers });
  } catch (erro) {
    if (erro instanceof RecorrenteError) return NextResponse.json({ error: erro.message }, { status: erro.status, headers });
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao gravar despesas recorrentes:", erro);
    return NextResponse.json({ error: "Não foi possível gravar." }, { status: 503, headers });
  }
}

/**
 * POST — lança as despesas de um mês.
 *
 * Aceita o segredo de cron (a rotina mensal) ou sessão de administrador (o
 * botão da tela). Uma porta só porque a operação é a mesma, e é idempotente
 * nos dois casos.
 */
export async function POST(req: NextRequest) {
  const secret = req.headers.get("x-cron-secret") ?? new URL(req.url).searchParams.get("secret");

  let userId: string | null = null;
  let autor: { id: string; name: string } | null = null;

  if (secret) {
    const denied = checkCronSecret(secret);
    if (denied) return denied;
  } else {
    const user = await getAuthUser(req);
    if (!user || user.role !== "ADMIN") return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
    userId = user.id;
    autor = { id: user.id, name: user.name ?? "" };
  }

  try {
    let mes = mesAtual();
    try {
      const body = await req.json();
      if (typeof body?.mes === "string" && body.mes) mes = body.mes;
    } catch {
      // Sem corpo: vale o mês corrente, que é o caso da rotina mensal.
    }

    const resultado = await prisma.$transaction(
      async tx => gerarDoMes(tx, mes, userId),
      { maxWait: 5000, timeout: 30000 },
    );

    if (resultado.lancadas.length) {
      await registrar(prisma, {
        entity: "settings",
        entityId: CHAVE_RECORRENTES,
        action: "create",
        field: "lancamento mensal",
        after: `${resultado.lancadas.length} despesa(s), ${dinheiro(resultado.total)}`,
        summary: `Despesas recorrentes de ${mes} lançadas: ${resultado.lancadas.length} despesa(s), `
          + dinheiro(resultado.total),
        user: autor,
      });
    }

    // Despesa pulada é aviso interno: a rotina não pode "passar" escondendo que
    // uma conta ficou de fora.
    if (resultado.puladas.length) {
      await prisma.notification.upsert({
        where: { id: `recorrentes_${mes}` },
        create: {
          id: `recorrentes_${mes}`,
          type: "DESPESA_RECORRENTE",
          title: "Despesa recorrente não lançada",
          message: resultado.puladas.map(p => `${p.descricao}: ${p.motivo}`).join(" · ").slice(0, 500),
          data: JSON.stringify({ mes, puladas: resultado.puladas }),
        },
        update: { message: resultado.puladas.map(p => `${p.descricao}: ${p.motivo}`).join(" · ").slice(0, 500) },
      }).catch(() => {});
    }

    return NextResponse.json({ ok: true, ...resultado }, { headers });
  } catch (erro) {
    if (erro instanceof RecorrenteError) return NextResponse.json({ error: erro.message }, { status: erro.status, headers });
    console.error("Erro ao lançar despesas recorrentes:", erro);
    return NextResponse.json({ error: "Não foi possível lançar as despesas." }, { status: 503, headers });
  }
}

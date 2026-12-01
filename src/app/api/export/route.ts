/**
 * Exportar qualquer lista para planilha.
 *
 * Não existia nenhuma exportação: contador e proprietário recebiam dado
 * copiado à mão da tela.
 *
 * Uma porta só, com `tipo`, em vez de uma rota por lista: o formato, o escape
 * contra injeção de fórmula e o recorte por papel ficam num lugar. Uma rota de
 * exportação por tela seria o jeito de ter cinco recortes diferentes e
 * descobrir meses depois que um deles vazava o imóvel do vizinho.
 *
 * Quem vê o quê é o MESMO recorte das telas: proprietário só o que é dele,
 * equipe não leva comissão alheia, só administrador leva usuários e auditoria.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { cabecalhosCsv, montarCsv, nomeDoArquivo, type ColunaCsv } from "@/lib/csv";
import { GUEST_INCOME_CATEGORIES } from "@/lib/reservation-finance";
import { AGENT_COMMISSION, commissionStatus, COMMISSION_STATUS_LABEL } from "@/lib/commission";
import { OWNER_REPASSE } from "@/lib/repasse";
import { CLEANING_COST } from "@/lib/cleaning-cost";
import { chaveDoHospede, montarFichas, perfisPorChave, telefoneLegivel, type ReservaDoHospede } from "@/lib/guests";
import { registrar } from "@/lib/audit";

const json = { "Cache-Control": "private, no-store" };

const TIPOS = ["reservas", "financeiro", "comissoes", "repasses", "hospedes", "limpezas", "auditoria"] as const;
type Tipo = (typeof TIPOS)[number];

const SO_ADMIN: Tipo[] = ["auditoria"];
const SEM_PROPRIETARIO: Tipo[] = ["comissoes", "hospedes", "limpezas", "auditoria"];

const dia = (valor: Date | null | undefined) => valor ?? null;

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user) return NextResponse.json({ error: "Não autorizado" }, { status: 401, headers: json });

  const query = new URL(req.url).searchParams;
  const tipo = query.get("tipo") as Tipo | null;
  if (!tipo || !TIPOS.includes(tipo)) {
    return NextResponse.json({ error: `Informe o tipo: ${TIPOS.join(", ")}.` }, { status: 400, headers: json });
  }
  if (SO_ADMIN.includes(tipo) && user.role !== "ADMIN") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers: json });
  }
  if (SEM_PROPRIETARIO.includes(tipo) && user.role === "OWNER") {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers: json });
  }

  const de = query.get("de");
  const ate = query.get("ate");
  const validarDia = (valor: string | null) => (valor && /^\d{4}-\d{2}-\d{2}$/.test(valor) ? valor : null);
  const inicio = validarDia(de) ? new Date(de + "T00:00:00.000Z") : null;
  const fim = validarDia(ate) ? new Date(ate + "T23:59:59.999Z") : null;
  if ((de && !inicio) || (ate && !fim)) {
    return NextResponse.json({ error: "Período inválido (use AAAA-MM-DD)." }, { status: 400, headers: json });
  }
  if (inicio && fim && fim < inicio) {
    return NextResponse.json({ error: "A data final é antes da inicial." }, { status: 400, headers: json });
  }

  const doProprietario = user.role === "OWNER" ? { property: { ownerId: user.id } } : {};
  const LIMITE = 5000;

  let csv = "";
  let base = "";

  if (tipo === "reservas") {
    const linhas = await prisma.reservation.findMany({
      where: {
        ...doProprietario,
        ...(inicio || fim ? { checkIn: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } } : {}),
      },
      include: {
        property: { select: { name: true, city: true } },
        collaborator: { select: { name: true } },
        transactions: { select: { type: true, category: true, amount: true, isPaid: true } },
      },
      orderBy: { checkIn: "asc" },
      take: LIMITE,
    });

    const colunas: ColunaCsv<(typeof linhas)[number]>[] = [
      { cabecalho: "Código", valor: r => r.code },
      { cabecalho: "Imóvel", valor: r => r.property.name },
      { cabecalho: "Cidade", valor: r => r.property.city },
      { cabecalho: "Hóspede", valor: r => r.guestName },
      ...(user.role === "OWNER" ? [] : [
        { cabecalho: "Telefone", valor: (r: (typeof linhas)[number]) => telefoneLegivel(r.guestPhone) },
        { cabecalho: "E-mail", valor: (r: (typeof linhas)[number]) => r.guestEmail },
      ]),
      { cabecalho: "Hóspedes", valor: r => r.guestCount },
      { cabecalho: "Check-in", valor: r => dia(r.checkIn) },
      { cabecalho: "Check-out", valor: r => dia(r.checkOut) },
      { cabecalho: "Diárias", valor: r => r.nights },
      { cabecalho: "Total", valor: r => r.totalAmount, numero: true },
      { cabecalho: "Taxa de limpeza", valor: r => r.cleaningFee, numero: true },
      { cabecalho: "Comissão da casa", valor: r => r.commission, numero: true },
      { cabecalho: "Repasse ao proprietário", valor: r => r.ownerAmount, numero: true },
      {
        cabecalho: "Recebido do hóspede",
        valor: r => r.transactions
          .filter(t => t.type === "INCOME" && t.isPaid && (GUEST_INCOME_CATEGORIES as readonly string[]).includes(t.category))
          .reduce((soma, t) => soma + t.amount, 0),
        numero: true,
      },
      { cabecalho: "Situação", valor: r => r.status },
      { cabecalho: "Pagamento", valor: r => r.paymentStatus },
      { cabecalho: "Origem", valor: r => r.source },
      ...(user.role === "OWNER" ? [] : [
        { cabecalho: "Colaborador", valor: (r: (typeof linhas)[number]) => r.collaborator?.name ?? null },
        {
          cabecalho: "Comissão do colaborador",
          /*
           * A equipe leva a propria comissao, nao a dos colegas.
           *
           * E a MESMA regra que a lista de reservas ja aplica linha por linha
           * (`ownCommission` em api/reservations) e que a exportacao de
           * comissoes ja respeitava. Sem isto aqui, baixar a planilha de
           * reservas era o caminho curto para ver o que a tela esconde — a
           * restricao existiria so na interface.
           */
          valor: (r: (typeof linhas)[number]) =>
            user.role === "ADMIN" || r.collaboratorId === user.id ? r.collaboratorCommission : null,
          numero: true,
        },
      ]),
      { cabecalho: "Nota do hóspede", valor: r => r.reviewRating },
      { cabecalho: "Lançada em", valor: r => dia(r.createdAt) },
    ];
    csv = montarCsv(linhas, colunas);
    base = "reservas";
  }

  if (tipo === "financeiro") {
    const linhas = await prisma.financialTransaction.findMany({
      // Duas condicoes "ou" entram por AND, nao por spread solto: dois `OR`
      // no mesmo objeto nao se somam, o segundo apaga o primeiro. Com spread,
      // o filtro de data apagava o filtro de equipe e a planilha voltava a
      // trazer a comissao do colega — justamente quando havia periodo, que e
      // quando a tela sempre manda.
      where: {
        AND: [
          ...(user.role === "OWNER"
            ? [{ property: { ownerId: user.id }, category: OWNER_REPASSE }]
            : []),
          // A linha de comissao de um colega nao sai no arquivo da equipe. O
          // resto do razao sai, porque saber o que a casa deve e paga faz
          // parte do trabalho.
          ...(user.role === "TEAM"
            ? [{ OR: [{ category: { not: AGENT_COMMISSION } }, { payeeUserId: user.id }] }]
            : []),
          ...(inicio || fim
            ? [{
                OR: [
                  { dueDate: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } },
                  { dueDate: null, createdAt: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } },
                ],
              }]
            : []),
        ],
      },
      include: {
        property: { select: { name: true } },
        reservation: { select: { code: true, guestName: true } },
        payee: { select: { name: true } },
        payeeCleaner: { select: { name: true } },
      },
      orderBy: [{ dueDate: "asc" }, { createdAt: "asc" }],
      take: LIMITE,
    });

    csv = montarCsv(linhas, [
      { cabecalho: "Tipo", valor: t => (t.type === "INCOME" ? "Entrada" : "Saída") },
      { cabecalho: "Categoria", valor: t => t.category },
      { cabecalho: "Descrição", valor: t => t.description },
      { cabecalho: "Imóvel", valor: t => t.property?.name ?? null },
      { cabecalho: "Reserva", valor: t => t.reservation?.code ?? null },
      { cabecalho: "Hóspede", valor: t => t.reservation?.guestName ?? null },
      { cabecalho: "Beneficiário", valor: t => t.payee?.name ?? t.payeeCleaner?.name ?? null },
      { cabecalho: "Valor", valor: t => t.amount, numero: true },
      { cabecalho: "Vencimento", valor: t => dia(t.dueDate) },
      { cabecalho: "Pago", valor: t => t.isPaid },
      { cabecalho: "Pago em", valor: t => dia(t.paidAt) },
      { cabecalho: "Comprovante", valor: t => (t.receiptUrl ? "Sim" : "Não") },
      { cabecalho: "Lançado em", valor: t => dia(t.createdAt) },
    ]);
    base = "financeiro";
  }

  if (tipo === "comissoes") {
    const escopo = user.role === "TEAM" ? { collaboratorId: user.id } : { collaboratorId: { not: null } };
    const linhas = await prisma.reservation.findMany({
      where: {
        ...escopo,
        ...(inicio || fim ? { checkIn: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } } : {}),
      },
      include: {
        property: { select: { name: true } },
        collaborator: { select: { name: true } },
        transactions: { select: { category: true, amount: true, isPaid: true, paidAt: true, receiptUrl: true } },
      },
      orderBy: { checkIn: "asc" },
      take: LIMITE,
    });

    csv = montarCsv(linhas, [
      { cabecalho: "Código", valor: r => r.code },
      { cabecalho: "Imóvel", valor: r => r.property.name },
      { cabecalho: "Hóspede", valor: r => r.guestName },
      { cabecalho: "Check-in", valor: r => dia(r.checkIn) },
      { cabecalho: "Colaborador", valor: r => r.collaborator?.name ?? null },
      { cabecalho: "Total da reserva", valor: r => r.totalAmount, numero: true },
      { cabecalho: "Taxa de limpeza", valor: r => r.cleaningFee, numero: true },
      { cabecalho: "Base de cálculo", valor: r => Math.max(0, r.totalAmount - r.cleaningFee), numero: true },
      { cabecalho: "Taxa (%)", valor: r => r.collaboratorRate },
      { cabecalho: "Comissão", valor: r => r.collaboratorCommission, numero: true },
      {
        cabecalho: "Situação da comissão",
        valor: r => COMMISSION_STATUS_LABEL[commissionStatus(r, r.transactions.find(t => t.category === AGENT_COMMISSION) ?? null)],
      },
      { cabecalho: "Paga em", valor: r => dia(r.transactions.find(t => t.category === AGENT_COMMISSION && t.isPaid)?.paidAt ?? null) },
      {
        cabecalho: "Comprovante",
        valor: r => (r.transactions.find(t => t.category === AGENT_COMMISSION)?.receiptUrl ? "Sim" : "Não"),
      },
    ]);
    base = "comissoes";
  }

  if (tipo === "repasses") {
    const linhas = await prisma.financialTransaction.findMany({
      where: {
        type: "EXPENSE",
        category: { in: user.role === "OWNER" ? [OWNER_REPASSE] : [OWNER_REPASSE, CLEANING_COST] },
        ...doProprietario,
        ...(inicio || fim
          ? {
              OR: [
                { dueDate: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } },
                { dueDate: null, createdAt: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } },
              ],
            }
          : {}),
      },
      include: {
        property: { select: { name: true, owner: { select: { name: true } } } },
        reservation: { select: { code: true, guestName: true } },
        payeeCleaner: { select: { name: true } },
      },
      orderBy: [{ isPaid: "asc" }, { dueDate: "asc" }],
      take: LIMITE,
    });

    csv = montarCsv(linhas, [
      { cabecalho: "Tipo", valor: t => (t.category === CLEANING_COST ? "Diarista" : "Proprietário") },
      { cabecalho: "Beneficiário", valor: t => t.payeeCleaner?.name ?? t.property?.owner?.name ?? null },
      { cabecalho: "Imóvel", valor: t => t.property?.name ?? null },
      { cabecalho: "Reserva", valor: t => t.reservation?.code ?? null },
      { cabecalho: "Hóspede", valor: t => t.reservation?.guestName ?? null },
      { cabecalho: "Descrição", valor: t => t.description },
      { cabecalho: "Valor", valor: t => t.amount, numero: true },
      { cabecalho: "Vencimento", valor: t => dia(t.dueDate) },
      { cabecalho: "Pago", valor: t => t.isPaid },
      { cabecalho: "Pago em", valor: t => dia(t.paidAt) },
      { cabecalho: "Comprovante", valor: t => (t.receiptUrl ? "Sim" : "Não") },
    ]);
    base = "repasses";
  }

  if (tipo === "hospedes") {
    const reservas = (await prisma.reservation.findMany({
      select: {
        id: true, code: true, guestName: true, guestEmail: true, guestPhone: true, guestCpf: true,
        checkIn: true, checkOut: true, nights: true, totalAmount: true, status: true, paymentStatus: true,
        reviewRating: true, reviewComment: true,
        property: { select: { id: true, name: true } },
      },
      orderBy: { checkIn: "desc" },
      take: LIMITE,
    })) as ReservaDoHospede[];

    const chaves = reservas
      .map(r => chaveDoHospede({ nome: r.guestName, telefone: r.guestPhone, email: r.guestEmail }))
      .filter((chave): chave is string => !!chave);
    const fichas = montarFichas(reservas, await perfisPorChave(prisma, chaves));

    csv = montarCsv(fichas, [
      { cabecalho: "Nome", valor: f => f.nome },
      { cabecalho: "Telefone", valor: f => f.telefoneFormatado },
      { cabecalho: "E-mail", valor: f => f.email },
      { cabecalho: "Documento", valor: f => f.documento },
      { cabecalho: "Estadias", valor: f => f.estadias },
      { cabecalho: "Noites", valor: f => f.noites },
      { cabecalho: "Total gasto", valor: f => f.totalGasto, numero: true },
      { cabecalho: "Primeira entrada", valor: f => f.primeira },
      { cabecalho: "Última entrada", valor: f => f.ultima },
      { cabecalho: "Cancelamentos", valor: f => f.cancelamentos },
      { cabecalho: "Nota média", valor: f => f.notaMedia, numero: true },
      { cabecalho: "Imóveis", valor: f => f.imoveis.join(", ") },
      { cabecalho: "Restrito", valor: f => f.restrito },
      { cabecalho: "Motivo da restrição", valor: f => f.motivoRestricao },
      { cabecalho: "Observações", valor: f => f.observacoes },
    ]);
    base = "hospedes";
  }

  if (tipo === "limpezas") {
    const linhas = await prisma.cleaning.findMany({
      where: inicio || fim
        ? { scheduledDate: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } }
        : {},
      include: {
        property: { select: { name: true, cleaningCost: true } },
        cleaner: { select: { name: true, phone: true } },
        reservation: { select: { code: true, guestName: true } },
      },
      orderBy: { scheduledDate: "asc" },
      take: LIMITE,
    });

    csv = montarCsv(linhas, [
      { cabecalho: "Data", valor: c => dia(c.scheduledDate) },
      { cabecalho: "Imóvel", valor: c => c.property.name },
      { cabecalho: "Diarista", valor: c => c.cleaner?.name ?? null },
      { cabecalho: "Telefone", valor: c => telefoneLegivel(c.cleaner?.phone) },
      { cabecalho: "Situação", valor: c => c.status },
      { cabecalho: "Reserva", valor: c => c.reservation?.code ?? null },
      { cabecalho: "Hóspede", valor: c => c.reservation?.guestName ?? null },
      { cabecalho: "Custo do imóvel", valor: c => c.property.cleaningCost, numero: true },
      { cabecalho: "Iniciada em", valor: c => dia(c.startedAt) },
      { cabecalho: "Concluída em", valor: c => dia(c.completedAt) },
      { cabecalho: "Observações", valor: c => c.notes },
    ]);
    base = "limpezas";
  }

  if (tipo === "auditoria") {
    const linhas = await prisma.auditLog.findMany({
      where: inicio || fim
        ? { createdAt: { ...(inicio ? { gte: inicio } : {}), ...(fim ? { lte: fim } : {}) } }
        : {},
      orderBy: { createdAt: "desc" },
      take: LIMITE,
    });

    csv = montarCsv(linhas, [
      { cabecalho: "Quando", valor: l => l.createdAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) },
      { cabecalho: "Autor", valor: l => l.userName },
      { cabecalho: "Registro", valor: l => l.entity },
      { cabecalho: "Identificador", valor: l => l.entityId },
      { cabecalho: "Ação", valor: l => l.action },
      { cabecalho: "Campo", valor: l => l.field },
      { cabecalho: "Antes", valor: l => l.before },
      { cabecalho: "Depois", valor: l => l.after },
      { cabecalho: "Resumo", valor: l => l.summary },
    ]);
    base = "auditoria";
  }

  // Exportar é tirar dado do sistema: fica registrado quem tirou o quê.
  await registrar(prisma, {
    entity: "settings",
    entityId: "exportacao",
    action: "create",
    field: tipo,
    summary: `Exportou ${base}${de || ate ? ` (${de ?? "início"} a ${ate ?? "hoje"})` : ""}`,
    user,
  });

  return new NextResponse(csv, { headers: cabecalhosCsv(nomeDoArquivo(base, de, ate)) });
}

/**
 * Facilidades da retaguarda, lote 3 — comissões.
 *
 * Taxa em massa, atribuição de colaborador em lote, adiantamento autorizado e
 * recibo. Banco sintético, nenhuma rede, nenhum PDF de verdade.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { NextRequest, NextResponse } = require("next/server");
const { createTestDatabase } = require("./helpers/reservation-db.cjs");

const root = path.resolve(__dirname, "..");

async function harness(t) {
  const db = await createTestDatabase();
  t.after(db.cleanup);
  const { prisma } = db;

  await prisma.user.create({ data: { id: "admin", name: "Synthetic Admin", email: "admin@example.test", password: "x", role: "ADMIN", commissionRate: 0 } });
  await prisma.user.create({ data: { id: "gustavo", name: "Synthetic Gustavo", email: "g@example.test", password: "x", role: "TEAM", commissionRate: 0 } });
  await prisma.user.create({ data: { id: "taline", name: "Synthetic Taline", email: "t@example.test", password: "x", role: "TEAM", commissionRate: 15 } });
  await prisma.user.create({ data: { id: "hellen", name: "Synthetic Hellen", email: "h@example.test", password: "x", role: "TEAM", commissionRate: 0, active: false } });
  await prisma.user.create({ data: { id: "dono", name: "Synthetic Dono", email: "d@example.test", password: "x", role: "OWNER", commissionRate: 0 } });

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, ownerId: "dono" } });

  const recibos = [];
  const state = { user: { id: "admin", role: "ADMIN", name: "Synthetic Admin", email: "admin@example.test" } };
  const cache = new Map();

  function load(rel) {
    if (cache.has(rel)) return cache.get(rel);
    const module = { exports: {} };
    cache.set(rel, module.exports);
    const compilado = ts.transpileModule(fs.readFileSync(path.join(root, rel), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const context = vm.createContext({
      module, exports: module.exports, Buffer, Uint8Array, Date, URL, Intl, Math, JSON, Number, Set, Map, Object, Array, String, Boolean, Error, Promise,
      console: { error() {}, warn() {}, log() {} },
      process: { cwd: () => root, env: { DATABASE_URL: "file:" + db.databasePath } },
      require(name) {
        if (name === "./prisma" || name === "@/lib/prisma") return { prisma };
        if (name === "@/lib/auth" || name === "./auth") return { getAuthUser: async () => state.user };
        // Nenhum PDF é gerado: o teste olha a autorização e os dados do recibo.
        if (name === "@/lib/pdf-recibo" || name === "./pdf-recibo") {
          return { gerarRecibo: dados => { recibos.push(dados); return Buffer.from("%PDF-sintetico"); } };
        }
        if (name === "next/server") return { NextRequest, NextResponse };
        if (name.startsWith("node:") || ["fs/promises", "path", "crypto"].includes(name)) return require(name);
        if (name.startsWith("@/")) return load("src/" + name.slice(2) + ".ts");
        if (name.startsWith(".")) return load(path.posix.normalize(path.posix.join(path.posix.dirname(rel), name + ".ts")));
        throw new Error("Unexpected import: " + name);
      },
    });
    new vm.Script(compilado, { filename: rel }).runInContext(context);
    return module.exports;
  }

  const pedido = (url, body, metodo = "GET") => new NextRequest("https://local.example.test" + url, {
    method: metodo,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });

  const taxa = load("src/app/api/auth/users/commission-rate/route.ts");
  const atribuir = load("src/app/api/commissions/assign/route.ts");
  const pagar = load("src/app/api/commissions/pay/route.ts");
  const recibo = load("src/app/api/commissions/receipt/[reservationId]/route.ts");

  return {
    prisma, load, recibos,
    as(user) { state.user = user; },

    async reserva(id, code, extra = {}) {
      return prisma.reservation.create({ data: {
        id, code, propertyId: "casa", guestName: extra.guestName ?? "Joana Pereira",
        checkIn: new Date("2030-03-01T12:00:00Z"), checkOut: new Date("2030-03-04T12:00:00Z"),
        nights: 3, totalAmount: extra.totalAmount ?? 1200, cleaningFee: extra.cleaningFee ?? 200,
        status: extra.status ?? "CONFIRMED", paymentStatus: extra.paymentStatus ?? "PENDING",
        collaboratorId: extra.collaboratorId ?? null,
        collaboratorRate: extra.collaboratorRate ?? 0,
        collaboratorCommission: extra.collaboratorCommission ?? 0,
      } });
    },

    async aplicarTaxa(corpo) {
      const res = await taxa.POST(pedido("/api/auth/users/commission-rate", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async atribuir(corpo) {
      const res = await atribuir.POST(pedido("/api/commissions/assign", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async pagar(corpo) {
      const res = await pagar.POST(pedido("/api/commissions/pay", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async baixarRecibo(reservationId) {
      const res = await recibo.GET(pedido("/api/commissions/receipt/" + reservationId), { params: { reservationId } });
      return { res };
    },
  };
}

/* ───────────────────────── taxa em massa (c1) ───────────────────────── */

test("a taxa em massa aplica a todos os colaboradores e deixa o proprietário de fora", async t => {
  const h = await harness(t);

  const r = await h.aplicarTaxa({ taxa: 20, somenteZerados: false });
  assert.equal(r.res.status, 200);
  assert.equal(r.body.taxa, 20);

  const taxas = Object.fromEntries((await h.prisma.user.findMany({ select: { id: true, commissionRate: true } })).map(u => [u.id, u.commissionRate]));
  assert.equal(taxas.admin, 20);
  assert.equal(taxas.gustavo, 20);
  assert.equal(taxas.taline, 20, "quem tinha 15% também foi ajustado, porque somenteZerados estava desligado");
  assert.equal(taxas.dono, 0, "proprietário não aluga: fica fora");
  assert.equal(taxas.hellen, 0, "inativo fica fora por padrão");
});

test("somenteZerados preserva a taxa de quem já tinha uma combinada", async t => {
  const h = await harness(t);

  const r = await h.aplicarTaxa({ taxa: 20, somenteZerados: true });
  assert.equal(r.body.atualizados, 2, "admin e gustavo estavam em 0%");

  const taxas = Object.fromEntries((await h.prisma.user.findMany({ select: { id: true, commissionRate: true } })).map(u => [u.id, u.commissionRate]));
  assert.equal(taxas.gustavo, 20);
  assert.equal(taxas.taline, 15, "15% combinados não foram sobrescritos");
});

test("a taxa em massa não mexe em reserva já lançada, e diz isso", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { collaboratorId: "taline", collaboratorRate: 15, collaboratorCommission: 150 });

  const r = await h.aplicarTaxa({ taxa: 20, somenteZerados: false });
  assert.match(r.body.aviso, /reservas já lançadas mantêm a taxa congelada/i);

  const reserva = await h.prisma.reservation.findUnique({ where: { id: "r1" } });
  assert.equal(reserva.collaboratorRate, 15, "a taxa congelada na reserva é a combinada na época");
  assert.equal(reserva.collaboratorCommission, 150);
});

test("taxa inválida é recusada e só administrador aplica", async t => {
  const h = await harness(t);

  for (const valor of [-1, 101, "muito", null]) {
    assert.equal((await h.aplicarTaxa({ taxa: valor })).res.status, 400, "recusa " + valor);
  }

  h.as({ id: "gustavo", role: "TEAM", name: "Synthetic Gustavo" });
  assert.equal((await h.aplicarTaxa({ taxa: 20 })).res.status, 403);
  assert.equal((await h.prisma.user.findUnique({ where: { id: "gustavo" } })).commissionRate, 0);
});

test("a mudança de taxa fica na auditoria, com nome e valores", async t => {
  const h = await harness(t);
  await h.aplicarTaxa({ taxa: 20, somenteZerados: true });

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "user" } });
  assert.equal(trilha.length, 2);
  const doGustavo = trilha.find(l => l.entityId === "gustavo");
  assert.equal(doGustavo.before, "0");
  assert.equal(doGustavo.after, "20");
  assert.match(doGustavo.summary, /Synthetic Gustavo: 0% → 20%/);
  assert.equal(doGustavo.userName, "Synthetic Admin");
});

/* ──────────────── atribuição em lote de colaborador (c2) ─────────────── */

test("atribuir em lote congela a taxa do cadastro e recalcula a comissão", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1200, cleaningFee: 200 });
  await h.reserva("r2", "RBBB2222", { totalAmount: 2200, cleaningFee: 200 });

  const r = await h.atribuir({ reservationIds: ["r1", "r2"], collaboratorId: "taline" });
  assert.equal(r.res.status, 200);
  assert.equal(r.body.aplicadas.length, 2);

  // Base = total - limpeza. 1000 * 15% = 150 · 2000 * 15% = 300.
  const r1 = await h.prisma.reservation.findUnique({ where: { id: "r1" } });
  assert.equal(r1.collaboratorId, "taline");
  assert.equal(r1.collaboratorRate, 15);
  assert.equal(r1.collaboratorCommission, 150);
  const r2 = await h.prisma.reservation.findUnique({ where: { id: "r2" } });
  assert.equal(r2.collaboratorCommission, 300);
  assert.equal(r.body.total, 450);
});

test("atribuir não mexe em reserva cuja comissão já foi paga", async t => {
  const h = await harness(t);
  await h.reserva("paga", "RPAGA111", {
    paymentStatus: "PAID", collaboratorId: "taline", collaboratorRate: 15, collaboratorCommission: 150,
  });
  await h.prisma.financialTransaction.create({ data: {
    reservationId: "paga", propertyId: "casa", type: "EXPENSE", category: "AGENT_COMMISSION",
    description: "Comissão paga", amount: 150, payeeUserId: "taline", isPaid: true, paidAt: new Date(),
  } });

  const r = await h.atribuir({ reservationIds: ["paga"], collaboratorId: "gustavo" });
  assert.equal(r.body.aplicadas.length, 0);
  assert.equal(r.body.recusadas.length, 1);
  assert.match(r.body.recusadas[0].motivo, /já foi paga/i);

  const reserva = await h.prisma.reservation.findUnique({ where: { id: "paga" } });
  assert.equal(reserva.collaboratorId, "taline", "quem recebeu continua sendo quem recebeu");
});

test("atribuir com null remove o colaborador e limpa a comissão do razão", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", {
    paymentStatus: "PAID", collaboratorId: "taline", collaboratorRate: 15, collaboratorCommission: 150,
  });
  // Pagamento integral torna a comissão devida: o razão tem a obrigação.
  const { syncCommissionLedger } = h.load("src/lib/commission.ts");
  await h.prisma.$transaction(async tx => syncCommissionLedger(tx, "r1", "admin"));
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "AGENT_COMMISSION" } }), 1);

  const r = await h.atribuir({ reservationIds: ["r1"], collaboratorId: null });
  assert.equal(r.res.status, 200);

  const reserva = await h.prisma.reservation.findUnique({ where: { id: "r1" } });
  assert.equal(reserva.collaboratorId, null);
  assert.equal(reserva.collaboratorCommission, 0);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "AGENT_COMMISSION" } }), 0,
    "a obrigação em aberto sai do razão junto");
});

test("atribuir avisa quando o colaborador está com 0% no cadastro", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  const r = await h.atribuir({ reservationIds: ["r1"], collaboratorId: "gustavo" });
  assert.match(r.body.aviso, /0% no cadastro/);
  assert.equal((await h.prisma.reservation.findUnique({ where: { id: "r1" } })).collaboratorCommission, 0);
});

test("atribuir exige administrador, colaborador ativo e reservas válidas", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  assert.equal((await h.atribuir({ reservationIds: ["r1"], collaboratorId: "hellen" })).res.status, 404, "inativo não serve");
  assert.equal((await h.atribuir({ reservationIds: ["r1"], collaboratorId: "dono" })).res.status, 404, "proprietário não aluga");
  assert.equal((await h.atribuir({ reservationIds: [], collaboratorId: "taline" })).res.status, 400);
  assert.equal((await h.atribuir({ reservationIds: ["r1"] })).res.status, 400, "sem colaborador nem null");

  const inexistente = await h.atribuir({ reservationIds: ["nao-existe"], collaboratorId: "taline" });
  assert.equal(inexistente.body.recusadas.length, 1);

  h.as({ id: "gustavo", role: "TEAM", name: "Synthetic Gustavo" });
  assert.equal((await h.atribuir({ reservationIds: ["r1"], collaboratorId: "gustavo" })).res.status, 403,
    "colaborador não se nomeia responsável por reserva alheia");
});

test("a atribuição fica na auditoria com quem saiu e quem entrou", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { collaboratorId: "gustavo", collaboratorRate: 0, collaboratorCommission: 0 });

  await h.atribuir({ reservationIds: ["r1"], collaboratorId: "taline" });
  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "reservation", entityId: "r1" } });
  assert.equal(trilha.length, 1);
  assert.equal(trilha[0].before, "Synthetic Gustavo");
  assert.equal(trilha[0].after, "Synthetic Taline");
  assert.match(trilha[0].summary, /15% = R\$\s*150,00/);
});

/* ─────────────────── adiantamento de comissão (c6) ──────────────────── */

async function comissaoPrevista(h) {
  await h.reserva("r1", "RAAA1111", {
    paymentStatus: "PARTIAL", collaboratorId: "taline", collaboratorRate: 15, collaboratorCommission: 150,
  });
}

test("sem pedir adiantamento, comissão não devida continua recusada", async t => {
  const h = await harness(t);
  await comissaoPrevista(h);

  const r = await h.pagar({ reservationIds: ["r1"], method: "PIX" });
  assert.equal(r.res.status, 409);
  assert.match(r.body.error, /depois que o hóspede paga 100%/);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "AGENT_COMMISSION" } }), 0);
});

test("adiantar paga antes da quitação e fica escrito no lançamento", async t => {
  const h = await harness(t);
  await comissaoPrevista(h);

  const r = await h.pagar({ reservationIds: ["r1"], method: "PIX", adiantar: true });
  assert.equal(r.res.status, 200);
  assert.equal(r.body.adiantados, 1);
  assert.equal(r.body.total, 150);

  const lancamentos = await h.prisma.financialTransaction.findMany({ where: { category: "AGENT_COMMISSION" } });
  assert.equal(lancamentos.length, 1);
  assert.equal(lancamentos[0].isPaid, true);
  assert.equal(lancamentos[0].amount, 150);
  assert.equal(lancamentos[0].payeeUserId, "taline");
  assert.match(lancamentos[0].description, /ADIANTAMENTO \(hóspede ainda não quitou\)/);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "reservation", field: "comissao" } });
  assert.match(trilha[0].summary, /ADIANTADA/);
  assert.equal(trilha[0].userName, "Synthetic Admin");
});

test("depois do adiantamento, a quitação do hóspede não lança a comissão de novo", async t => {
  const h = await harness(t);
  await comissaoPrevista(h);
  await h.pagar({ reservationIds: ["r1"], method: "PIX", adiantar: true });

  // O hóspede quita: o alinhamento do razão roda e não pode duplicar nada.
  await h.prisma.reservation.update({ where: { id: "r1" }, data: { paymentStatus: "PAID", paidAt: new Date() } });
  const { syncCommissionLedger } = h.load("src/lib/commission.ts");
  await h.prisma.$transaction(async tx => syncCommissionLedger(tx, "r1", "admin"));

  const lancamentos = await h.prisma.financialTransaction.findMany({ where: { category: "AGENT_COMMISSION" } });
  assert.equal(lancamentos.length, 1);
  assert.equal(lancamentos.reduce((s, l) => s + l.amount, 0), 150);
});

test("adiantar duas vezes não paga duas vezes", async t => {
  const h = await harness(t);
  await comissaoPrevista(h);

  await h.pagar({ reservationIds: ["r1"], method: "PIX", adiantar: true });
  const segunda = await h.pagar({ reservationIds: ["r1"], method: "PIX", adiantar: true });
  assert.equal(segunda.body.paid.length, 0);
  assert.equal(segunda.body.alreadyPaid.length, 1);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "AGENT_COMMISSION", isPaid: true } }), 1);
});

test("reserva cancelada não paga comissão nem adiantada", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", {
    status: "CANCELLED", paymentStatus: "PARTIAL",
    collaboratorId: "taline", collaboratorRate: 15, collaboratorCommission: 150,
  });

  const r = await h.pagar({ reservationIds: ["r1"], method: "PIX", adiantar: true });
  assert.equal(r.res.status, 409);
  assert.match(r.body.error, /cancelada/i);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "AGENT_COMMISSION" } }), 0);
});

test("adiantamento é só do administrador", async t => {
  const h = await harness(t);
  await comissaoPrevista(h);

  h.as({ id: "taline", role: "TEAM", name: "Synthetic Taline" });
  assert.equal((await h.pagar({ reservationIds: ["r1"], method: "PIX", adiantar: true })).res.status, 403);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "AGENT_COMMISSION" } }), 0);
});

/* ───────────────────── recibo de comissão (c5) ──────────────────────── */

async function comissaoPaga(h) {
  await h.reserva("r1", "RAAA1111", {
    paymentStatus: "PAID", collaboratorId: "taline", collaboratorRate: 15, collaboratorCommission: 150,
  });
  await h.pagar({ reservationIds: ["r1"], method: "PIX" });
}

test("o recibo só existe depois de a comissão ser paga", async t => {
  const h = await harness(t);
  await comissaoPrevista(h);

  assert.equal((await h.baixarRecibo("r1")).res.status, 404, "comissão prevista não gera recibo");
  assert.equal(h.recibos.length, 0);

  await h.prisma.reservation.update({ where: { id: "r1" }, data: { paymentStatus: "PAID", paidAt: new Date() } });
  await h.pagar({ reservationIds: ["r1"], method: "PIX" });

  const r = await h.baixarRecibo("r1");
  assert.equal(r.res.status, 200);
  assert.equal(r.res.headers.get("content-type"), "application/pdf");
});

test("o recibo mostra a conta inteira: total, limpeza fora, base, percentual e valor", async t => {
  const h = await harness(t);
  await comissaoPaga(h);
  await h.baixarRecibo("r1");

  const recibo = h.recibos[0];
  assert.equal(recibo.titulo, "RECIBO DE COMISSÃO");
  assert.equal(recibo.recebedor.nome, "Synthetic Taline");
  const linhas = Object.fromEntries(recibo.linhas.map(l => [l.rotulo, l.valor]));
  assert.match(linhas["Total da reserva"], /1\.200,00/);
  assert.match(linhas["Taxa de limpeza (não entra na base)"], /− R\$\s*200,00/);
  assert.match(linhas["Base de cálculo"], /1\.000,00/);
  assert.equal(linhas["Percentual acordado"], "15%");
  assert.match(linhas["Comissão"], /150,00/);
});

test("o colaborador baixa só o próprio recibo, e não descobre que existem os outros", async t => {
  const h = await harness(t);
  await comissaoPaga(h);

  h.as({ id: "taline", role: "TEAM", name: "Synthetic Taline" });
  assert.equal((await h.baixarRecibo("r1")).res.status, 200, "o próprio recibo");

  h.as({ id: "gustavo", role: "TEAM", name: "Synthetic Gustavo" });
  const alheio = await h.baixarRecibo("r1");
  assert.equal(alheio.res.status, 404, "recibo de outro responde como inexistente, não como proibido");

  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.baixarRecibo("r1")).res.status, 403);
});

test("o recibo não é gerado para reserva que não existe", async t => {
  const h = await harness(t);
  assert.equal((await h.baixarRecibo("nao-existe")).res.status, 404);
  assert.equal(h.recibos.length, 0);
});

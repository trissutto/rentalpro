/**
 * Comissão do colaborador que fechou a locação.
 *
 * Banco sintético, nenhuma chamada de rede e nenhum dado real: só as regras
 * acertadas com o usuário em 01/12/2026 — base (total − limpeza), taxa do
 * cadastro congelada na reserva, devida depois do pagamento integral, e o
 * "já recebeu?" vindo do lançamento EXPENSE/AGENT_COMMISSION.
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
const day = offset => {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + 30 + offset);
  value.setUTCHours(0, 0, 0, 0);
  return value.toISOString().slice(0, 10);
};

async function harness(t) {
  const db = await createTestDatabase();
  t.after(db.cleanup);
  const { prisma } = db;
  await prisma.user.create({ data: { id: "admin", name: "Synthetic Admin", email: "admin@example.test", password: "not-a-password", role: "ADMIN" } });
  await prisma.user.create({ data: { id: "owner", name: "Synthetic Owner", email: "owner@example.test", password: "not-a-password", role: "OWNER" } });
  // Colaborador com 10% sobre (total - limpeza).
  await prisma.user.create({ data: { id: "seller", name: "Synthetic Seller", email: "seller@example.test", password: "not-a-password", role: "TEAM", commissionRate: 10 } });
  await prisma.user.create({ data: { id: "seller2", name: "Other Seller", email: "seller2@example.test", password: "not-a-password", role: "TEAM", commissionRate: 5 } });
  await prisma.property.create({ data: { id: "property", name: "Synthetic House", slug: "synthetic", address: "Synthetic", city: "Synthetic", state: "SP",
    basePrice: 1000, cleaningFee: 200, commissionRate: 0, ownerId: "owner", idealGuests: 2, maxGuests: 4, extraGuestFee: 0 } });

  const state = { user: { id: "admin", role: "ADMIN", name: "Synthetic Admin", email: "admin@example.test" } };
  const cache = new Map();
  function load(rel) {
    if (cache.has(rel)) return cache.get(rel);
    const module = { exports: {} };
    cache.set(rel, module.exports);
    const compiled = ts.transpileModule(fs.readFileSync(path.join(root, rel), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const context = vm.createContext({
      module, exports: module.exports, Buffer, Uint8Array, Date, URL, Intl, Math, JSON, Number, Set, Map, Object, Array, String, Boolean, Error,
      console: { error() {}, warn() {}, log() {} },
      process: { cwd: () => root, env: { DATABASE_URL: "file:" + db.databasePath } },
      fetch: async () => { throw new Error("Rede proibida neste teste"); },
      require(name) {
        if (name === "./prisma" || name === "@/lib/prisma") return { prisma };
        if (name === "@/lib/auth" || name === "./auth") return { getAuthUser: async () => state.user };
        if (name === "@/lib/whatsapp") return { notifyNewReservation: async () => {}, notifyCleanerTask: async () => {} };
        if (name === "@/lib/guest-access" || name === "./guest-access") {
          return { createGuestAccess: reservation => ({ accessToken: "synthetic-" + reservation.code, accessExpiresAt: "2099-01-01T00:00:00Z" }),
            authorizeGuestRequest: async () => NextResponse.json({ error: "Synthetic denied" }, { status: 403 }),
            PRIVATE_GUEST_HEADERS: { "Cache-Control": "private, no-store" } };
        }
        if (name === "next/server") return { NextRequest, NextResponse };
        if (name.startsWith("node:") || ["fs/promises", "path", "crypto"].includes(name)) return require(name);
        if (name.startsWith("@/")) return load("src/" + name.slice(2) + ".ts");
        if (name.startsWith(".")) return load(path.posix.normalize(path.posix.join(path.posix.dirname(rel), name + ".ts")));
        throw new Error("Unexpected import: " + name);
      },
    });
    new vm.Script(compiled, { filename: rel }).runInContext(context);
    return module.exports;
  }

  const request = (url, body, method = "POST") => new NextRequest("https://local.example.test" + url, {
    method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });
  const reservations = load("src/app/api/reservations/route.ts");
  const detail = load("src/app/api/reservations/[id]/route.ts");
  const commissions = load("src/app/api/commissions/route.ts");
  const payRoute = load("src/app/api/commissions/pay/route.ts");
  const financial = load("src/app/api/financial/[id]/route.ts");
  const payments = load("src/lib/payment-integrity.ts");

  return {
    prisma, state, load, request, payments,
    directory: path.dirname(db.databasePath),
    as(user) { state.user = user; },
    async create(body = {}) {
      const response = await reservations.POST(request("/api/reservations", {
        propertyId: "property", guestName: "Synthetic Guest", guestCount: 2,
        checkIn: day(0), checkOut: day(1), expectedTotal: 2200, ...body,
      }));
      return { response, body: await response.json() };
    },
    async list(query = "") {
      const response = await reservations.GET(request("/api/reservations" + query, undefined, "GET"));
      return { response, body: await response.json() };
    },
    async patch(id, body) {
      const response = await detail.PATCH(request("/api/reservations/" + id, body, "PATCH"), { params: { id } });
      return { response, body: await response.json() };
    },
    async panel(query = "") {
      const response = await commissions.GET(request("/api/commissions" + query, undefined, "GET"));
      return { response, body: await response.json() };
    },
    async pay(body) {
      const response = await payRoute.POST(request("/api/commissions/pay", body));
      return { response, body: await response.json() };
    },
    async patchLedger(id, body) {
      const response = await financial.PATCH(request("/api/financial/" + id, body, "PATCH"), { params: { id } });
      return { response, body: await response.json() };
    },
    async settleGuest(id) {
      return payments.confirmManualPayment({ id, method: "PIX", userId: "admin" });
    },
    ledger(reservationId) {
      return prisma.financialTransaction.findMany({ where: { reservationId, category: "AGENT_COMMISSION" } });
    },
  };
}

test("comissão é 10% de (total − limpeza) e nasce apenas prevista", async t => {
  const h = await harness(t);
  const created = await h.create({ collaboratorId: "seller" });
  assert.equal(created.response.status, 201);
  const reservation = created.body.reservation;
  assert.equal(reservation.totalAmount, 2200);
  assert.equal(reservation.cleaningFee, 200);
  // (2200 - 200) * 10% = 200
  assert.equal(reservation.collaboratorCommission, 200);
  assert.equal(reservation.collaboratorRate, 10);
  assert.equal(reservation.collaboratorId, "seller");
  // Hóspede não pagou: nenhuma despesa de comissão lançada no financeiro.
  assert.equal((await h.ledger(reservation.id)).length, 0);
  const panel = await h.panel();
  assert.equal(panel.body.items[0].status, "FORECAST");
  assert.equal(panel.body.summary.forecast.amount, 200);
  assert.equal(panel.body.summary.payable.amount, 0);
});

test("pagamento integral do hóspede torna a comissão devida", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  await h.settleGuest(reservation.id);
  const ledger = await h.ledger(reservation.id);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].type, "EXPENSE");
  assert.equal(ledger[0].amount, 200);
  assert.equal(ledger[0].payeeUserId, "seller");
  assert.equal(ledger[0].isPaid, false, "devida não é o mesmo que paga");
  const panel = await h.panel();
  assert.equal(panel.body.items[0].status, "PAYABLE");
  assert.equal(panel.body.collaborators[0].payable, 200);
});

test("comissão não devida não pode ser baixada", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  const attempt = await h.pay({ reservationIds: [reservation.id] });
  assert.equal(attempt.response.status, 409);
  assert.match(attempt.body.error, /100%/);
  assert.equal((await h.ledger(reservation.id)).length, 0);
});

test("baixa registra o recebimento e repetir não paga duas vezes", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  await h.settleGuest(reservation.id);
  const first = await h.pay({ reservationIds: [reservation.id], method: "PIX", notes: "acerto do mês" });
  assert.equal(first.response.status, 200);
  assert.equal(first.body.total, 200);
  const second = await h.pay({ reservationIds: [reservation.id] });
  assert.equal(second.response.status, 200);
  assert.equal(second.body.total, 0);
  assert.equal(second.body.alreadyPaid.length, 1);
  const ledger = await h.ledger(reservation.id);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].isPaid, true);
  assert.ok(ledger[0].paidAt instanceof Date);
  const panel = await h.panel();
  assert.equal(panel.body.items[0].status, "PAID");
  assert.equal(panel.body.collaborators[0].paid, 200);
  // Pago sem comprovante arquivado é sinalizado para cobrança do anexo.
  assert.equal(panel.body.summary.missingReceipt.count, 1);
});

test("comissão paga trava troca de colaborador e não é baixada pelo financeiro genérico", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  await h.settleGuest(reservation.id);
  await h.pay({ reservationIds: [reservation.id] });
  const swap = await h.patch(reservation.id, { collaboratorId: "seller2" });
  assert.equal(swap.response.status, 409);
  assert.match(swap.body.error, /ja foi paga|já foi paga/);
  const [entry] = await h.ledger(reservation.id);
  const direct = await h.patchLedger(entry.id, { isPaid: false, amount: 1 });
  assert.equal(direct.response.status, 409);
  assert.equal((await h.ledger(reservation.id))[0].amount, 200);
});

test("cancelar reserva remove a comissão devida ainda não paga", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  await h.settleGuest(reservation.id);
  assert.equal((await h.ledger(reservation.id)).length, 1);
  const cancelled = await h.patch(reservation.id, { status: "CANCELLED" });
  assert.equal(cancelled.response.status, 200);
  assert.equal((await h.ledger(reservation.id)).length, 0);
  const panel = await h.panel();
  assert.equal(panel.body.items[0].status, "VOID");
});

test("trocar o colaborador recalcula pela taxa do novo cadastro", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  const swap = await h.patch(reservation.id, { collaboratorId: "seller2" });
  assert.equal(swap.response.status, 200);
  assert.equal(swap.body.reservation.collaboratorRate, 5);
  assert.equal(swap.body.reservation.collaboratorCommission, 100);
  const removed = await h.patch(reservation.id, { collaboratorId: null });
  assert.equal(removed.body.reservation.collaboratorId, null);
  assert.equal(removed.body.reservation.collaboratorCommission, 0);
});

test("alterar a taxa do cadastro não reescreve reserva já lançada", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  await h.prisma.user.update({ where: { id: "seller" }, data: { commissionRate: 30 } });
  const panel = await h.panel();
  assert.equal(panel.body.items[0].rate, 10);
  assert.equal(panel.body.items[0].amount, 200);
  // Só uma edição explícita da reserva adota a taxa nova.
  const updated = await h.patch(reservation.id, { collaboratorId: "seller" });
  assert.equal(updated.body.reservation.collaboratorRate, 30);
  assert.equal(updated.body.reservation.collaboratorCommission, 600);
});

test("taxa pode ser negociada na reserva e é validada", async t => {
  const h = await harness(t);
  const negotiated = await h.create({ collaboratorId: "seller", collaboratorRate: 7.5 });
  assert.equal(negotiated.response.status, 201);
  assert.equal(negotiated.body.reservation.collaboratorCommission, 150);
  const invalid = await h.create({ collaboratorId: "seller", collaboratorRate: 120, checkIn: day(10), checkOut: day(11) });
  assert.equal(invalid.response.status, 400);
  const orphan = await h.create({ collaboratorRate: 10, checkIn: day(20), checkOut: day(21) });
  assert.equal(orphan.response.status, 400);
  const unknown = await h.create({ collaboratorId: "does-not-exist", checkIn: day(30), checkOut: day(31) });
  assert.equal(unknown.response.status, 422);
});

test("colaborador inativo não recebe reserva nova", async t => {
  const h = await harness(t);
  await h.prisma.user.update({ where: { id: "seller" }, data: { active: false } });
  const attempt = await h.create({ collaboratorId: "seller" });
  assert.equal(attempt.response.status, 422);
});

test("proprietário não enxerga colaborador nem comissão", async t => {
  const h = await harness(t);
  await h.create({ collaboratorId: "seller" });
  h.as({ id: "owner", role: "OWNER", name: "Synthetic Owner", email: "owner@example.test" });
  const list = await h.list();
  assert.equal(list.response.status, 200);
  const [row] = list.body.reservations;
  assert.equal(row.collaborator, undefined);
  assert.equal(row.collaboratorId, undefined);
  assert.equal(row.collaboratorCommission, undefined);
  assert.equal(row.finance.commission, undefined);
  assert.ok(row.finance.guestBalance >= 0, "o proprietário continua vendo o saldo do hóspede");
  const panel = await h.panel();
  assert.equal(panel.response.status, 403);
});

test("colaborador vê apenas as próprias comissões e não baixa pagamento", async t => {
  const h = await harness(t);
  const mine = await h.create({ collaboratorId: "seller" });
  await h.create({ collaboratorId: "seller2", checkIn: day(5), checkOut: day(6) });
  h.as({ id: "seller", role: "TEAM", name: "Synthetic Seller", email: "seller@example.test" });
  const panel = await h.panel("?collaboratorId=all");
  assert.equal(panel.response.status, 200);
  assert.equal(panel.body.items.length, 1);
  assert.equal(panel.body.items[0].reservationId, mine.body.reservation.id);
  const attempt = await h.pay({ reservationIds: [mine.body.reservation.id] });
  assert.equal(attempt.response.status, 403);
});

test("lista de reservas mostra pago, saldo e situação da comissão", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  const before = (await h.list()).body.reservations[0];
  assert.equal(before.finance.guestPaid, 0);
  assert.equal(before.finance.guestBalance, 2200);
  assert.equal(before.finance.commission.status, "FORECAST");
  assert.equal(before.finance.ownerRepasse.amount, 2000);
  await h.settleGuest(reservation.id);
  const after = (await h.list()).body.reservations[0];
  assert.equal(after.finance.guestPaid, 2200);
  assert.equal(after.finance.guestBalance, 0);
  assert.equal(after.finance.commission.status, "PAYABLE");
  const filtered = await h.list("?collaboratorId=none");
  assert.equal(filtered.body.reservations.length, 0);
});

test("reservas sem colaborador aparecem na fila de organização", async t => {
  const h = await harness(t);
  await h.create();
  const panel = await h.panel("?unassigned=1");
  assert.equal(panel.body.items.length, 1);
  assert.equal(panel.body.items[0].status, "NONE");
  assert.equal(panel.body.items[0].collaborator, null);
  assert.equal((await h.panel()).body.items.length, 0);
});

test("colaborador não enxerga o valor da comissão do colega", async t => {
  const h = await harness(t);
  await h.create({ collaboratorId: "seller2" });
  h.as({ id: "seller", role: "TEAM", name: "Synthetic Seller", email: "seller@example.test" });
  const alheia = (await h.list()).body.reservations[0];
  // Saber QUEM alugou é informação de trabalho e continua visível.
  assert.equal(alheia.collaborator.name, "Other Seller");
  // O quanto o colega ganha, não.
  assert.equal(alheia.collaboratorCommission, undefined);
  assert.equal(alheia.collaboratorRate, undefined);
  assert.equal(alheia.finance.commission, undefined);
  assert.ok(alheia.finance.guestBalance >= 0, "a cobrança do hóspede continua operacional");
});

test("colaborador enxerga a própria comissão na lista de reservas", async t => {
  const h = await harness(t);
  await h.create({ collaboratorId: "seller" });
  h.as({ id: "seller", role: "TEAM", name: "Synthetic Seller", email: "seller@example.test" });
  const minha = (await h.list()).body.reservations[0];
  assert.equal(minha.collaboratorCommission, 200);
  assert.equal(minha.finance.commission.status, "FORECAST");
});

test("comprovante de comissão só é baixado pelo administrador e pelo beneficiário", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  await h.settleGuest(reservation.id);
  const paid = await h.pay({ reservationIds: [reservation.id] });
  const transactionId = paid.body.paid[0].transactionId;

  // Comprovante arquivado em disco, como o upload faria.
  const filename = "comprovante-aaaaaaaa-bbbb.pdf";
  const folder = path.join(h.directory, "private-ledger-receipts", transactionId);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, filename), "comprovante sintetico");
  await h.prisma.financialTransaction.update({
    where: { id: transactionId },
    data: { receiptUrl: "/api/financial/" + transactionId + "/receipt/" + filename, receiptAt: new Date() },
  });

  const route = h.load("src/app/api/financial/[id]/receipt/[filename]/route.ts");
  const get = () => route.GET(h.request("/api/financial/" + transactionId + "/receipt/" + filename, undefined, "GET"),
    { params: { id: transactionId, filename } });

  assert.equal((await get()).status, 200, "administrador baixa");

  h.as({ id: "seller", role: "TEAM", name: "Synthetic Seller", email: "seller@example.test" });
  assert.equal((await get()).status, 200, "o próprio beneficiário baixa");

  h.as({ id: "seller2", role: "TEAM", name: "Other Seller", email: "seller2@example.test" });
  assert.equal((await get()).status, 404, "outro colaborador não baixa o comprovante alheio");

  h.as({ id: "owner", role: "OWNER", name: "Synthetic Owner", email: "owner@example.test" });
  assert.equal((await get()).status, 403, "proprietário não acessa comprovante interno");
});

test("somente administrador define o colaborador e a taxa", async t => {
  const h = await harness(t);
  h.as({ id: "seller", role: "TEAM", name: "Synthetic Seller", email: "seller@example.test" });

  // Lançar a si mesmo como colaborador criaria comissão a pagar para si.
  const autoLancamento = await h.create({ collaboratorId: "seller" });
  assert.equal(autoLancamento.response.status, 403);
  assert.match(autoLancamento.body.error, /administrador/);

  // Taxa arbitrária pelo corpo da requisição também não passa.
  const taxaInventada = await h.create({ collaboratorId: "seller", collaboratorRate: 100 });
  assert.equal(taxaInventada.response.status, 403);

  // Reserva sem colaborador continua sendo trabalho normal da equipe.
  const comum = await h.create();
  assert.equal(comum.response.status, 201);
  assert.equal(comum.body.reservation.collaboratorId, null);

  const alteracao = await h.patch(comum.body.reservation.id, { collaboratorId: "seller" });
  assert.equal(alteracao.response.status, 403);
  const soTaxa = await h.patch(comum.body.reservation.id, { collaboratorRate: 50 });
  assert.equal(soTaxa.response.status, 403);
  assert.equal((await h.prisma.reservation.findUniqueOrThrow({ where: { id: comum.body.reservation.id } })).collaboratorId, null);
});

test("a fila de reservas sem colaborador é só do administrador", async t => {
  const h = await harness(t);
  await h.create();
  h.as({ id: "seller", role: "TEAM", name: "Synthetic Seller", email: "seller@example.test" });
  const fila = await h.panel("?unassigned=1");
  assert.equal(fila.response.status, 403);
});

test("receita do hóspede não é baixada pelo financeiro genérico", async t => {
  const h = await harness(t);
  const { body: { reservation } } = await h.create({ collaboratorId: "seller" });
  const receita = await h.prisma.financialTransaction.findFirstOrThrow({
    where: { reservationId: reservation.id, category: "RESERVATION_INCOME" },
  });
  const atalho = await h.patchLedger(receita.id, { isPaid: true });
  assert.equal(atalho.response.status, 409);
  assert.match(atalho.body.error, /tela de pagamentos/);
  assert.equal((await h.prisma.financialTransaction.findUniqueOrThrow({ where: { id: receita.id } })).isPaid, false);
  assert.equal((await h.prisma.reservation.findUniqueOrThrow({ where: { id: reservation.id } })).paymentStatus, "PENDING");

  // O repasse ao proprietário continua sendo baixado por ali, como antes.
  const repasse = await h.prisma.financialTransaction.findFirstOrThrow({
    where: { reservationId: reservation.id, category: "OWNER_REPASSE" },
  });
  assert.equal((await h.patchLedger(repasse.id, { isPaid: true })).response.status, 200);
  assert.equal((await h.prisma.financialTransaction.findUniqueOrThrow({ where: { id: repasse.id } })).isPaid, true);
});

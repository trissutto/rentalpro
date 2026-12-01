/**
 * Facilidades da retaguarda, lote 3b — repasses e extrato do proprietário.
 *
 * Banco sintético, nenhuma rede. O que se confere aqui é quem pode ver o quê,
 * quando um repasse está liberado e o que acontece com os números que deviam
 * bater e não batem.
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

  await prisma.user.create({ data: { id: "admin", name: "Synthetic Admin", email: "a@example.test", password: "x", role: "ADMIN" } });
  await prisma.user.create({ data: { id: "equipe", name: "Synthetic Equipe", email: "e@example.test", password: "x", role: "TEAM" } });
  await prisma.user.create({ data: { id: "dono1", name: "Synthetic Dono 1", email: "d1@example.test", password: "x", role: "OWNER" } });
  await prisma.user.create({ data: { id: "dono2", name: "Synthetic Dono 2", email: "d2@example.test", password: "x", role: "OWNER" } });

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, cleaningCost: 120, commissionRate: 20, ownerId: "dono1" } });
  await prisma.property.create({ data: { id: "villa", name: "Villa Mare", slug: "villa", address: "Rua B", city: "Itanhaem", state: "SP", basePrice: 800, cleaningFee: 200, cleaningCost: 150, commissionRate: 20, ownerId: "dono2" } });

  await prisma.cleaner.create({ data: { id: "diarista", name: "Synthetic Diarista", phone: "11988887777" } });

  const state = { user: { id: "admin", role: "ADMIN", name: "Synthetic Admin", email: "a@example.test" } };
  const cache = new Map();

  function load(rel) {
    if (cache.has(rel)) return cache.get(rel);
    const module = { exports: {} };
    cache.set(rel, module.exports);
    const compilado = ts.transpileModule(fs.readFileSync(path.join(root, rel), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    const context = vm.createContext({
      module, exports: module.exports, Buffer, Date, URL, URLSearchParams, Intl, Math, JSON, Number, Set, Map, Object, Array, String, Boolean, Error, Promise,
      console: { error() {}, warn() {}, log() {} },
      process: { cwd: () => root, env: { DATABASE_URL: "file:" + db.databasePath } },
      require(name) {
        if (name === "./prisma" || name === "@/lib/prisma") return { prisma };
        if (name === "@/lib/auth" || name === "./auth") return { getAuthUser: async () => state.user };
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

  const repasses = load("src/app/api/repasses/route.ts");
  const extrato = load("src/app/api/owners/statement/route.ts");

  return {
    prisma, load,
    as(user) { state.user = user; },

    /** Reserva + a linha de repasse ao proprietário, como em produção. */
    async reserva(id, code, extra = {}) {
      const propertyId = extra.propertyId ?? "casa";
      const total = extra.totalAmount ?? 1200;
      const limpeza = extra.cleaningFee ?? 200;
      const comissao = extra.commission ?? 200;
      const doDono = extra.ownerAmount ?? total - limpeza - comissao;
      const r = await prisma.reservation.create({ data: {
        id, code, propertyId, guestName: extra.guestName ?? "Joana Pereira",
        checkIn: new Date(extra.checkIn ?? "2030-03-01T12:00:00Z"),
        checkOut: new Date(extra.checkOut ?? "2030-03-04T12:00:00Z"),
        nights: 3, totalAmount: total, cleaningFee: limpeza, commission: comissao, ownerAmount: doDono,
        status: extra.status ?? "CONFIRMED", paymentStatus: extra.paymentStatus ?? "PENDING",
      } });
      await prisma.financialTransaction.create({ data: {
        id: "rep-" + id, reservationId: r.id, propertyId, type: "EXPENSE", category: "OWNER_REPASSE",
        description: "Repasse proprietário - " + propertyId, amount: doDono,
        dueDate: new Date(extra.vencimento ?? "2030-03-07T12:00:00Z"), isPaid: extra.repassePago === true,
        ...(extra.repassePago === true ? { paidAt: new Date("2030-03-08T12:00:00Z") } : {}),
      } });
      if (extra.hospedePagou) {
        await prisma.financialTransaction.create({ data: {
          reservationId: r.id, propertyId, type: "INCOME", category: "RESERVATION_INCOME",
          description: "Recebido", amount: extra.hospedePagou, isPaid: true, paidAt: new Date(),
        } });
      }
      return r;
    },

    async faxina(id, extra = {}) {
      await prisma.cleaning.create({ data: {
        id, propertyId: extra.propertyId ?? "casa", cleanerId: extra.cleanerId ?? "diarista",
        scheduledDate: new Date("2030-03-04T12:00:00Z"), status: "DONE", completedAt: new Date(),
      } });
      return prisma.financialTransaction.create({ data: {
        id: "faxina_" + id, propertyId: extra.propertyId ?? "casa", type: "EXPENSE", category: "CLEANING_COST",
        description: "Limpeza — sintética", amount: extra.valor ?? 120,
        dueDate: new Date("2030-03-04T12:00:00Z"), isPaid: false,
        payeeCleanerId: extra.cleanerId === null ? null : (extra.cleanerId ?? "diarista"),
      } });
    },

    async listar(qs = "") {
      const res = await repasses.GET(pedido("/api/repasses" + qs));
      return { res, body: await res.json() };
    },
    async pagar(corpo) {
      const res = await repasses.POST(pedido("/api/repasses", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async verExtrato(qs = "") {
      const res = await extrato.GET(pedido("/api/owners/statement" + qs));
      return { res, body: await res.json() };
    },
  };
}

/* ──────────────────── liberado x aguardando o hóspede ──────────────────── */

test("o repasse só fica liberado quando o hóspede quitou a reserva", async t => {
  const h = await harness(t);
  await h.reserva("quitada", "RQUIT111", { totalAmount: 1200, hospedePagou: 1200 });
  await h.reserva("meia", "RMEIA111", { totalAmount: 1200, hospedePagou: 600 });
  await h.reserva("zero", "RZERO111", { totalAmount: 1200 });

  const r = await h.listar("?tipo=proprietario&situacao=aberto");
  const porCode = Object.fromEntries(r.body.linhas.map(l => [l.code, l]));

  assert.equal(porCode.RQUIT111.liberado, true);
  assert.equal(porCode.RQUIT111.pendencia, null);
  assert.equal(porCode.RMEIA111.liberado, false);
  assert.match(porCode.RMEIA111.pendencia, /ainda deve/);
  assert.match(porCode.RMEIA111.pendencia, /600,00/);
  assert.equal(porCode.RZERO111.liberado, false);

  assert.equal(r.body.resumo.liberado, 800, "só o repasse da reserva quitada está liberado");
  assert.equal(r.body.resumo.aguardandoHospede, 1600);
  assert.equal(r.body.resumo.emAberto, 2400);
});

test("pagar repasse não liberado exige autorização, e fica escrito no lançamento", async t => {
  const h = await harness(t);
  await h.reserva("meia", "RMEIA111", { totalAmount: 1200, hospedePagou: 600 });

  const recusado = await h.pagar({ transactionIds: ["rep-meia"], method: "PIX" });
  assert.equal(recusado.res.status, 409);
  assert.match(recusado.body.error, /não estão liberados/);
  assert.equal((await h.prisma.financialTransaction.findUnique({ where: { id: "rep-meia" } })).isPaid, false);

  const autorizado = await h.pagar({ transactionIds: ["rep-meia"], method: "PIX", liberarSemRecebimento: true });
  assert.equal(autorizado.res.status, 200);
  assert.equal(autorizado.body.total, 800);

  const lancamento = await h.prisma.financialTransaction.findUnique({ where: { id: "rep-meia" } });
  assert.equal(lancamento.isPaid, true);
  assert.match(lancamento.description, /ADIANTAMENTO \(hóspede ainda não quitou\)/);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "financial" } });
  assert.match(trilha[0].summary, /liberado sem o recebimento do hóspede/);
  assert.equal(trilha[0].userName, "Synthetic Admin");
});

test("pagar em lote fecha o acerto do proprietário numa chamada", async t => {
  const h = await harness(t);
  await h.reserva("a", "RAAA1111", { totalAmount: 1200, hospedePagou: 1200 });
  await h.reserva("b", "RBBB2222", { totalAmount: 2200, hospedePagou: 2200, commission: 400, ownerAmount: 1600 });

  const r = await h.pagar({ transactionIds: ["rep-a", "rep-b"], method: "Transferência" });
  assert.equal(r.res.status, 200);
  assert.equal(r.body.pagos.length, 2);
  assert.equal(r.body.total, 2400);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "OWNER_REPASSE", isPaid: true } }), 2);
});

test("pagar duas vezes não paga duas vezes", async t => {
  const h = await harness(t);
  await h.reserva("a", "RAAA1111", { totalAmount: 1200, hospedePagou: 1200 });

  await h.pagar({ transactionIds: ["rep-a"], method: "PIX" });
  const segunda = await h.pagar({ transactionIds: ["rep-a"], method: "PIX" });
  assert.equal(segunda.body.pagos.length, 0);
  assert.equal(segunda.body.jaEstavamPagos.length, 1);
  assert.equal(segunda.body.total, 0);
});

test("lançamento que não é repasse não entra por esta porta", async t => {
  const h = await harness(t);
  const outro = await h.prisma.financialTransaction.create({ data: {
    id: "outro", propertyId: "casa", type: "EXPENSE", category: "MAINTENANCE",
    description: "Troca de chuveiro", amount: 300, isPaid: false,
  } });

  const r = await h.pagar({ transactionIds: [outro.id], method: "PIX" });
  assert.equal(r.res.status, 404);
  assert.equal((await h.prisma.financialTransaction.findUnique({ where: { id: "outro" } })).isPaid, false);
});

/* ──────────────────────── pagamento da diarista ────────────────────────── */

test("o pagamento da faxina já nasce liberado: a faxina foi feita", async t => {
  const h = await harness(t);
  await h.faxina("f1");

  const r = await h.listar("?tipo=diarista&situacao=aberto");
  assert.equal(r.body.linhas.length, 1);
  assert.equal(r.body.linhas[0].tipo, "diarista");
  assert.equal(r.body.linhas[0].beneficiario, "Synthetic Diarista");
  assert.equal(r.body.linhas[0].liberado, true);
  assert.equal(r.body.resumo.liberado, 120);

  const pago = await h.pagar({ transactionIds: ["faxina_f1"], method: "PIX" });
  assert.equal(pago.res.status, 200);
  assert.equal(pago.body.total, 120);
  assert.equal((await h.prisma.financialTransaction.findUnique({ where: { id: "faxina_f1" } })).isPaid, true);
});

test("faxina concluída sem diarista não tem a quem pagar, nem com autorização", async t => {
  const h = await harness(t);
  await h.faxina("f1", { cleanerId: null });

  const r = await h.listar("?tipo=diarista&situacao=aberto");
  assert.equal(r.body.linhas[0].liberado, false);
  assert.match(r.body.linhas[0].pendencia, /sem diarista designada/);

  const recusado = await h.pagar({ transactionIds: ["faxina_f1"], method: "PIX", liberarSemRecebimento: true });
  assert.equal(recusado.res.status, 422);
  assert.match(recusado.body.error, /sem beneficiário/i);
  assert.equal((await h.prisma.financialTransaction.findUnique({ where: { id: "faxina_f1" } })).isPaid, false);
});

test("o acerto é agrupado por beneficiário, com o liberado de cada um", async t => {
  const h = await harness(t);
  await h.reserva("a", "RAAA1111", { propertyId: "casa", totalAmount: 1200, hospedePagou: 1200 });
  await h.reserva("b", "RBBB2222", { propertyId: "villa", totalAmount: 1200, hospedePagou: 600 });

  const r = await h.listar("?tipo=proprietario&situacao=aberto");
  const grupos = Object.fromEntries(r.body.grupos.map(g => [g.beneficiario, g]));
  assert.equal(grupos["Synthetic Dono 1"].liberado, 800);
  assert.equal(grupos["Synthetic Dono 2"].liberado, 0);
  assert.equal(grupos["Synthetic Dono 2"].emAberto, 800);
  // Maior liberado primeiro: é o acerto que está esperando.
  assert.equal(r.body.grupos[0].beneficiario, "Synthetic Dono 1");
});

/* ───────────────────────── quem vê o quê ──────────────────────────────── */

test("o proprietário vê só os repasses dos imóveis dele, e nunca faxina", async t => {
  const h = await harness(t);
  await h.reserva("a", "RAAA1111", { propertyId: "casa", hospedePagou: 1200 });
  await h.reserva("b", "RBBB2222", { propertyId: "villa", hospedePagou: 1200 });
  await h.faxina("f1", { propertyId: "casa" });

  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1" });
  const r = await h.listar("");
  assert.equal(r.res.status, 200);
  assert.equal(r.body.linhas.length, 1, "um repasse só: o do imóvel dele");
  assert.equal(r.body.linhas[0].code, "RAAA1111");
  assert.equal(r.body.escopo.podePagar, false);

  assert.equal(r.body.linhas.some(linha => linha.tipo === "diarista"), false,
    "pagamento de faxina não é assunto do proprietário");

  // Pedir o tipo diarista de propósito não abre nada: para o proprietário o
  // filtro é ignorado e ele continua vendo só os repasses dele.
  const tentativa = await h.listar("?tipo=diarista");
  assert.equal(tentativa.body.linhas.some(linha => linha.tipo === "diarista"), false);
  assert.deepEqual(tentativa.body.linhas.map(linha => linha.code), ["RAAA1111"]);
});

test("equipe vê os repasses mas não paga; proprietário também não", async t => {
  const h = await harness(t);
  await h.reserva("a", "RAAA1111", { hospedePagou: 1200 });

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  const lista = await h.listar("?situacao=aberto");
  assert.equal(lista.res.status, 200);
  assert.equal(lista.body.linhas.length, 1);
  assert.equal(lista.body.escopo.podePagar, false);
  assert.equal((await h.pagar({ transactionIds: ["rep-a"], method: "PIX" })).res.status, 403);

  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1" });
  assert.equal((await h.pagar({ transactionIds: ["rep-a"], method: "PIX" })).res.status, 403);

  assert.equal((await h.prisma.financialTransaction.findUnique({ where: { id: "rep-a" } })).isPaid, false);
});

/* ───────────────────── extrato do proprietário ───────────────────────── */

test("o extrato soma as reservas cujo check-out caiu no período", async t => {
  const h = await harness(t);
  // Dentro do período (check-out em março).
  await h.reserva("dentro", "RDENTRO1", { checkIn: "2030-02-27T12:00:00Z", checkOut: "2030-03-02T12:00:00Z", hospedePagou: 1200 });
  // Fora: saiu em abril.
  await h.reserva("fora", "RFORA111", { checkIn: "2030-04-01T12:00:00Z", checkOut: "2030-04-04T12:00:00Z" });
  // Cancelada não entra.
  await h.reserva("cancelada", "RCANC111", { checkOut: "2030-03-10T12:00:00Z", status: "CANCELLED" });

  const r = await h.verExtrato("?proprietario=dono1&de=2030-03-01&ate=2030-03-31");
  assert.equal(r.res.status, 200);
  assert.equal(r.body.totais.reservas, 1);
  assert.equal(r.body.reservas[0].code, "RDENTRO1");
  assert.match(r.body.periodo.criterio, /CHECK-OUT/);
  assert.equal(r.body.totais.bruto, 1200);
  assert.equal(r.body.totais.comissao, 200);
  assert.equal(r.body.totais.devidoAoProprietario, 800);
  assert.equal(r.body.totais.recebidoDosHospedes, 1200);
});

test("o extrato mostra o que o hóspede ainda deve em cada reserva", async t => {
  const h = await harness(t);
  await h.reserva("meia", "RMEIA111", { checkOut: "2030-03-02T12:00:00Z", totalAmount: 1200, hospedePagou: 500 });

  const r = await h.verExtrato("?proprietario=dono1&de=2030-03-01&ate=2030-03-31");
  assert.equal(r.body.reservas[0].hospedePagou, 500);
  assert.equal(r.body.reservas[0].hospedeFalta, 700);
});

test("quando o devido e o repasse lançado não batem, o extrato mostra a diferença", async t => {
  const h = await harness(t);
  await h.reserva("a", "RAAA1111", { checkOut: "2030-03-02T12:00:00Z", ownerAmount: 800, hospedePagou: 1200 });
  // Alguém mexeu no valor do repasse depois de lançado.
  await h.prisma.financialTransaction.update({ where: { id: "rep-a" }, data: { amount: 500 } });

  const r = await h.verExtrato("?proprietario=dono1&de=2030-03-01&ate=2030-03-31");
  assert.equal(r.body.totais.devidoAoProprietario, 800);
  assert.equal(r.body.totais.repasseAberto, 500);
  assert.equal(r.body.divergencia, 300, "a diferença aparece em vez de ser reconciliada em silêncio");
});

test("o extrato lista as despesas do imóvel no período", async t => {
  const h = await harness(t);
  await h.faxina("f1", { propertyId: "casa", valor: 120 });
  await h.prisma.financialTransaction.create({ data: {
    propertyId: "casa", type: "EXPENSE", category: "MAINTENANCE", description: "Troca de chuveiro",
    amount: 300, dueDate: new Date("2030-03-15T12:00:00Z"), isPaid: true, paidAt: new Date("2030-03-16T12:00:00Z"),
  } });
  // Fora do período.
  await h.prisma.financialTransaction.create({ data: {
    propertyId: "casa", type: "EXPENSE", category: "SUPPLIES", description: "Lençóis",
    amount: 200, dueDate: new Date("2030-06-01T12:00:00Z"), isPaid: false,
  } });

  const r = await h.verExtrato("?proprietario=dono1&de=2030-03-01&ate=2030-03-31");
  assert.equal(r.body.despesas.length, 2, "a faxina e a manutenção de março");
  assert.equal(r.body.totais.despesas, 420);
});

test("proprietário só abre o próprio extrato", async t => {
  const h = await harness(t);
  await h.reserva("a", "RAAA1111", { propertyId: "casa", checkOut: "2030-03-02T12:00:00Z" });
  await h.reserva("b", "RBBB2222", { propertyId: "villa", checkOut: "2030-03-02T12:00:00Z" });

  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1" });

  // Sem pedir ninguém: vê o dele.
  const proprio = await h.verExtrato("?de=2030-03-01&ate=2030-03-31");
  assert.equal(proprio.res.status, 200);
  assert.equal(proprio.body.proprietario.id, "dono1");
  assert.equal(proprio.body.reservas.length, 1);
  assert.equal(proprio.body.reservas[0].code, "RAAA1111");

  // Pedindo o do vizinho: recusado.
  const alheio = await h.verExtrato("?proprietario=dono2&de=2030-03-01&ate=2030-03-31");
  assert.equal(alheio.res.status, 403);
});

test("extrato pede proprietário válido e período coerente", async t => {
  const h = await harness(t);

  assert.equal((await h.verExtrato("?de=2030-03-01&ate=2030-03-31")).res.status, 400, "administração escolhe o proprietário");
  assert.equal((await h.verExtrato("?proprietario=equipe")).res.status, 404, "só quem é OWNER tem extrato");
  assert.equal((await h.verExtrato("?proprietario=dono1&de=2030-03-31&ate=2030-03-01")).res.status, 400, "data invertida");

  const vazio = await h.verExtrato("?proprietario=dono2&de=2030-03-01&ate=2030-03-31");
  assert.equal(vazio.res.status, 200);
  assert.equal(vazio.body.totais.bruto, 0);
});

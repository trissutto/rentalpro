/**
 * Arquivamento e exclusão definitiva de imóvel.
 *
 * O imóvel que sai da carteira pode ser removido, mas nunca às custas do
 * histórico: reserva, limpeza ou lançamento financeiro travam a exclusão.
 * Banco sintético, nenhum dado real.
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
  await prisma.user.create({ data: { id: "admin", name: "Synthetic Admin", email: "admin@example.test", password: "not-a-password", role: "ADMIN" } });
  await prisma.user.create({ data: { id: "staff", name: "Synthetic Staff", email: "staff@example.test", password: "not-a-password", role: "TEAM" } });
  await prisma.property.create({ data: { id: "property", name: "Casa Sintética", slug: "sintetica", address: "Rua Sintética",
    city: "Synthetic", state: "SP", basePrice: 500, cleaningFee: 100, ownerId: "admin", active: false } });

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
      module, exports: module.exports, Buffer, Date, URL, Intl, Math, JSON, Number, Object, Array, String, Boolean, Error, Promise,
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
    new vm.Script(compiled, { filename: rel }).runInContext(context);
    return module.exports;
  }

  const route = load("src/app/api/properties/[id]/route.ts");
  return {
    prisma, state,
    as(user) { state.user = user; },
    async remove(query = "") {
      const response = await route.DELETE(
        new NextRequest("https://local.example.test/api/properties/property" + query, { method: "DELETE" }),
        { params: { id: "property" } });
      return { response, body: await response.json() };
    },
    async fillCadastro() {
      await prisma.item.create({ data: { id: "item", name: "Toalha", category: "Enxoval" } });
      await prisma.room.create({ data: { id: "room", propertyId: "property", name: "Suíte", type: "Quarto" } });
      await prisma.propertyItem.create({ data: { id: "pitem", propertyId: "property", itemId: "item", roomId: "room", quantity: 2 } });
      await prisma.dateBlock.create({ data: { id: "block", propertyId: "property", startDate: new Date("2030-01-01"), endDate: new Date("2030-01-05") } });
      await prisma.pricingRule.create({ data: { id: "rule", propertyId: "property", name: "Alta temporada", type: "SEASON", value: 1.5 } });
    },
  };
}

test("exclusão definitiva exige o imóvel arquivado antes", async t => {
  const h = await harness(t);
  await h.prisma.property.update({ where: { id: "property" }, data: { active: true } });
  const attempt = await h.remove("?purge=1");
  assert.equal(attempt.response.status, 409);
  assert.match(attempt.body.error, /Desative o imóvel/);
  assert.equal(await h.prisma.property.count(), 1, "o imóvel continua lá");
});

test("DELETE sem purge apenas arquiva", async t => {
  const h = await harness(t);
  await h.prisma.property.update({ where: { id: "property" }, data: { active: true } });
  const archived = await h.remove();
  assert.equal(archived.response.status, 200);
  assert.equal(archived.body.archived, true);
  assert.equal((await h.prisma.property.findUniqueOrThrow({ where: { id: "property" } })).active, false);
});

test("imóvel com histórico não é excluído e continua arquivado", async t => {
  const h = await harness(t);
  await h.prisma.reservation.create({ data: { id: "r1", code: "RSYNT1", propertyId: "property", guestName: "Synthetic Guest",
    checkIn: new Date("2030-02-01"), checkOut: new Date("2030-02-03"), nights: 3, totalAmount: 1500 } });
  const attempt = await h.remove("?purge=1");
  assert.equal(attempt.response.status, 409);
  assert.match(attempt.body.error, /histórico/);
  assert.equal(attempt.body.history.reservations, 1);
  assert.equal(attempt.body.archived, true);
  assert.equal(await h.prisma.property.count(), 1);
  assert.equal(await h.prisma.reservation.count(), 1, "a reserva do histórico fica intacta");
});

test("lançamento financeiro sozinho já trava a exclusão", async t => {
  const h = await harness(t);
  await h.prisma.financialTransaction.create({ data: { id: "ft", propertyId: "property", type: "EXPENSE",
    category: "MAINTENANCE", description: "Troca de chuveiro", amount: 250 } });
  const attempt = await h.remove("?purge=1");
  assert.equal(attempt.response.status, 409);
  assert.equal(attempt.body.history.transactions, 1);
  assert.equal(await h.prisma.property.count(), 1);
});

test("imóvel arquivado e sem histórico sai junto com os cadastros dele", async t => {
  const h = await harness(t);
  await h.fillCadastro();
  const purged = await h.remove("?purge=1");
  assert.equal(purged.response.status, 200);
  assert.equal(purged.body.purged, true);
  assert.equal(await h.prisma.property.count(), 0);
  assert.equal(await h.prisma.room.count(), 0);
  assert.equal(await h.prisma.propertyItem.count(), 0);
  assert.equal(await h.prisma.dateBlock.count(), 0);
  assert.equal(await h.prisma.pricingRule.count(), 0);
  // O catálogo de itens é compartilhado entre imóveis e não é apagado.
  assert.equal(await h.prisma.item.count(), 1);
});

test("somente administrador exclui ou arquiva imóvel", async t => {
  const h = await harness(t);
  h.as({ id: "staff", role: "TEAM", name: "Synthetic Staff", email: "staff@example.test" });
  assert.equal((await h.remove("?purge=1")).response.status, 403);
  assert.equal((await h.remove()).response.status, 403);
  assert.equal(await h.prisma.property.count(), 1);
});

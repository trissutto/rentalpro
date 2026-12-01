/**
 * Rota de recuperação de acesso de administrador.
 *
 * É uma porta de emergência: precisa do segredo de cron E da conta estar
 * pré-designada em ADMIN_RECOVERY_EMAIL. Estes testes guardam exatamente o
 * que ela NÃO pode fazer — promover outra conta, funcionar sem o segredo ou
 * funcionar com a porta fechada.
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
const SEGREDO = "segredo-sintetico-do-teste";
const CONTA = "dono@example.test";

async function harness(t, env = {}) {
  const db = await createTestDatabase();
  t.after(db.cleanup);
  const { prisma } = db;
  await prisma.user.create({ data: { id: "dono", name: "Synthetic Dono", email: CONTA, password: "not-a-password", role: "OWNER" } });
  await prisma.user.create({ data: { id: "outro", name: "Synthetic Outro", email: "outro@example.test", password: "not-a-password", role: "TEAM" } });

  const ambiente = { ADMIN_RECOVERY_SECRET: SEGREDO, ADMIN_RECOVERY_EMAIL: CONTA, DATABASE_URL: "file:" + db.databasePath, ...env };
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
      process: { cwd: () => root, env: ambiente },
      require(name) {
        if (name === "./prisma" || name === "@/lib/prisma") return { prisma };
        if (name === "node:crypto") return require("node:crypto");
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

  const route = load("src/app/api/admin/recover-admin/route.ts");
  return {
    prisma, route,
    async recuperar({ secret = SEGREDO, via = "header", ip = "203.0.113.7" } = {}) {
      const cabecalhos = { "x-forwarded-for": ip };
      if (secret !== null) {
        if (via === "header") cabecalhos["x-admin-recovery-secret"] = secret;
        if (via === "bearer") cabecalhos.authorization = "Bearer " + secret;
      }
      const urlBase = "https://local.example.test/api/admin/recover-admin";
      // via "query" prova que a URL nao serve mais para passar o segredo.
      const url = via === "query" && secret !== null ? urlBase + "?secret=" + encodeURIComponent(secret) : urlBase;
      const response = await route.POST(new NextRequest(url, { method: "POST", headers: cabecalhos }));
      return { response, body: await response.json() };
    },
    papel(id) { return prisma.user.findUniqueOrThrow({ where: { id } }).then(u => ({ role: u.role, active: u.active })); },
  };
}

test("devolve o perfil de administrador da conta designada", async t => {
  const h = await harness(t);
  const feito = await h.recuperar();
  assert.equal(feito.response.status, 200);
  assert.equal(feito.body.changed, true);
  assert.equal(feito.body.anterior.role, "OWNER");
  assert.deepEqual(await h.papel("dono"), { role: "ADMIN", active: true });
  // A recuperação fica registrada no sistema.
  const aviso = await h.prisma.notification.findFirstOrThrow({ where: { type: "ADMIN_RECOVERY" } });
  assert.match(aviso.message, /Synthetic Dono/);
  const registro = JSON.parse(aviso.data);
  assert.equal(registro.ip, "203.0.113.7", "o registro guarda de onde veio");
  assert.equal(registro.anterior.role, "OWNER");
  assert.ok(registro.em, "e quando foi");
});

test("reativa a conta desativada junto com o perfil", async t => {
  const h = await harness(t);
  await h.prisma.user.update({ where: { id: "dono" }, data: { active: false } });
  assert.equal((await h.recuperar()).response.status, 200);
  assert.deepEqual(await h.papel("dono"), { role: "ADMIN", active: true });
});

test("repetir não altera nada depois da conta já estar em ordem", async t => {
  const h = await harness(t);
  await h.recuperar();
  const denovo = await h.recuperar();
  assert.equal(denovo.response.status, 200);
  assert.equal(denovo.body.changed, false);
  assert.equal(await h.prisma.notification.count({ where: { type: "ADMIN_RECOVERY" } }), 1, "não registra recuperação que não aconteceu");
});

test("não funciona sem o segredo, nem com segredo errado", async t => {
  const h = await harness(t);
  assert.equal((await h.recuperar({ secret: null })).response.status, 401);
  assert.equal((await h.recuperar({ secret: "chute" })).response.status, 401);
  assert.deepEqual(await h.papel("dono"), { role: "OWNER", active: true });
});

test("aceita o segredo também como Bearer", async t => {
  const h = await harness(t);
  assert.equal((await h.recuperar({ via: "bearer" })).response.status, 200);
  assert.deepEqual(await h.papel("dono"), { role: "ADMIN", active: true });
});

test("o segredo na URL não vale — query string sobrevive em log e histórico", async t => {
  const h = await harness(t);
  const pelaUrl = await h.recuperar({ via: "query" });
  assert.equal(pelaUrl.response.status, 401);
  assert.deepEqual(await h.papel("dono"), { role: "OWNER", active: true });
});

test("não aceita o segredo de cron: esta porta tem segredo próprio", async t => {
  const h = await harness(t, { CRON_SECRET: "segredo-do-cron" });
  const comOutro = await h.recuperar({ secret: "segredo-do-cron" });
  assert.equal(comOutro.response.status, 401);
  assert.deepEqual(await h.papel("dono"), { role: "OWNER", active: true });
});

test("fica desativada enquanto faltar qualquer uma das duas variáveis", async t => {
  const semEmail = await harness(t, { ADMIN_RECOVERY_EMAIL: "" });
  const tentativa = await semEmail.recuperar();
  assert.equal(tentativa.response.status, 503);
  assert.match(tentativa.body.error, /ADMIN_RECOVERY_EMAIL/);
  assert.deepEqual(await semEmail.papel("dono"), { role: "OWNER", active: true });

  const semSegredo = await harness(t, { ADMIN_RECOVERY_SECRET: "" });
  assert.equal((await semSegredo.recuperar()).response.status, 503);
  assert.deepEqual(await semSegredo.papel("dono"), { role: "OWNER", active: true });
});

test("tentativa repetida com segredo errado é travada por IP", async t => {
  const h = await harness(t);
  const ip = "198.51.100.42";
  for (let i = 0; i < 5; i++) {
    assert.equal((await h.recuperar({ secret: "chute", ip })).response.status, 401);
  }
  const travado = await h.recuperar({ secret: "chute", ip });
  assert.equal(travado.response.status, 429);
  // Travado é travado: nem com o segredo certo passa antes de esperar.
  assert.equal((await h.recuperar({ ip })).response.status, 429);
  assert.deepEqual(await h.papel("dono"), { role: "OWNER", active: true });
  // Outro IP não herda o bloqueio.
  assert.equal((await h.recuperar({ ip: "198.51.100.43" })).response.status, 200);
});

test("só toca na conta designada — nenhuma outra é promovida", async t => {
  const h = await harness(t);
  await h.recuperar();
  assert.deepEqual(await h.papel("outro"), { role: "TEAM", active: true });
  // Mesmo apontando para outra conta, só a designada no ambiente é afetada.
  const h2 = await harness(t, { ADMIN_RECOVERY_EMAIL: "outro@example.test" });
  await h2.recuperar();
  assert.deepEqual(await h2.papel("outro"), { role: "ADMIN", active: true });
  assert.deepEqual(await h2.papel("dono"), { role: "OWNER", active: true });
});

test("sem conta correspondente, nao inventa usuario", async t => {
  const h = await harness(t, { ADMIN_RECOVERY_EMAIL: "ninguem@example.test" });
  const tentativa = await h.recuperar();
  assert.equal(tentativa.response.status, 404);
  assert.equal(await h.prisma.user.count(), 2);
});

test("GET nao recupera nada", async t => {
  const h = await harness(t);
  const response = await h.route.GET();
  assert.equal(response.status, 405);
  assert.deepEqual(await h.papel("dono"), { role: "OWNER", active: true });
});

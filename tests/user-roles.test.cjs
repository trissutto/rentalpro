/**
 * Perfis de acesso.
 *
 * Em 01/12/2026 um administrador trocou o próprio perfil para proprietário e
 * perdeu a tela de Usuários — justamente a tela que permitiria desfazer. A
 * conta ficou dependendo de outro administrador para voltar. O DELETE já
 * protegia contra desativar a própria conta; faltava a mesma proteção aqui.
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
  await prisma.user.create({ data: { id: "chefe", name: "Synthetic Chefe", email: "chefe@example.test", password: "not-a-password", role: "ADMIN" } });
  await prisma.user.create({ data: { id: "colega", name: "Synthetic Colega", email: "colega@example.test", password: "not-a-password", role: "ADMIN" } });
  await prisma.user.create({ data: { id: "equipe", name: "Synthetic Equipe", email: "equipe@example.test", password: "not-a-password", role: "TEAM" } });

  const state = { user: { id: "chefe", role: "ADMIN", name: "Synthetic Chefe", email: "chefe@example.test" } };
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
        if (name === "@/lib/auth" || name === "./auth") {
          return { getAuthUser: async () => state.user, hashPassword: async value => "hash:" + value };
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

  const route = load("src/app/api/auth/users/[id]/route.ts");
  return {
    prisma, state,
    as(user) { state.user = user; },
    async edit(id, body) {
      const response = await route.PUT(
        new NextRequest("https://local.example.test/api/auth/users/" + id, {
          method: "PUT", body: JSON.stringify(body), headers: { "Content-Type": "application/json" },
        }), { params: { id } });
      return { response, body: await response.json() };
    },
    async deactivate(id) {
      const response = await route.DELETE(
        new NextRequest("https://local.example.test/api/auth/users/" + id, { method: "DELETE" }), { params: { id } });
      return { response, body: await response.json() };
    },
    papel(id) { return this.prisma.user.findUniqueOrThrow({ where: { id } }).then(u => u.role); },
  };
}

test("administrador não troca o próprio perfil de acesso", async t => {
  const h = await harness(t);
  const tentativa = await h.edit("chefe", { name: "Synthetic Chefe", role: "OWNER" });
  assert.equal(tentativa.response.status, 400);
  assert.match(tentativa.body.error, /proprio perfil|próprio perfil/);
  assert.equal(await h.papel("chefe"), "ADMIN", "o perfil continua o mesmo");
});

test("administrador ainda edita os próprios dados, sem mexer no perfil", async t => {
  const h = await harness(t);
  const salvo = await h.edit("chefe", { name: "Synthetic Chefe Renomeado", phone: "11900000000", role: "ADMIN" });
  assert.equal(salvo.response.status, 200);
  assert.equal(salvo.body.user.name, "Synthetic Chefe Renomeado");
  assert.equal(await h.papel("chefe"), "ADMIN");
});

test("outro administrador consegue devolver o perfil de quem se rebaixou", async t => {
  const h = await harness(t);
  // O colega rebaixa o chefe (cenário real: quem se rebaixou pede socorro).
  await h.prisma.user.update({ where: { id: "chefe" }, data: { role: "OWNER" } });
  h.as({ id: "colega", role: "ADMIN", name: "Synthetic Colega", email: "colega@example.test" });
  const devolvido = await h.edit("chefe", { name: "Synthetic Chefe", role: "ADMIN" });
  assert.equal(devolvido.response.status, 200);
  assert.equal(await h.papel("chefe"), "ADMIN");
});

test("administrador não desativa a própria conta", async t => {
  const h = await harness(t);
  const tentativa = await h.deactivate("chefe");
  assert.equal(tentativa.response.status, 400);
  assert.equal((await h.prisma.user.findUniqueOrThrow({ where: { id: "chefe" } })).active, true);
});

test("quem não é administrador não edita perfil nenhum", async t => {
  const h = await harness(t);
  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe", email: "equipe@example.test" });
  assert.equal((await h.edit("equipe", { name: "Synthetic Equipe", role: "ADMIN" })).response.status, 403);
  assert.equal((await h.edit("chefe", { name: "Qualquer", role: "TEAM" })).response.status, 403);
  assert.equal(await h.papel("equipe"), "TEAM");
});

/**
 * Recuperação de acesso de administrador na subida do sistema.
 *
 * A porta é a variável de ambiente ADMIN_RECOVERY_EMAIL. Não existe rota HTTP:
 * quem mexe nas variáveis do servidor já controla o deploy, então a variável é
 * a autenticação e não sobra endpoint aberto para atacar. Estes testes guardam
 * o que a recuperação NÃO pode fazer — agir sem a variável, tocar em outra
 * conta ou inventar usuário.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { createTestDatabase } = require("./helpers/reservation-db.cjs");

const root = path.resolve(__dirname, "..");
const CONTA = "dono@example.test";

/** Carrega o módulo com um process.env controlado pelo teste. */
function carregar(env) {
  const arquivo = "src/lib/admin-recovery.ts";
  const compilado = ts.transpileModule(fs.readFileSync(path.join(root, arquivo), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  const module = { exports: {} };
  const avisos = [];
  const context = vm.createContext({
    module, exports: module.exports, Date, JSON, Error, Promise, Object, String,
    console: { warn: (...args) => avisos.push(args.join(" ")), error: (...args) => avisos.push(args.join(" ")), log() {} },
    process: { env },
    require(name) { throw new Error("Unexpected import: " + name); },
  });
  new vm.Script(compilado, { filename: arquivo }).runInContext(context);
  return { recuperarAdmin: module.exports.recuperarAdmin, avisos };
}

async function harness(t) {
  const db = await createTestDatabase();
  t.after(db.cleanup);
  const { prisma } = db;
  await prisma.user.create({ data: { id: "dono", name: "Synthetic Dono", email: CONTA, password: "not-a-password", role: "OWNER" } });
  await prisma.user.create({ data: { id: "outro", name: "Synthetic Outro", email: "outro@example.test", password: "not-a-password", role: "TEAM" } });
  return {
    prisma,
    async subir(env = { ADMIN_RECOVERY_EMAIL: CONTA }) {
      const { recuperarAdmin, avisos } = carregar(env);
      await recuperarAdmin(prisma);
      return avisos;
    },
    estado(id) { return prisma.user.findUniqueOrThrow({ where: { id } }).then(u => ({ role: u.role, active: u.active })); },
  };
}

test("devolve o perfil de administrador da conta designada", async t => {
  const h = await harness(t);
  await h.subir();
  assert.deepEqual(await h.estado("dono"), { role: "ADMIN", active: true });
  const aviso = await h.prisma.notification.findFirstOrThrow({ where: { type: "ADMIN_RECOVERY" } });
  assert.match(aviso.message, /Synthetic Dono/);
  const registro = JSON.parse(aviso.data);
  assert.equal(registro.anterior.role, "OWNER", "o registro guarda o perfil anterior");
  assert.ok(registro.em, "e quando foi");
});

test("reativa a conta desativada junto com o perfil", async t => {
  const h = await harness(t);
  await h.prisma.user.update({ where: { id: "dono" }, data: { active: false, role: "ADMIN" } });
  await h.subir();
  assert.deepEqual(await h.estado("dono"), { role: "ADMIN", active: true });
});

test("sem a variável, a subida não toca em ninguém", async t => {
  const h = await harness(t);
  await h.subir({});
  await h.subir({ ADMIN_RECOVERY_EMAIL: "   " });
  assert.deepEqual(await h.estado("dono"), { role: "OWNER", active: true });
  assert.equal(await h.prisma.notification.count(), 0);
});

test("só toca na conta designada — nenhuma outra é promovida", async t => {
  const h = await harness(t);
  await h.subir();
  assert.deepEqual(await h.estado("outro"), { role: "TEAM", active: true });
});

test("variável esquecida ligada avisa no log, sem registrar recuperação de novo", async t => {
  const h = await harness(t);
  await h.subir();
  const avisos = await h.subir();
  assert.deepEqual(await h.estado("dono"), { role: "ADMIN", active: true });
  assert.equal(await h.prisma.notification.count({ where: { type: "ADMIN_RECOVERY" } }), 1,
    "não registra recuperação que não aconteceu");
  assert.ok(avisos.some(linha => linha.includes("Remova a variável")), "o log cobra a remoção da variável");
});

test("e-mail que não existe não cria usuário nenhum", async t => {
  const h = await harness(t);
  const avisos = await h.subir({ ADMIN_RECOVERY_EMAIL: "ninguem@example.test" });
  assert.equal(await h.prisma.user.count(), 2);
  assert.ok(avisos.some(linha => linha.includes("não corresponde")));
});

test("o e-mail não diferencia maiúsculas", async t => {
  const h = await harness(t);
  await h.subir({ ADMIN_RECOVERY_EMAIL: "  Dono@Example.Test  " });
  assert.deepEqual(await h.estado("dono"), { role: "ADMIN", active: true });
});

test("falha na recuperação não derruba a subida do sistema", async t => {
  const h = await harness(t);
  const quebrado = {
    user: { findUnique: async () => { throw new Error("banco indisponível"); } },
  };
  const { recuperarAdmin, avisos } = carregar({ ADMIN_RECOVERY_EMAIL: CONTA });
  await recuperarAdmin(quebrado);
  assert.ok(avisos.some(linha => linha.includes("falhou")), "o erro é registrado");
  assert.deepEqual(await h.estado("dono"), { role: "OWNER", active: true });
});

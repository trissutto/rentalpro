/**
 * Facilidades da retaguarda, lote 1.
 *
 * Busca de reservas no servidor, avisos internos e taxa de comissão em massa.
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
  await prisma.user.create({ data: { id: "admin", name: "Synthetic Admin", email: "admin@example.test", password: "x", role: "ADMIN" } });
  await prisma.user.create({ data: { id: "equipe", name: "Synthetic Equipe", email: "equipe@example.test", password: "x", role: "TEAM" } });
  await prisma.user.create({ data: { id: "dono1", name: "Synthetic Dono 1", email: "d1@example.test", password: "x", role: "OWNER" } });
  await prisma.user.create({ data: { id: "dono2", name: "Synthetic Dono 2", email: "d2@example.test", password: "x", role: "OWNER" } });

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 100, commissionRate: 0, ownerId: "dono1" } });
  await prisma.property.create({ data: { id: "villa", name: "Villa Mare", slug: "villa", address: "Rua B", city: "Itanhaem", state: "SP", basePrice: 800, cleaningFee: 200, commissionRate: 10, ownerId: "dono2" } });
  await prisma.property.create({ data: { id: "suite", name: "Suite Naxos", slug: "naxos", address: "Rua C", city: "Itanhaem", state: "SP", basePrice: 300, cleaningFee: 50, commissionRate: 0, ownerId: "dono1", active: false } });

  const reserva = (id, code, nome, propertyId, extra = {}) => prisma.reservation.create({ data: {
    id, code, propertyId, guestName: nome, guestEmail: nome.toLowerCase().replace(/ /g, ".") + "@example.test",
    guestPhone: "1199999" + id.slice(-4), checkIn: new Date("2030-03-01"), checkOut: new Date("2030-03-04"),
    nights: 4, totalAmount: 2000, ...extra,
  } });
  await reserva("r001", "RAAA1111", "Joana Pereira", "casa");
  await reserva("r002", "RBBB2222", "Carlos Souza", "villa", { paymentStatus: "PAID" });
  await reserva("r003", "RCCC3333", "Joana Ribeiro", "suite", { collaboratorId: "equipe" });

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
      module, exports: module.exports, Buffer, Date, URL, Intl, Math, JSON, Number, Set, Map, Object, Array, String, Boolean, Error, Promise,
      console: { error() {}, warn() {}, log() {} },
      process: { cwd: () => root, env: { DATABASE_URL: "file:" + db.databasePath } },
      require(name) {
        if (name === "./prisma" || name === "@/lib/prisma") return { prisma };
        if (name === "@/lib/auth" || name === "./auth") return { getAuthUser: async () => state.user };
        if (name === "@/lib/whatsapp") return { notifyNewReservation: async () => {}, notifyCleanerTask: async () => {} };
        if (name === "@/lib/guest-access" || name === "./guest-access") {
          return { createGuestAccess: r => ({ accessToken: "t-" + r.code, accessExpiresAt: "2099-01-01T00:00:00Z" }),
            PRIVATE_GUEST_HEADERS: { "Cache-Control": "private, no-store" } };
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

  const reservas = load("src/app/api/reservations/route.ts");
  const avisos = load("src/app/api/notifications/route.ts");
  const comissao = load("src/app/api/properties/commission-rate/route.ts");
  const pedido = (url, body, metodo = "GET") => new NextRequest("https://local.example.test" + url, {
    method: metodo, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  });

  return {
    prisma,
    as(user) { state.user = user; },
    async buscar(qs = "") {
      const res = await reservas.GET(pedido("/api/reservations" + qs));
      return { res, body: await res.json() };
    },
    async listarAvisos(qs = "") {
      const res = await avisos.GET(pedido("/api/notifications" + qs));
      return { res, body: await res.json() };
    },
    async marcarAvisos(corpo) {
      const res = await avisos.POST(pedido("/api/notifications", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async aplicarComissao(corpo) {
      const res = await comissao.POST(pedido("/api/properties/commission-rate", corpo, "POST"));
      return { res, body: await res.json() };
    },
  };
}

const codigos = corpo => corpo.reservations.map(r => r.code).sort();

test("busca varre o banco, não só a página carregada", async t => {
  const h = await harness(t);
  // limit=1 simula a lista paginada: antes, procurar fora da página não achava nada.
  const porNome = await h.buscar("?q=Carlos&limit=1");
  assert.equal(porNome.body.total, 1);
  assert.deepEqual(codigos(porNome.body), ["RBBB2222"]);

  const porCodigo = await h.buscar("?q=RCCC3333");
  assert.deepEqual(codigos(porCodigo.body), ["RCCC3333"]);

  const porImovel = await h.buscar("?q=Villa");
  assert.deepEqual(codigos(porImovel.body), ["RBBB2222"]);

  const porEmail = await h.buscar("?q=joana.pereira@example.test");
  assert.deepEqual(codigos(porEmail.body), ["RAAA1111"]);

  // Parcial que casa com duas hóspedes diferentes traz as duas.
  const parcial = await h.buscar("?q=Joana");
  assert.deepEqual(codigos(parcial.body), ["RAAA1111", "RCCC3333"]);

  const semResultado = await h.buscar("?q=ninguem-com-esse-nome");
  assert.equal(semResultado.body.total, 0);
});

test("a busca não atravessa o recorte do proprietário", async t => {
  const h = await harness(t);
  h.as({ id: "dono2", role: "OWNER", name: "Synthetic Dono 2", email: "d2@example.test" });
  // "Joana" só existe em imóveis do outro proprietário.
  const alheio = await h.buscar("?q=Joana");
  assert.equal(alheio.body.total, 0);
  const proprio = await h.buscar("?q=Carlos");
  assert.deepEqual(codigos(proprio.body), ["RBBB2222"]);
});

test("filtros de pagamento e de colaborador combinam com a busca", async t => {
  const h = await harness(t);
  assert.deepEqual(codigos((await h.buscar("?paymentStatus=PAID")).body), ["RBBB2222"]);
  assert.deepEqual(codigos((await h.buscar("?collaboratorId=equipe")).body), ["RCCC3333"]);
  assert.deepEqual(codigos((await h.buscar("?collaboratorId=none")).body), ["RAAA1111", "RBBB2222"]);
  // Busca mais filtro é interseção, não união.
  assert.equal((await h.buscar("?q=Joana&paymentStatus=PAID")).body.total, 0);
});

test("avisos são listados, contados e marcados como lidos", async t => {
  const h = await harness(t);
  await h.prisma.notification.create({ data: { id: "n1", type: "PAYMENT_REVIEW", title: "Pagamento requer conferência", message: "Reserva RAAA1111" } });
  await h.prisma.notification.create({ data: { id: "n2", type: "ADMIN_RECOVERY", title: "Acesso recuperado", message: "Conta sintética" } });

  const tudo = await h.listarAvisos();
  assert.equal(tudo.body.avisos.length, 2);
  assert.equal(tudo.body.naoLidos, 2);

  const umLido = await h.marcarAvisos({ ids: ["n1"] });
  assert.equal(umLido.body.marcados, 1);
  assert.equal((await h.listarAvisos()).body.naoLidos, 1);
  assert.equal((await h.listarAvisos("?naoLidos=1")).body.avisos.length, 1);

  const resto = await h.marcarAvisos({ todos: true });
  assert.equal(resto.body.marcados, 1);
  assert.equal((await h.listarAvisos()).body.naoLidos, 0);
  // Marcar de novo não reconta o que já estava lido.
  assert.equal((await h.marcarAvisos({ todos: true })).body.marcados, 0);
});

test("aviso de segurança é só do administrador, na leitura e na baixa", async t => {
  const h = await harness(t);
  await h.prisma.notification.create({ data: { id: "op1", type: "PAYMENT_REVIEW", title: "Pagamento requer conferência", message: "Reserva RAAA1111", data: JSON.stringify({ reservationId: "r001" }) } });
  await h.prisma.notification.create({ data: { id: "seg1", type: "ADMIN_RECOVERY", title: "Acesso recuperado", message: "Conta sintética", data: JSON.stringify({ ip: "203.0.113.9", anterior: { role: "OWNER" } }) } });

  // Administrador vê os dois.
  const comoAdmin = await h.listarAvisos();
  assert.equal(comoAdmin.body.avisos.length, 2);
  assert.equal(comoAdmin.body.naoLidos, 2);

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe", email: "equipe@example.test" });
  const comoEquipe = await h.listarAvisos();
  assert.deepEqual(comoEquipe.body.avisos.map(a => a.id), ["op1"], "o aviso de segurança não aparece para a equipe");
  assert.equal(comoEquipe.body.naoLidos, 1, "nem entra na contagem");

  // Adivinhar o id não serve para apagar o rastro.
  const tentativa = await h.marcarAvisos({ ids: ["seg1"] });
  assert.equal(tentativa.body.marcados, 0);
  assert.equal((await h.prisma.notification.findUniqueOrThrow({ where: { id: "seg1" } })).readAt, null);

  // Nem "marcar todos".
  await h.marcarAvisos({ todos: true });
  assert.equal((await h.prisma.notification.findUniqueOrThrow({ where: { id: "seg1" } })).readAt, null);
  assert.ok((await h.prisma.notification.findUniqueOrThrow({ where: { id: "op1" } })).readAt, "o operacional foi marcado");

  // Com o administrador, baixa normal.
  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin", email: "admin@example.test" });
  assert.equal((await h.marcarAvisos({ todos: true })).body.marcados, 1);
});

test("o contexto técnico do aviso não sai cru na resposta", async t => {
  const h = await harness(t);
  await h.prisma.notification.create({ data: { id: "op2", type: "PAYMENT_REVIEW", title: "Pagamento requer conferência", message: "Reserva", data: JSON.stringify({ reservationId: "r001", ip: "203.0.113.9" }) } });
  const [aviso] = (await h.listarAvisos()).body.avisos;
  assert.equal(aviso.reservaId, "r001", "a tela recebe só a reserva");
  assert.equal(aviso.data, undefined, "IP e agente ficam no servidor");
});

test("proprietário não enxerga os avisos internos", async t => {
  const h = await harness(t);
  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1", email: "d1@example.test" });
  assert.equal((await h.listarAvisos()).res.status, 403);
  assert.equal((await h.marcarAvisos({ todos: true })).res.status, 403);
});

test("comissão em massa acerta só os zerados quando pedido", async t => {
  const h = await harness(t);
  const so0 = await h.aplicarComissao({ rate: 20, somenteZerados: true });
  assert.equal(so0.res.status, 200);
  assert.equal(so0.body.alterados, 1, "só a Casa dos Coqueiros está ativa e zerada");
  assert.equal((await h.prisma.property.findUniqueOrThrow({ where: { id: "casa" } })).commissionRate, 20);
  assert.equal((await h.prisma.property.findUniqueOrThrow({ where: { id: "villa" } })).commissionRate, 10, "quem já tinha taxa não é tocado");
  assert.equal((await h.prisma.property.findUniqueOrThrow({ where: { id: "suite" } })).commissionRate, 0, "imóvel arquivado fica de fora");
});

test("comissão em massa aplica em todos os ativos e é idempotente", async t => {
  const h = await harness(t);
  const todos = await h.aplicarComissao({ rate: 20 });
  assert.equal(todos.body.alterados, 2);
  assert.equal((await h.prisma.property.findUniqueOrThrow({ where: { id: "villa" } })).commissionRate, 20);
  const denovo = await h.aplicarComissao({ rate: 20 });
  assert.equal(denovo.body.alterados, 0);
});

test("comissão em massa recusa percentual inválido e quem não é administrador", async t => {
  const h = await harness(t);
  assert.equal((await h.aplicarComissao({ rate: 120 })).res.status, 400);
  assert.equal((await h.aplicarComissao({ rate: -1 })).res.status, 400);
  assert.equal((await h.aplicarComissao({ rate: "abc" })).res.status, 400);
  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe", email: "equipe@example.test" });
  assert.equal((await h.aplicarComissao({ rate: 20 })).res.status, 403);
  assert.equal((await h.prisma.property.findUniqueOrThrow({ where: { id: "casa" } })).commissionRate, 0);
});

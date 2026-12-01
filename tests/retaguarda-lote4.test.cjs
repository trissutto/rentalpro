/**
 * Facilidades da retaguarda, lote 4 — auditoria, histórico, bloqueio e o dia.
 *
 * Banco sintético, nenhuma rede.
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
  await prisma.user.create({ data: { id: "dono", name: "Synthetic Dono", email: "d@example.test", password: "x", role: "OWNER" } });
  await prisma.user.create({ data: { id: "taline", name: "Synthetic Taline", email: "t@example.test", password: "x", role: "TEAM", commissionRate: 15 } });

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A, 100", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, commissionRate: 20, ownerId: "dono", maxGuests: 10 } });
  await prisma.property.create({ data: { id: "villa", name: "Villa Mare", slug: "villa", address: "Rua B, 200", city: "Itanhaem", state: "SP", basePrice: 800, cleaningFee: 200, commissionRate: 20, ownerId: "dono", maxGuests: 8 } });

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
        if (name === "@/lib/auth" || name === "./auth") return { getAuthUser: async () => state.user, hashPassword: async v => "hash:" + v };
        if (name === "@/lib/whatsapp" || name === "./whatsapp") {
          return { notifyNewReservation: async () => {}, notifyCleanerTask: async () => {}, notifyCleaningLate: async () => {},
            enviarWhatsApp: async () => ({ ok: true, simulado: true }), enviarModelo: async () => ({ ok: true, simulado: true }),
            formatCurrency: v => String(v), formatDate: v => String(v) };
        }
        if (name === "@/lib/guest-access" || name === "./guest-access") {
          return { createGuestAccess: r => ({ accessToken: "t-" + r.code, accessExpiresAt: "2099-01-01T00:00:00Z" }),
            createGuestLink: (r, caminho) => caminho + "?access_token=t",
            PRIVATE_GUEST_HEADERS: { "Cache-Control": "private, no-store" } };
        }
        if (name === "next/server") return { NextRequest, NextResponse };
        if (name.startsWith("node:") || ["fs/promises", "path", "crypto"].includes(name)) return require(name);
        // lib/utils puxa as bibliotecas de verdade: o teste confere a formatacao real.
        if (["clsx", "tailwind-merge", "date-fns", "date-fns/locale"].includes(name)) return require(name);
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

  const auditoria = load("src/app/api/audit/route.ts");
  const bloqueios = load("src/app/api/date-blocks/route.ts");
  const bloqueio = load("src/app/api/date-blocks/[id]/route.ts");
  const reservaRota = load("src/app/api/reservations/[id]/route.ts");
  const usuarioRota = load("src/app/api/auth/users/[id]/route.ts");
  const diaRota = load("src/app/api/dia/route.ts");

  return {
    prisma, load,
    as(user) { state.user = user; },

    async reserva(id, code, extra = {}) {
      return prisma.reservation.create({ data: {
        id, code, propertyId: extra.propertyId ?? "casa", guestName: extra.guestName ?? "Joana Pereira",
        guestPhone: extra.guestPhone ?? "11999990000", guestCount: extra.guestCount ?? 2,
        checkIn: new Date(extra.checkIn ?? "2030-03-01T15:00:00.000Z"),
        checkOut: new Date(extra.checkOut ?? "2030-03-04T15:00:00.000Z"),
        nights: extra.nights ?? 3, totalAmount: extra.totalAmount ?? 1700, cleaningFee: 200,
        commission: 300, ownerAmount: 1200,
        status: extra.status ?? "CONFIRMED", paymentStatus: extra.paymentStatus ?? "PENDING",
        checkInCompleted: extra.checkInCompleted === true,
      } });
    },

    async lerAuditoria(qs = "") {
      const res = await auditoria.GET(pedido("/api/audit" + qs));
      return { res, body: await res.json() };
    },
    async bloquear(corpo) {
      const res = await bloqueios.POST(pedido("/api/date-blocks", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async listarBloqueios(qs = "") {
      const res = await bloqueios.GET(pedido("/api/date-blocks" + qs));
      return { res, body: await res.json() };
    },
    async desbloquear(id) {
      const res = await bloqueio.DELETE(pedido("/api/date-blocks/" + id, undefined, "DELETE"), { params: { id } });
      return { res, body: await res.json() };
    },
    async alterarBloqueio(id, corpo) {
      const res = await bloqueio.PATCH(pedido("/api/date-blocks/" + id, corpo, "PATCH"), { params: { id } });
      return { res, body: await res.json() };
    },
    async alterarReserva(id, corpo) {
      const res = await reservaRota.PATCH(pedido("/api/reservations/" + id, corpo, "PATCH"), { params: { id } });
      return { res, body: await res.json() };
    },
    async alterarUsuario(id, corpo) {
      const res = await usuarioRota.PUT(pedido("/api/auth/users/" + id, corpo, "PUT"), { params: { id } });
      return { res, body: await res.json() };
    },
    async verDia(qs = "") {
      const res = await diaRota.GET(pedido("/api/dia" + qs));
      return { res, body: await res.json() };
    },
  };
}

/* ───────────────────── auditoria da reserva (a8) ───────────────────── */

test("alterar a reserva registra o antes e o depois de cada campo", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  const r = await h.alterarReserva("r1", { guestName: "Joana Ribeiro", notes: "chega tarde", status: "PENDING" });
  assert.equal(r.res.status, 200);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "reservation", entityId: "r1" } });
  const porCampo = Object.fromEntries(trilha.map(l => [l.field, l]));

  assert.equal(porCampo.guestName.before, "Joana Pereira");
  assert.equal(porCampo.guestName.after, "Joana Ribeiro");
  assert.equal(porCampo.guestName.summary, "Hospede: Joana Pereira → Joana Ribeiro");
  assert.equal(porCampo.notes.summary, "Observacoes: vazio → chega tarde");
  assert.equal(porCampo.status.summary, "Situacao: CONFIRMED → PENDING");
  assert.equal(porCampo.guestName.userName, "Synthetic Admin");

  // Campo que não mudou não vira registro.
  assert.equal(porCampo.totalAmount, undefined);
  assert.equal(porCampo.checkIn, undefined);
});

test("mudança de valor e de datas fica registrada em dinheiro e em data legível", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1700 });

  // A cotação sai das mesmas funções que a rota usa, com as mesmas datas
  // normalizadas: o teste tem de confirmar o valor que o servidor calcularia.
  const { calculateReservationQuote, parseReservationStay } = h.load("src/lib/pricing.ts");
  const imovel = await h.prisma.property.findUniqueOrThrow({
    where: { id: "casa" },
    include: { pricingRules: { where: { active: true } } },
  });
  const estadia = parseReservationStay("2030-03-01", "2030-03-05");
  const cotacao = calculateReservationQuote(imovel, estadia.checkIn, estadia.checkOut, 2);

  const r = await h.alterarReserva("r1", {
    checkOut: "2030-03-05",
    expectedTotal: cotacao.totalAmount,
  });
  assert.equal(r.res.status, 200, JSON.stringify(r.body));

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "reservation", entityId: "r1" } });
  const porCampo = Object.fromEntries(trilha.map(l => [l.field, l.summary]));

  assert.match(porCampo.checkOut, /Check-out: 04\/03\/2030 → 05\/03\/2030/);
  assert.match(porCampo.totalAmount, /Valor total: R\$\s*1\.700,00 → R\$/);
  assert.ok(porCampo.nights, "diárias mudaram e ficaram registradas");
});

test("troca de colaborador é registrada pelo nome, não pelo id", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  await h.alterarReserva("r1", { collaboratorId: "taline" });
  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "reservation", field: "collaboratorId" } });
  assert.equal(trilha.length, 1);
  assert.equal(trilha[0].before, null);
  assert.equal(trilha[0].after, "Synthetic Taline");
  assert.match(trilha[0].summary, /Colaborador: sem colaborador → Synthetic Taline/);

  await h.alterarReserva("r1", { collaboratorId: null });
  const depois = await h.prisma.auditLog.findMany({ where: { entity: "reservation", field: "collaboratorId" }, orderBy: { createdAt: "asc" } });
  assert.match(depois[1].summary, /Synthetic Taline → sem colaborador/);
});

test("alteração recusada não deixa registro de auditoria", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  // Status inválido: a rota recusa antes de gravar nada.
  const r = await h.alterarReserva("r1", { status: "QUALQUER" });
  assert.equal(r.res.status, 400);
  assert.equal(await h.prisma.auditLog.count(), 0, "nada aconteceu, nada se registra");
});

/* ───────────────────── auditoria de usuário (b3) ───────────────────── */

test("troca de perfil de acesso e de taxa deixam rastro, e a senha nunca aparece", async t => {
  const h = await harness(t);

  const r = await h.alterarUsuario("taline", { name: "Synthetic Taline", role: "ADMIN", commissionRate: 20, password: "sintetica-123" });
  assert.equal(r.res.status, 200);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "user", entityId: "taline" } });
  const porCampo = Object.fromEntries(trilha.map(l => [l.field, l]));

  assert.equal(porCampo.role.summary, "Perfil de acesso: TEAM → ADMIN");
  assert.match(porCampo.commissionRate.summary, /Taxa de comissao: 15% → 20%/);
  assert.ok(porCampo.password, "a redefinição de senha fica registrada");
  assert.equal(porCampo.password.before, null, "o valor da senha nunca entra na trilha");
  assert.equal(porCampo.password.after, null);
  for (const linha of trilha) {
    assert.doesNotMatch(JSON.stringify(linha), /sintetica-123|hash:/, "nenhum pedaço da senha na trilha");
  }
});

test("desativar conta fica registrado", async t => {
  const h = await harness(t);
  const rota = h.load("src/app/api/auth/users/[id]/route.ts");
  const res = await rota.DELETE(
    new NextRequest("https://local.example.test/api/auth/users/taline", { method: "DELETE" }),
    { params: { id: "taline" } },
  );
  assert.equal(res.status, 200);
  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "user", field: "active" } });
  assert.match(trilha[0].summary, /Conta de Synthetic Taline desativada/);
});

/* ─────────────── quem lê a auditoria (b3 é do administrador) ─────────────── */

test("equipe lê o histórico de uma reserva, mas não o log completo", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");
  await h.alterarReserva("r1", { guestName: "Outro Nome" });
  await h.alterarUsuario("taline", { name: "Synthetic Taline", role: "TEAM", commissionRate: 25 });

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });

  const daReserva = await h.lerAuditoria("?entity=reservation&entityId=r1");
  assert.equal(daReserva.res.status, 200);
  assert.ok(daReserva.body.registros.length > 0);

  const completo = await h.lerAuditoria("");
  assert.equal(completo.res.status, 403);
  assert.match(completo.body.error, /log completo é do administrador/i);

  const deUsuario = await h.lerAuditoria("?entity=user&entityId=taline");
  assert.equal(deUsuario.res.status, 403, "histórico de usuário é só do administrador");
});

test("proprietário não entra na auditoria", async t => {
  const h = await harness(t);
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.lerAuditoria("")).res.status, 403);
  assert.equal((await h.lerAuditoria("?entity=reservation&entityId=r1")).res.status, 403);
});

test("o administrador filtra por registro, autor, período e texto", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");
  await h.alterarReserva("r1", { guestName: "Maria das Dores" });

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  await h.alterarReserva("r1", { notes: "feito pela equipe" });
  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin" });

  const tudo = await h.lerAuditoria("");
  assert.equal(tudo.body.registros.length, 2);

  const porAutor = await h.lerAuditoria("?autor=equipe");
  assert.equal(porAutor.body.registros.length, 1);
  assert.equal(porAutor.body.registros[0].userName, "Synthetic Equipe");

  const porTexto = await h.lerAuditoria("?q=Maria");
  assert.equal(porTexto.body.registros.length, 1);
  assert.match(porTexto.body.registros[0].summary, /Maria das Dores/);

  const porTipo = await h.lerAuditoria("?entity=user");
  assert.equal(porTipo.body.registros.length, 0);

  const foraDoPeriodo = await h.lerAuditoria("?de=2020-01-01&ate=2020-12-31");
  assert.equal(foraDoPeriodo.body.registros.length, 0);

  // A lista de autores serve para a tela montar o filtro.
  assert.equal(tudo.body.autores.length, 2);
  assert.ok(tudo.body.autores.every(a => a.alteracoes > 0));
});

test("registro desconhecido é recusado", async t => {
  const h = await harness(t);
  assert.equal((await h.lerAuditoria("?entity=inventado")).res.status, 400);
});

/* ───────────────────── bloqueio de datas ───────────────────── */

test("proprietário não bloqueia nem desbloqueia datas", async t => {
  const h = await harness(t);
  const criado = await h.bloquear({ propertyId: "casa", startDate: "2030-06-01", endDate: "2030-06-05", reason: "Reforma" });
  assert.equal(criado.res.status, 201);

  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.bloquear({ propertyId: "villa", startDate: "2030-07-01", endDate: "2030-07-05" })).res.status, 403);
  assert.equal((await h.desbloquear(criado.body.block.id)).res.status, 403,
    "desbloquear abriria a data para reserva");
  assert.equal((await h.alterarBloqueio(criado.body.block.id, { endDate: "2030-06-02" })).res.status, 403);

  // Mas lê os bloqueios dos imóveis dele.
  const lista = await h.listarBloqueios("");
  assert.equal(lista.res.status, 200);
  assert.equal(lista.body.blocks.length, 1);
});

test("não se bloqueia por cima de reserva viva", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { checkIn: "2030-06-02T15:00:00.000Z", checkOut: "2030-06-06T15:00:00.000Z" });

  const r = await h.bloquear({ propertyId: "casa", startDate: "2030-06-01", endDate: "2030-06-05", reason: "Reforma" });
  assert.equal(r.res.status, 409);
  assert.match(r.body.error, /RAAA1111/);
  assert.equal(await h.prisma.dateBlock.count(), 0);

  // Reserva cancelada não impede.
  await h.prisma.reservation.update({ where: { id: "r1" }, data: { status: "CANCELLED" } });
  assert.equal((await h.bloquear({ propertyId: "casa", startDate: "2030-06-01", endDate: "2030-06-05" })).res.status, 201);
});

test("bloqueio vindo do anúncio não se edita à mão", async t => {
  const h = await harness(t);
  const doIcal = await h.prisma.dateBlock.create({ data: {
    propertyId: "casa", startDate: new Date("2030-08-01"), endDate: new Date("2030-08-05"),
    reason: "Airbnb", type: "ICAL", source: "airbnb",
  } });

  const removido = await h.desbloquear(doIcal.id);
  assert.equal(removido.res.status, 409);
  assert.match(removido.body.error, /volta na próxima sincronização/i);
  assert.equal(await h.prisma.dateBlock.count({ where: { id: doIcal.id } }), 1);

  assert.equal((await h.alterarBloqueio(doIcal.id, { reason: "outro" })).res.status, 409);
});

test("bloqueio e desbloqueio ficam na auditoria", async t => {
  const h = await harness(t);
  const criado = await h.bloquear({ propertyId: "casa", startDate: "2030-06-01", endDate: "2030-06-05", reason: "Reforma do telhado" });
  await h.desbloquear(criado.body.block.id);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "property", field: "bloqueio" }, orderBy: { createdAt: "asc" } });
  assert.equal(trilha.length, 2);
  assert.equal(trilha[0].action, "create");
  assert.match(trilha[0].summary, /Datas bloqueadas em Casa dos Coqueiros.*Reforma do telhado/);
  assert.equal(trilha[1].action, "delete");
  assert.match(trilha[1].summary, /Bloqueio removido/);
});

test("data invertida e imóvel inexistente são recusados", async t => {
  const h = await harness(t);
  assert.equal((await h.bloquear({ propertyId: "casa", startDate: "2030-06-05", endDate: "2030-06-01" })).res.status, 400);
  assert.equal((await h.bloquear({ propertyId: "nao-existe", startDate: "2030-06-01", endDate: "2030-06-05" })).res.status, 404);
  assert.equal((await h.bloquear({ startDate: "2030-06-01", endDate: "2030-06-05" })).res.status, 400);
  assert.equal(await h.prisma.dateBlock.count(), 0);
});

/* ───────────────────────── o dia (a3) ───────────────────────── */

test("o dia junta entradas, saídas, quem está na casa e as limpezas", async t => {
  const h = await harness(t);
  // Entra no dia 1º de março (15h UTC = 12h em São Paulo).
  await h.reserva("entra", "RENTRA11", { checkIn: "2030-03-01T15:00:00.000Z", checkOut: "2030-03-04T15:00:00.000Z" });
  // Sai no dia 1º.
  await h.reserva("sai", "RSAI1111", { propertyId: "villa", checkIn: "2030-02-25T15:00:00.000Z", checkOut: "2030-03-01T15:00:00.000Z" });
  // Está na casa durante o dia 1º, sem entrar nem sair.
  await h.reserva("dentro", "RDENTRO1", { checkIn: "2030-02-20T15:00:00.000Z", checkOut: "2030-03-10T15:00:00.000Z" });

  await h.prisma.cleaning.create({ data: {
    id: "f1", propertyId: "villa", reservationId: "sai", cleanerId: "diarista",
    scheduledDate: new Date("2030-03-01T15:00:00.000Z"), deadline: new Date("2030-03-01T19:00:00.000Z"), status: "PENDING",
  } });

  const r = await h.verDia("?data=2030-03-01");
  assert.equal(r.res.status, 200);
  assert.equal(r.body.dia, "2030-03-01");
  assert.deepEqual(r.body.entradas.map(x => x.code), ["RENTRA11"]);
  assert.deepEqual(r.body.saidas.map(x => x.code), ["RSAI1111"]);
  assert.deepEqual(r.body.hospedados.map(x => x.code), ["RDENTRO1"]);
  assert.equal(r.body.faxinas.length, 1);
  assert.equal(r.body.resumo.entradas, 1);
  assert.equal(r.body.resumo.saidas, 1);
  assert.equal(r.body.resumo.hospedados, 1);
});

test("o dia mostra o que falta receber de quem chega e o check-in pendente", async t => {
  const h = await harness(t);
  await h.reserva("entra", "RENTRA11", { totalAmount: 1700, checkInCompleted: false });
  await h.prisma.financialTransaction.create({ data: {
    reservationId: "entra", propertyId: "casa", type: "INCOME", category: "RESERVATION_INCOME",
    description: "sinal", amount: 700, isPaid: true, paidAt: new Date(),
  } });

  const r = await h.verDia("?data=2030-03-01");
  assert.equal(r.body.entradas[0].pago, 700);
  assert.equal(r.body.entradas[0].falta, 1000);
  assert.equal(r.body.resumo.aReceberNaEntrada, 1000);
  assert.equal(r.body.resumo.checkInPendente, 1);
});

test("faxina atrasada de outro dia continua aparecendo como problema de hoje", async t => {
  const h = await harness(t);
  await h.prisma.cleaning.create({ data: {
    id: "atrasada", propertyId: "casa", scheduledDate: new Date("2030-02-20T15:00:00.000Z"), status: "PENDING",
  } });
  await h.prisma.cleaning.create({ data: {
    id: "pronta", propertyId: "villa", scheduledDate: new Date("2030-02-20T15:00:00.000Z"), status: "DONE",
    completedAt: new Date("2030-02-20T19:00:00.000Z"),
  } });

  const r = await h.verDia("?data=2030-03-01");
  assert.deepEqual(r.body.faxinas.map(f => f.id), ["atrasada"],
    "a de outro dia que ficou pendente entra; a que foi feita, não");
  assert.equal(r.body.resumo.semFaxineira, 1, "e ela está sem diarista");
});

test("o dia respeita o fuso de operação, não o UTC", async t => {
  const h = await harness(t);
  // 1º de março às 23h de Brasília = 2 de março em UTC.
  await h.reserva("entra", "RENTRA11", { checkIn: "2030-03-02T02:00:00.000Z", checkOut: "2030-03-05T15:00:00.000Z" });

  const noDia1 = await h.verDia("?data=2030-03-01");
  assert.deepEqual(noDia1.body.entradas.map(x => x.code), ["RENTRA11"],
    "quem chega às 23h do dia 1º em Itanhaém entra no dia 1º");

  const noDia2 = await h.verDia("?data=2030-03-02");
  assert.equal(noDia2.body.entradas.length, 0);
});

test("reserva cancelada não aparece no dia, e o proprietário não entra na tela", async t => {
  const h = await harness(t);
  await h.reserva("cancelada", "RCANC111", { status: "CANCELLED" });

  const r = await h.verDia("?data=2030-03-01");
  assert.equal(r.body.entradas.length, 0);
  assert.equal(r.body.resumo.entradas, 0);

  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.verDia("?data=2030-03-01")).res.status, 403);
});

test("data inválida é recusada e sem data vale o dia de operação", async t => {
  const h = await harness(t);
  assert.equal((await h.verDia("?data=01/03/2030")).body.dia, (await h.verDia("")).body.hoje,
    "data torta cai no dia de hoje em vez de quebrar");
  const semData = await h.verDia("");
  assert.equal(semData.res.status, 200);
  assert.equal(semData.body.dia, semData.body.hoje);
});

/* ───────────── dia de calendário x instante (defeito de fuso) ───────────── */

test("dia de calendário é formatado em UTC: uma reserva de 19/10 não pode aparecer como 18/10", async t => {
  const h = await harness(t);
  const { formatDay, formatDate } = h.load("src/lib/utils.ts");

  // É assim que o sistema guarda data de calendário: meia-noite UTC, e o dia
  // UTC é o dia da reserva (parseReservationDate em lib/pricing).
  const checkIn = new Date("2026-10-19T00:00:00.000Z");
  assert.equal(formatDay(checkIn), "19/10/2026");
  assert.equal(formatDay("2026-10-19T00:00:00.000Z"), "19/10/2026");
  assert.equal(formatDay("2026-01-01T00:00:00.000Z"), "01/01/2026", "virada de ano também");

  // No Brasil (UTC−3) a formatação no fuso local mostra o dia anterior: é o
  // defeito que isto corrige, e por isso formatDate não serve para estes campos.
  if (new Date("2026-10-19T00:00:00.000Z").getTimezoneOffset() > 0) {
    assert.equal(formatDate(checkIn), "18/10/2026", "confirma o defeito que formatDay evita");
  }

  assert.equal(formatDay("sem data nenhuma"), "", "entrada inválida não vira 'Invalid Date' na tela");
});

test("a trilha de auditoria mostra mudança de data em dia de calendário", async t => {
  const h = await harness(t);
  const { diferencas, data: comoData } = h.load("src/lib/audit.ts");

  // Antes desta correção, 04/03 → 05/03 saía como "04/03 → 04/03" num servidor
  // a oeste de Greenwich, e o histórico dizia que nada tinha mudado.
  assert.equal(comoData(new Date("2030-03-05T00:00:00.000Z")), "05/03/2030");

  const registros = diferencas(
    { checkOut: new Date("2030-03-04T00:00:00.000Z") },
    { checkOut: new Date("2030-03-05T00:00:00.000Z") },
    [{ campo: "checkOut", rotulo: "Check-out", formatar: comoData }],
    { entity: "reservation", entityId: "r1" },
  );
  assert.equal(registros.length, 1);
  assert.equal(registros[0].summary, "Check-out: 04/03/2030 → 05/03/2030");
});

test("bloqueio guarda o dia à meia-noite UTC, como a grade do calendário compara", async t => {
  const h = await harness(t);
  const criado = await h.bloquear({ propertyId: "casa", startDate: "2030-06-01", endDate: "2030-06-05", reason: "Reforma" });
  assert.equal(criado.res.status, 201);

  const bloqueio = await h.prisma.dateBlock.findFirstOrThrow();
  assert.equal(bloqueio.startDate.toISOString(), "2030-06-01T00:00:00.000Z");
  assert.equal(bloqueio.endDate.toISOString(), "2030-06-05T00:00:00.000Z",
    "o fim é o último dia bloqueado, à meia-noite UTC — a grade compara endDate.slice(0,10)");

  // E o último dia bloqueado continua protegido contra reserva.
  const conflito = await h.bloquear({ propertyId: "villa", startDate: "2030-06-05", endDate: "2030-06-05" });
  assert.equal(conflito.res.status, 201, "outro imóvel não conflita");
});

test("reserva que começa no último dia bloqueado é conflito, não brecha", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { checkIn: "2030-06-05T00:00:00.000Z", checkOut: "2030-06-08T00:00:00.000Z" });

  const r = await h.bloquear({ propertyId: "casa", startDate: "2030-06-01", endDate: "2030-06-05" });
  assert.equal(r.res.status, 409, "o dia 5 está dentro do bloqueio pedido e já tem reserva");
  assert.match(r.body.error, /RAAA1111/);
});

/**
 * Facilidades da retaguarda, lote 5 — hóspedes.
 *
 * Ficha, restrição, mensagem manual, pesquisa de satisfação e "quem pode
 * voltar". Banco sintético, nenhuma rede, nenhuma mensagem enviada.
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
  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, commissionRate: 20, ownerId: "dono", maxGuests: 10 } });
  await prisma.property.create({ data: { id: "villa", name: "Villa Mare", slug: "villa", address: "Rua B", city: "Itanhaem", state: "SP", basePrice: 800, cleaningFee: 200, commissionRate: 20, ownerId: "dono", maxGuests: 8 } });

  const enviadas = [];
  const guardaGuest = { permitido: true };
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
          return {
            enviarWhatsApp: async (phone, message) => { enviadas.push({ phone, message }); return { ok: true, simulado: false }; },
            enviarModelo: async (modelo, phone, valores) => { enviadas.push({ modelo, phone, valores }); return { ok: true, simulado: false }; },
            notifyNewReservation: async () => {}, notifyCleanerTask: async () => {},
            formatCurrency: v => String(v), formatDate: v => String(v),
          };
        }
        if (name === "@/lib/guest-access" || name === "./guest-access") {
          return {
            createGuestAccess: r => ({ accessToken: "t-" + r.code, accessExpiresAt: "2099-01-01T00:00:00Z" }),
            createGuestLink: (r, caminho) => caminho + "?access_token=t",
            PRIVATE_GUEST_HEADERS: { "Cache-Control": "private, no-store" },
            authorizeGuestRequest: async () => guardaGuest.permitido ? null : NextResponse.json({ error: "Link inválido" }, { status: 403 }),
          };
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

  const lista = load("src/app/api/guests/route.ts");
  const ficha = load("src/app/api/guests/[chave]/route.ts");
  const mensagem = load("src/app/api/guests/message/route.ts");
  const avaliacao = load("src/app/api/public/review/[code]/route.ts");
  const reservas = load("src/app/api/reservations/route.ts");

  return {
    prisma, load, enviadas, guardaGuest,
    as(user) { state.user = user; },

    async reserva(id, code, extra = {}) {
      return prisma.reservation.create({ data: {
        id, code, propertyId: extra.propertyId ?? "casa",
        guestName: extra.nome ?? "Carlos Souza",
        guestPhone: extra.telefone === null ? null : (extra.telefone ?? "13999990000"),
        guestEmail: extra.email === null ? null : (extra.email ?? "carlos@example.test"),
        guestCpf: extra.cpf ?? null,
        checkIn: new Date(extra.checkIn ?? "2030-01-02T00:00:00.000Z"),
        checkOut: new Date(extra.checkOut ?? "2030-01-06T00:00:00.000Z"),
        nights: extra.noites ?? 4, totalAmount: extra.total ?? 2000, cleaningFee: 200,
        status: extra.status ?? "CHECKED_OUT", paymentStatus: extra.paymentStatus ?? "PAID",
        reviewRating: extra.nota ?? null, reviewComment: extra.comentario ?? null,
        reviewedAt: extra.nota ? new Date() : null,
      } });
    },

    async listar(qs = "") {
      const res = await lista.GET(pedido("/api/guests" + qs));
      return { res, body: await res.json() };
    },
    async abrir(chave) {
      const res = await ficha.GET(pedido("/api/guests/" + encodeURIComponent(chave)), undefined);
      return { res, body: await res.json() };
    },
    async marcar(chave, corpo) {
      const res = await ficha.PATCH(
        pedido("/api/guests/" + encodeURIComponent(chave), corpo, "PATCH"),
        { params: { chave: encodeURIComponent(chave) } },
      );
      return { res, body: await res.json() };
    },
    async verFicha(chave) {
      const res = await ficha.GET(
        pedido("/api/guests/" + encodeURIComponent(chave)),
        { params: { chave: encodeURIComponent(chave) } },
      );
      return { res, body: await res.json() };
    },
    async mandar(corpo) {
      const res = await mensagem.POST(pedido("/api/guests/message", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async avaliar(code, corpo) {
      const res = await avaliacao.POST(pedido(`/api/public/review/${code}`, corpo, "POST"), { params: { code } });
      return { res, body: await res.json() };
    },
    async verAvaliacao(code) {
      const res = await avaliacao.GET(pedido(`/api/public/review/${code}`), { params: { code } });
      return { res, body: await res.json() };
    },
    async criarReserva(corpo) {
      const res = await reservas.POST(pedido("/api/reservations", corpo, "POST"));
      return { res, body: await res.json() };
    },
  };
}

/* ───────────────────── identificação do hóspede ───────────────────── */

test("o mesmo telefone escrito de jeitos diferentes é a mesma pessoa", async t => {
  const h = await harness(t);
  const { chaveDoHospede } = h.load("src/lib/guests.ts");

  const formas = ["13999990000", "(13) 99999-0000", "+55 13 99999-0000", "5513999990000", "13 9 9999 0000"];
  const chaves = new Set(formas.map(telefone => chaveDoHospede({ nome: "Carlos", telefone })));
  assert.equal(chaves.size, 1, "todas as formas dão a mesma chave: " + [...chaves].join(" | "));

  // Sem telefone, vale o e-mail; sem os dois, o nome.
  assert.equal(chaveDoHospede({ nome: "Carlos", email: "Carlos@Example.Test" }), "mail:carlos@example.test");
  assert.equal(chaveDoHospede({ nome: "  Carlos   Souza " }), "nome:carlos souza");
  assert.equal(chaveDoHospede({}), null);

  // Números que diferem só no 9 do celular NÃO se juntam: podem ser pessoas
  // diferentes, e juntar fichas por engano é pior que separar.
  assert.notEqual(chaveDoHospede({ telefone: "1399999000" }), chaveDoHospede({ telefone: "13999990000" }));
});

test("o histórico junta as reservas da pessoa e soma o que ela gastou", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { checkIn: "2029-01-02T00:00:00.000Z", total: 2000, noites: 4 });
  await h.reserva("r2", "RBBB2222", { telefone: "(13) 99999-0000", propertyId: "villa", checkIn: "2030-01-02T00:00:00.000Z", total: 3000, noites: 5 });
  await h.reserva("r3", "RCCC3333", { checkIn: "2030-06-01T00:00:00.000Z", total: 9000, status: "CANCELLED" });

  const r = await h.listar();
  assert.equal(r.res.status, 200);
  assert.equal(r.body.hospedes.length, 1, "três reservas, uma pessoa");

  const [ficha] = r.body.hospedes;
  assert.equal(ficha.nome, "Carlos Souza");
  assert.equal(ficha.estadias, 2, "a cancelada não conta como estadia");
  assert.equal(ficha.cancelamentos, 1);
  assert.equal(ficha.noites, 9);
  assert.equal(ficha.totalGasto, 5000, "a cancelada não entra no total");
  assert.equal(ficha.primeira, "2029-01-02");
  assert.equal(ficha.ultima, "2030-01-02");
  assert.equal([...ficha.imoveis].sort().join(" | "), "Casa dos Coqueiros | Villa Mare");
  assert.equal(ficha.reservas.length, 3, "a cancelada aparece no histórico, só não soma");
});

test("a busca acha pelo nome, telefone, e-mail, CPF e código", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { nome: "Carlos Souza", telefone: "13999990000", email: "carlos@example.test", cpf: "11122233344" });
  await h.reserva("r2", "RBBB2222", { nome: "Joana Pereira", telefone: "13988880000", email: "joana@example.test" });

  for (const [termo, esperado] of [["Carlos", 1], ["99999", 1], ["joana@", 1], ["11122233344", 1], ["RBBB2222", 1], ["Souza", 1]]) {
    const r = await h.listar("?q=" + encodeURIComponent(termo));
    assert.equal(r.body.hospedes.length, esperado, `busca por "${termo}"`);
  }
  assert.equal((await h.listar("?q=ninguem")).body.hospedes.length, 0);
});

test("proprietário não lista hóspedes", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.listar()).res.status, 403);
});

/* ───────────────────── hóspede restrito (h2) ───────────────────── */

test("restringir exige motivo e é só do administrador", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");
  const chave = "tel:13999990000";

  const semMotivo = await h.marcar(chave, { restrito: true });
  assert.equal(semMotivo.res.status, 400);
  assert.match(semMotivo.body.error, /motivo/i);

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  assert.equal((await h.marcar(chave, { restrito: true, motivo: "quebrou a casa" })).res.status, 403);

  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin" });
  const ok = await h.marcar(chave, { restrito: true, motivo: "quebrou a porta do quarto" });
  assert.equal(ok.res.status, 200);
  assert.equal(ok.body.hospede.restrito, true);
  assert.equal(ok.body.hospede.motivoRestricao, "quebrou a porta do quarto");

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "guest", field: "restricted" } });
  assert.equal(trilha.length, 1);
  assert.match(trilha[0].summary, /marcado como restrito: quebrou a porta/);
  assert.equal(trilha[0].userName, "Synthetic Admin");
});

test("lançar reserva para hóspede restrito para e mostra o motivo, mas não proíbe", async t => {
  const h = await harness(t);
  await h.reserva("antiga", "RAAA1111", { nome: "Carlos Souza", telefone: "13999990000" });
  await h.marcar("tel:13999990000", { restrito: true, motivo: "não pagou a última" });

  // A cotacao sai das mesmas funcoes da rota: o pedido real sempre leva o
  // expectedTotal, que a tela obtem antes de enviar.
  const { calculateReservationQuote, parseReservationStay } = h.load("src/lib/pricing.ts");
  const imovel = await h.prisma.property.findUniqueOrThrow({
    where: { id: "casa" }, include: { pricingRules: { where: { active: true } } },
  });
  const estadia = parseReservationStay("2031-05-10", "2031-05-13");
  const cotacao = calculateReservationQuote(imovel, estadia.checkIn, estadia.checkOut, 2);

  const dados = {
    propertyId: "casa", guestName: "Carlos Souza", guestPhone: "13999990000",
    guestEmail: "carlos@example.test", guestCount: 2,
    checkIn: "2031-05-10", checkOut: "2031-05-13",
    expectedTotal: cotacao.totalAmount,
  };

  const barrada = await h.criarReserva(dados);
  assert.equal(barrada.res.status, 409, "corpo da resposta: " + JSON.stringify(barrada.body));
  assert.equal(barrada.body.code, "GUEST_RESTRICTED");
  assert.match(barrada.body.error, /não pagou a última/);
  assert.equal(await h.prisma.reservation.count({ where: { code: { not: "RAAA1111" } } }), 0);

  // Quem atende decide receber de novo: confirma de propósito.
  const confirmada = await h.criarReserva({ ...dados, confirmarRestricao: true });
  assert.equal(confirmada.res.status, 201, JSON.stringify(confirmada.body));
  assert.equal(await h.prisma.reservation.count(), 2);
});

test("hóspede restrito não fecha reserva pelo site, e a recusa não conta que ele está marcado", async t => {
  const h = await harness(t);
  await h.reserva("antiga", "RAAA1111", { telefone: "13999990000" });
  await h.marcar("tel:13999990000", { restrito: true, motivo: "motivo interno que nao deve sair" });

  const publica = h.load("src/app/api/public/reservation/route.ts");
  const res = await publica.POST(new NextRequest("https://local.example.test/api/public/reservation", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      propertyId: "casa", guestName: "Carlos Souza", guestPhone: "13999990000",
      guestCount: 2, checkIn: "2031-05-10", checkOut: "2031-05-13", expectedTotal: 1,
    }),
  }));
  const corpo = await res.json();

  assert.equal(res.status, 409);
  assert.match(corpo.error, /Fale com a administração/);
  assert.doesNotMatch(JSON.stringify(corpo), /motivo interno|restrit/i,
    "a rota pública não pode contar o que a casa anotou sobre a pessoa");
  assert.equal(await h.prisma.reservation.count(), 1, "nada foi criado");
});

test("restrito sai da lista de quem pode voltar", async t => {
  const h = await harness(t);
  const { candidatosAVoltar, montarFichas } = h.load("src/lib/guests.ts");

  const base = {
    id: "r1", code: "RAAA1111", guestName: "Carlos", guestEmail: null, guestPhone: "13999990000",
    checkIn: "2029-12-28", checkOut: "2030-01-02", nights: 5, totalAmount: 5000,
    status: "CHECKED_OUT", paymentStatus: "PAID", property: { id: "casa", name: "Casa" },
  };

  const livre = montarFichas([base], new Map());
  assert.equal(candidatosAVoltar(livre, { hoje: "2030-12-01" }).length, 1, "candidato natural do réveillon");

  const restrito = montarFichas([base], new Map([["tel:13999990000", { restricted: true, restrictedReason: "x", notes: null }]]));
  assert.equal(candidatosAVoltar(restrito, { hoje: "2030-12-01" }).length, 0,
    "convidar de volta quem deu problema é o oposto do que a restrição serve");
});

test("liberar retira a restrição e fica registrado", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");
  await h.marcar("tel:13999990000", { restrito: true, motivo: "um motivo" });

  const liberado = await h.marcar("tel:13999990000", { restrito: false });
  assert.equal(liberado.body.hospede.restrito, false);
  assert.equal(liberado.body.hospede.motivoRestricao, null);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "guest", field: "restricted" }, orderBy: { createdAt: "asc" } });
  assert.equal(trilha.length, 2);
  assert.match(trilha[1].summary, /Restrição retirada/);
});

/* ─────────────────── quem pode voltar (h6) ─────────────────── */

test("quem passou o mesmo período no ano passado e não voltou entra na lista", async t => {
  const h = await harness(t);
  const { candidatosAVoltar, montarFichas } = h.load("src/lib/guests.ts");

  const reserva = (id, nome, telefone, checkIn, extra = {}) => ({
    id, code: "R" + id, guestName: nome, guestEmail: null, guestPhone: telefone,
    checkIn, checkOut: checkIn, nights: 5, totalAmount: 5000,
    status: "CHECKED_OUT", paymentStatus: "PAID", property: { id: "casa", name: "Casa" }, ...extra,
  });

  const reservas = [
    // Réveillon do ano passado: candidato para o fim deste ano.
    reserva("1", "Carlos", "13999990001", "2029-12-28"),
    // Já tem reserva futura: não há o que lembrar.
    reserva("2", "Joana", "13999990002", "2029-12-28"),
    reserva("2b", "Joana", "13999990002", "2030-12-28"),
    // Estadia em julho: fora da janela de 90 dias a partir de dezembro.
    reserva("3", "Pedro", "13999990003", "2029-07-10"),
  ];

  const candidatos = candidatosAVoltar(montarFichas(reservas, new Map()), { hoje: "2030-12-01", janelaDias: 90 });
  assert.equal(candidatos.map(c => c.nome).join(","), "Carlos");
  assert.equal(candidatos[0].equivalente, "2030-12-28");
  assert.equal(candidatos[0].dias, 27);
  assert.equal(candidatos[0].anoPassado.checkIn, "2029-12-28");

  // Em julho, Pedro é quem aparece.
  const emJulho = candidatosAVoltar(montarFichas(reservas, new Map()), { hoje: "2030-06-01", janelaDias: 90 });
  assert.equal(emJulho.map(c => c.nome).join(","), "Pedro");
});

test("a lista de quem pode voltar põe o mais próximo primeiro", async t => {
  const h = await harness(t);
  const { candidatosAVoltar, montarFichas } = h.load("src/lib/guests.ts");

  const reservas = [
    { id: "a", code: "RA", guestName: "Longe", guestEmail: null, guestPhone: "13999990001", checkIn: "2029-02-20", checkOut: "2029-02-22", nights: 2, totalAmount: 1000, status: "CHECKED_OUT", paymentStatus: "PAID", property: { id: "casa", name: "Casa" } },
    { id: "b", code: "RB", guestName: "Perto", guestEmail: null, guestPhone: "13999990002", checkIn: "2029-01-10", checkOut: "2029-01-12", nights: 2, totalAmount: 1000, status: "CHECKED_OUT", paymentStatus: "PAID", property: { id: "casa", name: "Casa" } },
  ];
  const candidatos = candidatosAVoltar(montarFichas(reservas, new Map()), { hoje: "2030-01-05", janelaDias: 90 });
  assert.equal(candidatos.map(c => c.nome).join(","), "Perto,Longe");
});

/* ─────────────── mensagem manual pelo painel (h4) ─────────────── */

test("a mensagem manual sai com o texto digitado e fica registrada", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  const r = await h.mandar({ reservaId: "r1", texto: "Olá Carlos! A chave fica no cofre, senha 1234." });
  assert.equal(r.res.status, 200);
  assert.equal(h.enviadas.length, 1);
  assert.equal(h.enviadas[0].message, "Olá Carlos! A chave fica no cofre, senha 1234.");

  const trilha = await h.prisma.auditLog.findMany({ where: { field: "mensagem" } });
  assert.equal(trilha.length, 1);
  assert.equal(trilha[0].after, "Olá Carlos! A chave fica no cofre, senha 1234.",
    "o texto enviado fica guardado: é o ponto todo");
  assert.match(trilha[0].summary, /Carlos Souza \(reserva RAAA1111\)/);
});

test("a mensagem manual exige destino conhecido, nunca um telefone solto", async t => {
  const h = await harness(t);
  await h.reserva("semTel", "RSEMTEL1", { telefone: null, email: "c@example.test" });

  assert.equal((await h.mandar({ texto: "oi" })).res.status, 400, "sem reserva nem hóspede");
  assert.equal((await h.mandar({ reservaId: "r1", texto: "" })).res.status, 400, "sem texto");
  assert.equal((await h.mandar({ reservaId: "inexistente", texto: "oi" })).res.status, 404);
  assert.equal((await h.mandar({ reservaId: "semTel", texto: "oi" })).res.status, 409, "hóspede sem telefone");
  // Telefone digitado solto não é aceito como destino.
  assert.equal((await h.mandar({ telefone: "13900000000", texto: "oi" })).res.status, 400);
  assert.equal(h.enviadas.length, 0);
});

test("proprietário não manda mensagem para hóspede", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.mandar({ reservaId: "r1", texto: "oi" })).res.status, 403);
  assert.equal(h.enviadas.length, 0);
});

/* ─────────────── pesquisa de satisfação (h5) ─────────────── */

test("o hóspede dá nota de 1 a 5 e pode corrigir depois", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { checkIn: "2020-01-02T00:00:00.000Z", checkOut: "2020-01-06T00:00:00.000Z" });

  const antes = await h.verAvaliacao("RAAA1111");
  assert.equal(antes.res.status, 200);
  assert.equal(antes.body.resposta, null);
  assert.equal(antes.body.reserva.imovel, "Casa dos Coqueiros");

  const r = await h.avaliar("RAAA1111", { nota: 5, comentario: "Casa impecável!" });
  assert.equal(r.res.status, 200);
  const salva = await h.prisma.reservation.findUniqueOrThrow({ where: { id: "r1" } });
  assert.equal(salva.reviewRating, 5);
  assert.equal(salva.reviewComment, "Casa impecável!");
  assert.ok(salva.reviewedAt);

  // Corrigir substitui, sem bater numa porta fechada.
  await h.avaliar("RAAA1111", { nota: 4, comentario: "Pensando melhor, 4." });
  const corrigida = await h.prisma.reservation.findUniqueOrThrow({ where: { id: "r1" } });
  assert.equal(corrigida.reviewRating, 4);
  assert.equal(corrigida.reviewComment, "Pensando melhor, 4.");
});

test("nota fora de 1 a 5 é recusada e nada é gravado", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { checkIn: "2020-01-02T00:00:00.000Z" });

  for (const nota of [0, 6, -1, 2.5, "cinco", null, undefined]) {
    const r = await h.avaliar("RAAA1111", { nota });
    assert.equal(r.res.status, 400, "recusa nota " + nota);
  }
  assert.equal((await h.prisma.reservation.findUniqueOrThrow({ where: { id: "r1" } })).reviewRating, null);
});

test("não se avalia antes da estadia, nem reserva cancelada, nem sem link válido", async t => {
  const h = await harness(t);
  await h.reserva("futura", "RFUT1111", { checkIn: "2099-01-02T00:00:00.000Z", checkOut: "2099-01-06T00:00:00.000Z" });
  await h.reserva("cancelada", "RCANC111", { checkIn: "2020-01-02T00:00:00.000Z", status: "CANCELLED" });

  assert.equal((await h.avaliar("RFUT1111", { nota: 5 })).res.status, 409);
  assert.equal((await h.avaliar("RCANC111", { nota: 5 })).res.status, 409);
  assert.equal((await h.avaliar("RNAOEXIS", { nota: 5 })).res.status, 404);

  h.guardaGuest.permitido = false;
  assert.equal((await h.avaliar("RFUT1111", { nota: 5 })).res.status, 403, "sem link válido não entra");
});

test("o comentário é limpo de caracteres de controle e cortado no limite", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { checkIn: "2020-01-02T00:00:00.000Z" });

  await h.avaliar("RAAA1111", { nota: 5, comentario: "linha 1\nlinha 2\u0000\u0007 fim" });
  const salva = await h.prisma.reservation.findUniqueOrThrow({ where: { id: "r1" } });
  assert.equal(salva.reviewComment, "linha 1\nlinha 2 fim", "quebra de linha fica, caractere de controle sai");

  await h.avaliar("RAAA1111", { nota: 5, comentario: "x".repeat(3000) });
  const cortada = await h.prisma.reservation.findUniqueOrThrow({ where: { id: "r1" } });
  assert.equal(cortada.reviewComment.length, 1500);
});

test("a nota pertence à estadia, e a média do hóspede sai das notas que ele deu", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { propertyId: "casa", checkIn: "2029-01-02T00:00:00.000Z", nota: 5 });
  await h.reserva("r2", "RBBB2222", { propertyId: "villa", checkIn: "2030-01-02T00:00:00.000Z", nota: 3 });
  await h.reserva("r3", "RCCC3333", { propertyId: "villa", checkIn: "2030-03-02T00:00:00.000Z" });

  const r = await h.listar();
  const [ficha] = r.body.hospedes;
  assert.equal(ficha.notaMedia, 4, "média de 5 e 3; a estadia sem nota não conta");

  const aberta = await h.verFicha("tel:13999990000");
  assert.equal(aberta.res.status, 200);
  assert.equal(aberta.body.avaliacoes.length, 2);
  assert.equal(aberta.body.avaliacoes.map(a => a.nota).sort().join(","), "3,5");
});

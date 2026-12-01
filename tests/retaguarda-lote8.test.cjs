/**
 * Facilidades da retaguarda, lote 8 — limpeza.
 *
 * Fotos do antes e depois, conferência item a item, agenda semanal e o aviso
 * de faxina sem diarista. Inclui os dois furos do fechamento que a revisão de
 * segurança apontou: antedatar pagamento para dentro do mês fechado e omitir a
 * data para escapar da trava.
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

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, cleaningCost: 120, commissionRate: 20, ownerId: "dono", maxGuests: 10, cleaningChecklist: JSON.stringify(["Trocar roupa de cama", "Limpar geladeira"]) } });
  await prisma.property.create({ data: { id: "praia", name: "Casa da Praia Grande", slug: "praia", address: "Rua Z", city: "Praia Grande", state: "SP", basePrice: 400, cleaningFee: 150, commissionRate: 20, ownerId: "dono", maxGuests: 6 } });

  await prisma.cleaner.create({ data: { id: "ana", name: "Synthetic Ana", phone: "13988880001", region: "Itanhaem", active: true } });
  await prisma.cleaner.create({ data: { id: "bia", name: "Synthetic Bia", phone: "13988880002", region: "Itanhaem", active: true } });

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

  const limpezas = load("src/app/api/cleanings/[id]/route.ts");
  const semana = load("src/app/api/cleanings/semana/route.ts");
  const reservas = load("src/app/api/reservations/route.ts");
  const financeiro = load("src/app/api/financial/[id]/route.ts");
  const fechamento = load("src/app/api/fechamento/route.ts");
  const repassesRota = load("src/app/api/repasses/route.ts");

  return {
    prisma, load,
    as(user) { state.user = user; },

    async faxina(id, extra = {}) {
      return prisma.cleaning.create({ data: {
        id, propertyId: extra.propertyId ?? "casa",
        cleanerId: extra.cleanerId === null ? null : (extra.cleanerId ?? "ana"),
        scheduledDate: new Date(extra.dia ?? "2026-12-03T12:00:00.000Z"),
        deadline: new Date(extra.prazo ?? "2026-12-03T16:00:00.000Z"),
        status: extra.status ?? "PENDING",
      } });
    },

    async atualizar(id, corpo) {
      const res = await limpezas.PATCH(pedido("/api/cleanings/" + id, corpo, "PATCH"), { params: { id } });
      return { res, body: await res.json() };
    },
    async verSemana(qs = "") {
      const res = await semana.GET(pedido("/api/cleanings/semana" + qs));
      return { res, body: await res.json() };
    },
    async criarReserva(corpo) {
      const res = await reservas.POST(pedido("/api/reservations", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async alterarLancamento(id, corpo) {
      const res = await financeiro.PATCH(pedido("/api/financial/" + id, corpo, "PATCH"), { params: { id } });
      return { res, body: await res.json() };
    },
    async fechar(ate) {
      const res = await fechamento.PUT(pedido("/api/fechamento", { ate }, "PUT"));
      return { res, body: await res.json() };
    },
    async pagarRepasse(corpo) {
      const res = await repassesRota.POST(pedido("/api/repasses", corpo, "POST"));
      return { res, body: await res.json() };
    },

    async cotar(propertyId, checkIn, checkOut, hospedes = 2) {
      const { calculateReservationQuote, parseReservationStay } = load("src/lib/pricing.ts");
      const imovel = await prisma.property.findUniqueOrThrow({
        where: { id: propertyId }, include: { pricingRules: { where: { active: true } } },
      });
      const estadia = parseReservationStay(checkIn, checkOut);
      return calculateReservationQuote(imovel, estadia.checkIn, estadia.checkOut, hospedes);
    },
  };
}

/* ─────────────── conferência item a item (l2) ─────────────── */

test("o modelo de conferência do imóvel é copiado e marcado item a item", async t => {
  const h = await harness(t);
  await h.faxina("f1");

  const r = await h.atualizar("f1", {
    checklist: [
      { item: "Trocar roupa de cama", ok: true },
      { item: "Limpar geladeira", ok: false },
    ],
  });
  assert.equal(r.res.status, 200);

  const salva = await h.prisma.cleaning.findUniqueOrThrow({ where: { id: "f1" } });
  const conferida = JSON.parse(salva.checklist);
  assert.equal(conferida.length, 2);
  assert.equal(conferida[0].item, "Trocar roupa de cama");
  assert.equal(conferida[0].ok, true);
  assert.ok(conferida[0].at, "item marcado guarda quando foi marcado");
  assert.equal(conferida[1].ok, false);
  assert.equal(conferida[1].at, null, "item não marcado não ganha data");
});

test("conferência torta é recusada e nada é gravado", async t => {
  const h = await harness(t);
  await h.faxina("f1");

  for (const checklist of [
    "não é lista",
    [{ item: "" }],
    [{ ok: true }],
    Array.from({ length: 90 }, (_, i) => ({ item: "item " + i, ok: true })),
  ]) {
    const r = await h.atualizar("f1", { checklist });
    assert.equal(r.res.status, 400, "recusa " + JSON.stringify(checklist).slice(0, 40));
  }
  assert.equal((await h.prisma.cleaning.findUniqueOrThrow({ where: { id: "f1" } })).checklist, "[]");
});

/* ─────────────── fotos do antes e depois (l1) ─────────────── */

test("o PATCH da limpeza não aceita foto: nem gravar URL, nem apagar sem rastro", async t => {
  const h = await harness(t);
  await h.faxina("f1");
  await h.prisma.cleaning.update({
    where: { id: "f1" },
    data: {
      photosBefore: JSON.stringify([{ url: "/api/cleanings/f1/photos/a.webp", thumb: "/api/cleanings/f1/photos/a-thumb.webp", at: new Date().toISOString() }]),
      photos: JSON.stringify([{ url: "/api/cleanings/f1/photos/d.webp", thumb: "/api/cleanings/f1/photos/d-thumb.webp", at: new Date().toISOString() }]),
    },
  });

  // Gravar URL arbitrária: a tela depois carregaria isso num <img>.
  const urlQualquer = await h.atualizar("f1", {
    photos: [{ url: "http://sitio-de-fora/x.webp", thumb: "http://sitio-de-fora/x.webp", at: new Date().toISOString() }],
  });
  assert.equal(urlQualquer.res.status, 400);
  assert.match(urlQualquer.body.error, /porta de fotos/i);

  // Apagar mandando uma lista menor, sem passar pelo registro de auditoria.
  const apagandoEscondido = await h.atualizar("f1", { photosBefore: [] });
  assert.equal(apagandoEscondido.res.status, 400);

  const intacta = await h.prisma.cleaning.findUniqueOrThrow({ where: { id: "f1" } });
  const { lerFotos } = h.load("src/lib/inventory-photos.ts");
  assert.equal(lerFotos(intacta.photosBefore).length, 1, "nada foi apagado");
  assert.equal(lerFotos(intacta.photos)[0].url, "/api/cleanings/f1/photos/d.webp", "nenhuma URL de fora entrou");
  assert.equal(await h.prisma.auditLog.count({ where: { entity: "cleaning" } }), 0, "nem rastro, porque nada aconteceu");

  // A conferência e a situação continuam passando pelo PATCH.
  assert.equal((await h.atualizar("f1", { status: "DONE" })).res.status, 200);
});

test("o limite de fotos é conferido no mesmo valor em que se escreve", async t => {
  const h = await harness(t);
  const fonte = fs.readFileSync(path.join(root, "src/app/api/cleanings/[id]/photos/route.ts"), "utf8");
  // Duas fotos enviadas ao mesmo tempo passariam as duas por uma checagem feita
  // antes da transação.
  const dentro = fonte.slice(fonte.indexOf("prisma.$transaction"));
  assert.match(dentro, /anteriores.length >= MAX_FOTOS_POR_ITEM/,
    "o limite tem de ser conferido dentro da transação");
  // O bloco que recebe o erro da transação tem de apagar o arquivo do disco.
  const aposFalha = fonte.slice(fonte.indexOf("} catch (erro) {", fonte.indexOf("prisma.$transaction")));
  assert.ok(aposFalha.includes("unlink"),
    "foto recusada depois de escrita tem de sair do disco, senão vira lixo órfão");
  assert.ok(aposFalha.includes("LimiteDeFotos"), "e o limite responde 400, não 500");
});

test("a foto de faxina é servida por porta autenticada, não pela pública de /api/files", async t => {
  const h = await harness(t);
  const fonte = fs.readFileSync(path.join(root, "src/app/api/cleanings/[id]/photos/route.ts"), "utf8");

  // /api/files é público de propósito: é por ele que a galeria do site mostra
  // as fotos dos imóveis. Foto de faxina mostra o interior da casa logo depois
  // da estadia de alguém, e um link desses vazado fica aberto para sempre.
  assert.doesNotMatch(fonte, /\/api\/files\//, "a URL da foto não pode apontar para a rota pública");
  assert.match(fonte, /\/api\/cleanings\/\$\{params\.id\}\/photos/, "aponta para a porta própria");

  const servidor = fs.readFileSync(path.join(root, "src/app/api/cleanings/[id]/photos/[filename]/route.ts"), "utf8");
  assert.match(servidor, /getAuthUser/, "a porta exige sessão");
  assert.match(servidor, /ADMIN", "TEAM/, "e é operação interna");
  assert.match(servidor, /referenciadas\.includes\(nome\)/,
    "serve só o arquivo que o registro referencia: senão o id da faxina daria acesso à pasta");
  assert.match(servidor, /private, no-store/, "não fica em cache público");
});

/* ─────────────── faxina sem diarista (l6) ─────────────── */

test("reserva em cidade sem diarista cria aviso, mas não é recusada", async t => {
  const h = await harness(t);
  const cotacao = await h.cotar("praia", "2027-02-10", "2027-02-13");

  const r = await h.criarReserva({
    propertyId: "praia", guestName: "Joana Pereira", guestPhone: "13999990000",
    guestCount: 2, checkIn: "2027-02-10", checkOut: "2027-02-13",
    expectedTotal: cotacao.totalAmount,
  });
  assert.equal(r.res.status, 201, JSON.stringify(r.body));

  const faxina = await h.prisma.cleaning.findFirstOrThrow({ where: { propertyId: "praia" } });
  assert.equal(faxina.cleanerId, null, "nenhuma diarista ativa atende Praia Grande");

  const avisos = await h.prisma.notification.findMany({ where: { type: "CLEANING_UNASSIGNED" } });
  assert.equal(avisos.length, 1, "o aviso existe: senão a descoberta é no dia do check-out, com a casa suja");
  assert.match(avisos[0].message, /Praia Grande/);
  assert.equal(JSON.parse(avisos[0].data).cleaningId, faxina.id);
});

test("reserva em cidade coberta não gera aviso", async t => {
  const h = await harness(t);
  const cotacao = await h.cotar("casa", "2027-02-10", "2027-02-13");

  const r = await h.criarReserva({
    propertyId: "casa", guestName: "Joana Pereira", guestPhone: "13999990000",
    guestCount: 2, checkIn: "2027-02-10", checkOut: "2027-02-13",
    expectedTotal: cotacao.totalAmount,
  });
  assert.equal(r.res.status, 201);

  const faxina = await h.prisma.cleaning.findFirstOrThrow({ where: { propertyId: "casa" } });
  assert.ok(faxina.cleanerId, "Ana atende Itanhaém");
  assert.equal(await h.prisma.notification.count({ where: { type: "CLEANING_UNASSIGNED" } }), 0);
});

/* ─────────────── agenda semanal (l5) ─────────────── */

test("a agenda mostra a semana de segunda a domingo e a carga de cada diarista", async t => {
  const h = await harness(t);
  // 2026-12-03 é quinta; a semana vai de 30/11 (segunda) a 06/12 (domingo).
  await h.faxina("f1", { dia: "2026-12-03T12:00:00.000Z", cleanerId: "ana" });
  await h.faxina("f2", { dia: "2026-12-04T12:00:00.000Z", cleanerId: "ana" });
  await h.faxina("f3", { dia: "2026-12-05T12:00:00.000Z", cleanerId: "bia", status: "DONE" });
  // Fora da semana.
  await h.faxina("f4", { dia: "2026-12-20T12:00:00.000Z", cleanerId: "ana" });

  const r = await h.verSemana("?de=2026-12-03");
  assert.equal(r.res.status, 200);
  assert.equal(r.body.semana.segunda, "2026-11-30");
  assert.equal(r.body.semana.domingo, "2026-12-06");
  assert.equal(r.body.semana.dias.length, 7);

  assert.deepEqual(r.body.linhas.map(l => l.id).sort(), ["f1", "f2", "f3"]);
  assert.equal(r.body.resumo.total, 3);
  assert.equal(r.body.resumo.concluidas, 1);
  assert.equal(r.body.resumo.abertas, 2);

  const porNome = Object.fromEntries(r.body.diaristas.map(d => [d.diarista.name, d]));
  assert.equal(porNome["Synthetic Ana"].abertas, 2);
  assert.equal(porNome["Synthetic Bia"].concluidas, 1);
  assert.equal(porNome["Synthetic Ana"].porDia["2026-12-03"], 1);
  // Quem tem mais em aberto aparece primeiro: é quem está sobrecarregado.
  assert.equal(r.body.diaristas[0].diarista.name, "Synthetic Ana");
});

test("faxina atrasada de semana passada continua na agenda desta semana", async t => {
  const h = await harness(t);
  await h.faxina("atrasada", { dia: "2026-11-20T12:00:00.000Z", status: "PENDING" });
  await h.faxina("prontaAntes", { dia: "2026-11-20T12:00:00.000Z", status: "DONE" });

  const r = await h.verSemana("?de=2026-12-03");
  assert.deepEqual(r.body.linhas.map(l => l.id), ["atrasada"],
    "a de outra semana que ficou pendente entra; a que foi feita, não");
  assert.equal(r.body.linhas[0].atrasadaDeAntes, true);
  assert.equal(r.body.linhas[0].diaNaGrade, "2026-11-30", "entra no primeiro dia da grade, senão não aparece");
  assert.equal(r.body.resumo.atrasadas, 1);
});

test("a agenda aponta as cidades sem cobertura de diarista", async t => {
  const h = await harness(t);
  await h.faxina("semNinguem", { propertyId: "praia", cleanerId: null, dia: "2026-12-03T12:00:00.000Z" });
  await h.faxina("comAna", { propertyId: "casa", cleanerId: "ana", dia: "2026-12-03T12:00:00.000Z" });

  const r = await h.verSemana("?de=2026-12-03");
  assert.equal(r.body.resumo.semDiarista, 1);
  assert.deepEqual(r.body.resumo.cidadesSemCobertura, ["Praia Grande"],
    "é o que falta cadastrar, e a tela consegue dizer qual");
});

test("faxina concluída sem diarista não entra na conta de sem cobertura", async t => {
  const h = await harness(t);
  await h.faxina("f1", { cleanerId: null, status: "DONE", dia: "2026-12-03T12:00:00.000Z" });
  const r = await h.verSemana("?de=2026-12-03");
  assert.equal(r.body.resumo.semDiarista, 0, "já foi feita: não é problema a resolver");
});

test("proprietário não vê a agenda da equipe", async t => {
  const h = await harness(t);
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.verSemana("?de=2026-12-03")).res.status, 403);
});

/* ───── furos do fechamento que a revisão de segurança apontou ───── */

test("não se antedata um pagamento para dentro do mês fechado", async t => {
  const h = await harness(t);
  // Lançamento de dezembro, que está aberto.
  await h.prisma.financialTransaction.create({ data: {
    id: "t1", propertyId: "casa", type: "EXPENSE", category: "MAINTENANCE",
    description: "Troca de chuveiro", amount: 300,
    dueDate: new Date("2026-12-10T00:00:00.000Z"), isPaid: false,
  } });
  assert.equal((await h.fechar("2026-03-31")).res.status, 200);

  // Alterar normalmente, em dezembro: passa.
  assert.equal((await h.alterarLancamento("t1", { description: "Chuveiro novo" })).res.status, 200);

  // Marcar como pago com data DENTRO de março: era o furo. A primeira checagem
  // olhava só o lançamento como estava, e ele era de dezembro.
  const antedatado = await h.alterarLancamento("t1", { isPaid: true, paidAt: "2026-03-15T00:00:00.000Z" });
  assert.equal(antedatado.res.status, 409);
  assert.match(antedatado.body.error, /fechado até 31\/03\/2026/);
  assert.equal((await h.prisma.financialTransaction.findUniqueOrThrow({ where: { id: "t1" } })).isPaid, false);

  // Mudar o vencimento para dentro do período fechado também não passa.
  const vencimento = await h.alterarLancamento("t1", { dueDate: "2026-02-01T00:00:00.000Z" });
  assert.equal(vencimento.res.status, 409);

  // Com data fora do período, continua funcionando.
  const valido = await h.alterarLancamento("t1", { isPaid: true, paidAt: "2026-12-11T00:00:00.000Z" });
  assert.equal(valido.res.status, 200);
});

test("omitir a data do pagamento não escapa da trava: vale a data efetiva", async t => {
  const h = await harness(t);
  const { assertAberto, FechamentoError } = h.load("src/lib/fechamento.ts");

  // Com o mês de hoje fechado, pagar "sem data" significa pagar hoje — e hoje
  // está dentro do período. O null anterior fazia a trava passar batido.
  const hoje = new Date().toISOString().slice(0, 10);
  await h.prisma.setting.create({ data: { key: "financeiro_fechado_ate", value: hoje } });

  await assert.rejects(
    () => assertAberto(h.prisma, { paidAt: new Date(), createdAt: null }, "registrar"),
    (erro) => erro instanceof FechamentoError,
    "a data efetiva cai no período fechado",
  );

  // E a chamada real do repasse usa a data efetiva, não null.
  const fonte = fs.readFileSync(path.join(root, "src/lib/repasse.ts"), "utf8");
  assert.match(fonte, /assertAberto\(tx, \{ paidAt: input\.paidAt \?\? new Date\(\)/,
    "omitir paidAt significa hoje, não 'sem competência'");
  const comissao = fs.readFileSync(path.join(root, "src/lib/commission.ts"), "utf8");
  assert.match(comissao, /assertAberto\(tx, \{ paidAt: input\.paidAt \?\? new Date\(\)/);
});

test("quitar obrigação antiga depois de fechar o mês dela continua possível", async t => {
  const h = await harness(t);
  // A trava é sobre a data do PAGAMENTO, não sobre o vencimento do lançamento:
  // travar pelo vencimento impediria para sempre de pagar uma conta velha.
  await h.prisma.financialTransaction.create({ data: {
    id: "rep1", propertyId: "casa", type: "EXPENSE", category: "OWNER_REPASSE",
    description: "Repasse de março", amount: 1000,
    dueDate: new Date("2026-03-10T00:00:00.000Z"), isPaid: false,
  } });
  assert.equal((await h.fechar("2026-03-31")).res.status, 200);

  const pago = await h.pagarRepasse({
    transactionIds: ["rep1"], method: "PIX", paidAt: "2026-11-20T12:00:00.000Z",
  });
  assert.equal(pago.res.status, 200, JSON.stringify(pago.body));
  assert.equal((await h.prisma.financialTransaction.findUniqueOrThrow({ where: { id: "rep1" } })).isPaid, true);
});

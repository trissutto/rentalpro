/**
 * Facilidades da retaguarda, lote 6 — preços.
 *
 * Preço dia a dia, comparação entre imóveis e cópia de regras. Banco sintético.
 *
 * O que estes testes mais protegem: o calendário e a grade têm de mostrar o
 * MESMO preço que a cotação de uma reserva cobraria. Duas contas de preço no
 * sistema é o caminho para uma tela dizer um valor e a reserva cobrar outro.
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

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, commissionRate: 20, ownerId: "dono", idealGuests: 4, maxGuests: 10 } });
  await prisma.property.create({ data: { id: "villa", name: "Villa Mare", slug: "villa", address: "Rua B", city: "Itanhaem", state: "SP", basePrice: 1000, cleaningFee: 200, commissionRate: 20, ownerId: "dono", idealGuests: 2, maxGuests: 6 } });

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

  const calendario = load("src/app/api/pricing/calendar/route.ts");
  const comparar = load("src/app/api/pricing/compare/route.ts");
  const copiar = load("src/app/api/pricing-rules/copy/route.ts");
  const regras = load("src/app/api/pricing-rules/route.ts");
  const regra = load("src/app/api/pricing-rules/[id]/route.ts");

  return {
    prisma, load,
    as(user) { state.user = user; },

    async verCalendario(qs) {
      const res = await calendario.GET(pedido("/api/pricing/calendar" + qs));
      return { res, body: await res.json() };
    },
    async definirPreco(corpo) {
      const res = await calendario.PUT(pedido("/api/pricing/calendar", corpo, "PUT"));
      return { res, body: await res.json() };
    },
    async comparar(qs) {
      const res = await comparar.GET(pedido("/api/pricing/compare" + qs));
      return { res, body: await res.json() };
    },
    async copiar(corpo) {
      const res = await copiar.POST(pedido("/api/pricing-rules/copy", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async criarRegra(corpo) {
      const res = await regras.POST(pedido("/api/pricing-rules", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async listarRegras(qs = "") {
      const res = await regras.GET(pedido("/api/pricing-rules" + qs));
      return { res, body: await res.json() };
    },
    async alterarRegra(id, corpo) {
      const res = await regra.PUT(pedido("/api/pricing-rules/" + id, corpo, "PUT"), { params: { id } });
      return { res, body: await res.json() };
    },
    async apagarRegra(id) {
      const res = await regra.DELETE(pedido("/api/pricing-rules/" + id, undefined, "DELETE"), { params: { id } });
      return { res, body: await res.json() };
    },
  };
}

/* ───────────────────── preço dia a dia (i4) ───────────────────── */

test("o calendário mostra o preço base quando não há regra", async t => {
  const h = await harness(t);
  const r = await h.verCalendario("?propertyId=casa&de=2030-03-01&ate=2030-03-05");
  assert.equal(r.res.status, 200);
  assert.equal(r.body.dias.length, 5);
  assert.equal(r.body.dias.every(dia => dia.preco === 500), true);
  assert.equal(r.body.dias.every(dia => dia.regra === null && !dia.manual), true);
  assert.equal(r.body.resumo.menor, 500);
  assert.equal(r.body.resumo.maior, 500);
});

test("pôr o preço de um dia cria uma regra de um dia só, que vence as outras", async t => {
  const h = await harness(t);

  // Regra de fim de semana: +50%.
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5, priority: 10 });

  // 2030-03-02 é sábado.
  const antes = await h.verCalendario("?propertyId=casa&de=2030-03-02&ate=2030-03-02");
  assert.equal(antes.body.dias[0].preco, 750, "a regra de fim de semana valeu");
  assert.equal(antes.body.dias[0].manual, false);

  const posto = await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1200 });
  assert.equal(posto.res.status, 200);
  assert.equal(posto.body.alterados, 1);

  const depois = await h.verCalendario("?propertyId=casa&de=2030-03-02&ate=2030-03-02");
  assert.equal(depois.body.dias[0].preco, 1200, "o preço à mão vence a regra de fim de semana");
  assert.equal(depois.body.dias[0].manual, true);

  // A regra aparece na lista: é onde alguém vai procurar depois.
  const lista = await h.listarRegras("?propertyId=casa");
  const doDia = lista.body.rules.find(regra => regra.name.includes("02/03/2030"));
  assert.ok(doDia, "a regra do dia aparece na lista de regras");
  assert.equal(doDia.priceType, "FIXED");
  assert.equal(doDia.value, 1200);
});

test("o preço do calendário é o MESMO que a cotação de uma reserva cobra", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5, priority: 10 });
  await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1200 });

  const { calculateReservationQuote, parseReservationStay } = h.load("src/lib/pricing.ts");
  const imovel = await h.prisma.property.findUniqueOrThrow({
    where: { id: "casa" }, include: { pricingRules: { where: { active: true } } },
  });
  const estadia = parseReservationStay("2030-03-01", "2030-03-03");
  const cotacao = calculateReservationQuote(imovel, estadia.checkIn, estadia.checkOut, 2);

  const calendario = await h.verCalendario("?propertyId=casa&de=2030-03-01&ate=2030-03-03");
  const somaDoCalendario = calendario.body.dias.reduce((soma, dia) => soma + dia.preco, 0);

  // A cotação soma as diárias e acrescenta a limpeza.
  assert.equal(cotacao.totalAmount, somaDoCalendario + imovel.cleaningFee,
    "calendário e cotação precisam sair da mesma conta");
});

test("limpar devolve o dia às regras automáticas, sem deixar regra atravessada", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5, priority: 10 });
  await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1200 });

  const limpo = await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: null });
  assert.equal(limpo.res.status, 200);
  assert.equal(limpo.body.alterados, 1);

  const depois = await h.verCalendario("?propertyId=casa&de=2030-03-02&ate=2030-03-02");
  assert.equal(depois.body.dias[0].preco, 750, "voltou para a regra de fim de semana");
  assert.equal(depois.body.dias[0].manual, false);

  const lista = await h.listarRegras("?propertyId=casa");
  assert.equal(lista.body.rules.filter(regra => regra.name.includes("Preço do dia")).length, 0,
    "a regra do dia foi apagada, não desligada: regra morta na lista só confunde");
});

test("pôr o mesmo preço duas vezes não cria duas regras do mesmo dia", async t => {
  const h = await harness(t);
  await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1200 });
  const repetido = await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1200 });
  assert.equal(repetido.body.alterados, 0, "nada mudou, nada foi gravado");

  const alterado = await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1500 });
  assert.equal(alterado.body.alterados, 1);

  const regras = await h.prisma.pricingRule.findMany({ where: { propertyId: "casa", type: "CUSTOM" } });
  assert.equal(regras.length, 1, "uma regra por dia: prioridade empatada deixaria o preço indeterminado");
  assert.equal(regras[0].value, 1500);
});

test("vários dias de uma vez, e o limite protege contra pedido absurdo", async t => {
  const h = await harness(t);
  const dias = ["2030-12-28", "2030-12-29", "2030-12-30", "2030-12-31", "2031-01-01"];

  const r = await h.definirPreco({ propertyId: "casa", dias, preco: 2000 });
  assert.equal(r.res.status, 200);
  assert.equal(r.body.alterados, 5);

  const calendario = await h.verCalendario("?propertyId=casa&de=2030-12-28&ate=2030-12-31");
  assert.equal(calendario.body.dias.every(dia => dia.preco === 2000), true);

  const demais = await h.definirPreco({ propertyId: "casa", dias: Array.from({ length: 70 }, (_, i) => `2030-0${1 + Math.floor(i / 28)}-${String((i % 28) + 1).padStart(2, "0")}`), preco: 100 });
  assert.equal(demais.res.status, 400);
});

test("preço inválido é recusado e nada é gravado", async t => {
  const h = await harness(t);
  for (const preco of [0, -100, "muito caro", 2_000_000]) {
    const r = await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco });
    assert.equal(r.res.status, 400, "recusa " + preco);
  }
  for (const dia of ["02/03/2030", "2030-13-45", "", null]) {
    const r = await h.definirPreco({ propertyId: "casa", dia, preco: 1000 });
    assert.equal(r.res.status, 400, "recusa data " + dia);
  }
  assert.equal(await h.prisma.pricingRule.count(), 0);
});

test("o calendário marca o que está reservado e bloqueado", async t => {
  const h = await harness(t);
  await h.prisma.reservation.create({ data: {
    id: "r1", code: "RAAA1111", propertyId: "casa", guestName: "Joana Pereira",
    checkIn: new Date("2030-03-10T00:00:00.000Z"), checkOut: new Date("2030-03-12T00:00:00.000Z"),
    nights: 2, totalAmount: 1500, status: "CONFIRMED",
  } });
  await h.prisma.dateBlock.create({ data: {
    propertyId: "casa", startDate: new Date("2030-03-20T00:00:00.000Z"), endDate: new Date("2030-03-21T00:00:00.000Z"),
    reason: "Reforma", type: "MANUAL",
  } });

  const r = await h.verCalendario("?propertyId=casa&de=2030-03-09&ate=2030-03-22");
  const porDia = Object.fromEntries(r.body.dias.map(dia => [dia.dia, dia]));
  assert.equal(porDia["2030-03-09"].situacao, "livre");
  assert.equal(porDia["2030-03-10"].situacao, "reservado");
  assert.equal(porDia["2030-03-10"].code, "RAAA1111");
  assert.equal(porDia["2030-03-20"].situacao, "bloqueado");
  assert.equal(r.body.resumo.ocupados, 5, "3 dias de reserva (inclusive) e 2 de bloqueio");
});

test("reserva cancelada não ocupa o calendário", async t => {
  const h = await harness(t);
  await h.prisma.reservation.create({ data: {
    id: "r1", code: "RCANC111", propertyId: "casa", guestName: "Joana",
    checkIn: new Date("2030-03-10T00:00:00.000Z"), checkOut: new Date("2030-03-12T00:00:00.000Z"),
    nights: 2, totalAmount: 1500, status: "CANCELLED",
  } });
  const r = await h.verCalendario("?propertyId=casa&de=2030-03-10&ate=2030-03-10");
  assert.equal(r.body.dias[0].situacao, "livre");
});

test("o preço do dia fica na auditoria, com o antes e o depois", async t => {
  const h = await harness(t);
  await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1200 });
  await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1500 });
  await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: null });

  const trilha = await h.prisma.auditLog.findMany({
    where: { entity: "property", field: "preco:2030-03-02" }, orderBy: { createdAt: "asc" },
  });
  assert.equal(trilha.length, 3);
  assert.equal(trilha[0].action, "create");
  assert.match(trilha[0].summary, /regra automática → R\$\s*1\.200,00/);
  assert.equal(trilha[1].action, "update");
  assert.match(trilha[1].summary, /1\.200,00 → R\$\s*1\.500,00/);
  assert.equal(trilha[2].action, "delete");
  assert.match(trilha[2].summary, /volta às regras/);
});

test("proprietário não define preço, nem lê o calendário de preços", async t => {
  const h = await harness(t);
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.verCalendario("?propertyId=casa&de=2030-03-01&ate=2030-03-05")).res.status, 403);
  assert.equal((await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1 })).res.status, 403);
  assert.equal(await h.prisma.pricingRule.count(), 0);
});

/* ───────────────────── regras de preço: portas ───────────────────── */

test("proprietário não cria, altera nem apaga regra de preço", async t => {
  const h = await harness(t);
  const criada = await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5 });
  assert.equal(criada.res.status, 201);

  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.criarRegra({ propertyId: "villa", name: "x", type: "WEEKEND", priceType: "MULTIPLIER", value: 2 })).res.status, 403);
  assert.equal((await h.alterarRegra(criada.body.rule.id, { value: 5 })).res.status, 403);
  assert.equal((await h.apagarRegra(criada.body.rule.id)).res.status, 403);

  // Mas lê as regras dos imóveis dele.
  const lista = await h.listarRegras();
  assert.equal(lista.res.status, 200);
  assert.equal(lista.body.rules.length, 1);

  const intacta = await h.prisma.pricingRule.findUniqueOrThrow({ where: { id: criada.body.rule.id } });
  assert.equal(intacta.value, 1.5);
});

test("valor fora da faixa é recusado: 0,1 no lugar de 1,0 cobraria errado em toda cotação", async t => {
  const h = await harness(t);
  const base = { propertyId: "casa", name: "Teste", type: "WEEKEND", priceType: "MULTIPLIER" };

  for (const value of [0, -1, 25, "muito"]) {
    const r = await h.criarRegra({ ...base, value });
    assert.equal(r.res.status, 400, "recusa multiplicador " + value);
  }
  assert.equal((await h.criarRegra({ ...base, priceType: "FIXED", value: 2_000_000 })).res.status, 400);
  assert.equal((await h.criarRegra({ ...base, value: 1.5, type: "INVENTADO" })).res.status, 400);
  assert.equal((await h.criarRegra({ ...base, value: 1.5, priceType: "INVENTADO" })).res.status, 400);
  assert.equal((await h.criarRegra({ ...base, value: 1.5, daysOfWeek: [9] })).res.status, 400);
  assert.equal((await h.criarRegra({ ...base, value: 1.5, startDate: "2030-03-10", endDate: "2030-03-01" })).res.status, 400);
  assert.equal((await h.criarRegra({ ...base, propertyId: "nao-existe", value: 1.5 })).res.status, 404);
  assert.equal(await h.prisma.pricingRule.count(), 0);
});

test("alterar regra mantém o que não foi enviado e fica na auditoria", async t => {
  const h = await harness(t);
  const criada = await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5, priority: 10 });

  // A tela manda só `active` quando liga ou desliga a regra.
  const desligada = await h.alterarRegra(criada.body.rule.id, { active: false });
  assert.equal(desligada.res.status, 200);
  assert.equal(desligada.body.rule.value, 1.5, "o valor não foi perdido");
  assert.equal(desligada.body.rule.name, "Fim de semana");
  assert.equal(desligada.body.rule.active, false);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "property", field: "regra de preco" } });
  assert.ok(trilha.some(linha => /desligada/.test(String(linha.after))));
});

/* ───────────── comparação entre imóveis (i5) ───────────── */

test("a grade compara os imóveis dia a dia, com média, menor e maior", async t => {
  const h = await harness(t);
  const r = await h.comparar("?de=2030-03-01&ate=2030-03-03");
  assert.equal(r.res.status, 200);
  assert.equal(r.body.linhas.length, 2);

  const porNome = Object.fromEntries(r.body.linhas.map(linha => [linha.imovel.name, linha]));
  assert.equal(porNome["Casa dos Coqueiros"].media, 500);
  assert.equal(porNome["Villa Mare"].media, 1000);
  assert.equal(porNome["Casa dos Coqueiros"].periodo, 1500, "3 diárias");

  // Por pessoa na capacidade ideal: a casa de 4 sai mais barata por cabeça.
  assert.equal(porNome["Casa dos Coqueiros"].porPessoa, 125);
  assert.equal(porNome["Villa Mare"].porPessoa, 500);

  assert.equal(r.body.porDia.length, 3);
  assert.equal(r.body.porDia[0].media, 750, "média do dia entre os dois imóveis");
  assert.equal(r.body.porDia[0].menor, 500);
  assert.equal(r.body.porDia[0].maior, 1000);
});

test("imóvel arquivado fica fora da grade, a menos que se peça", async t => {
  const h = await harness(t);
  await h.prisma.property.update({ where: { id: "villa" }, data: { active: false } });

  assert.equal((await h.comparar("?de=2030-03-01&ate=2030-03-03")).body.linhas.length, 1);
  assert.equal((await h.comparar("?de=2030-03-01&ate=2030-03-03&incluirArquivados=1")).body.linhas.length, 2);
});

test("a grade tem limite de período e recusa data torta", async t => {
  const h = await harness(t);
  assert.equal((await h.comparar("?de=2030-01-01&ate=2030-12-31")).res.status, 400);
  assert.equal((await h.comparar("?de=2030-03-10&ate=2030-03-01")).res.status, 400);
  assert.equal((await h.comparar("?de=01/03/2030&ate=2030-03-05")).res.status, 400);
  assert.equal((await h.comparar("")).res.status, 400);
});

test("proprietário não compara preços de imóveis alheios", async t => {
  const h = await harness(t);
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.comparar("?de=2030-03-01&ate=2030-03-03")).res.status, 403);
});

/* ───────────── copiar regras de preço (i6) ───────────── */

test("copiar leva as regras de multiplicador e deixa as de valor fixo de fora", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5, priority: 10 });
  await h.criarRegra({ propertyId: "casa", name: "Réveillon", type: "HOLIDAY", startDate: "2030-12-28", endDate: "2031-01-02", priceType: "FIXED", value: 1200, priority: 50 });

  const r = await h.copiar({ origemId: "casa", destinoIds: ["villa"] });
  assert.equal(r.res.status, 200);
  assert.equal(r.body.copiadas, 1, "só a de multiplicador");
  assert.match(r.body.aviso, /NÃO foram copiadas/);

  const naVilla = await h.prisma.pricingRule.findMany({ where: { propertyId: "villa" } });
  assert.equal(naVilla.length, 1);
  assert.equal(naVilla[0].name, "Fim de semana");
  assert.equal(naVilla[0].value, 1.5);

  // O multiplicador vale igual: aplica sobre a base de cada casa.
  const calendario = await h.verCalendario("?propertyId=villa&de=2030-03-02&ate=2030-03-02");
  assert.equal(calendario.body.dias[0].preco, 1500, "1000 de base × 1,5");
});

test("copiar valor fixo precisa ser pedido, e a resposta avisa sobre a base diferente", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Réveillon", type: "HOLIDAY", startDate: "2030-12-28", endDate: "2031-01-02", priceType: "FIXED", value: 1200, priority: 50 });

  const semPedir = await h.copiar({ origemId: "casa", destinoIds: ["villa"] });
  assert.equal(semPedir.res.status, 409, "só havia regra de valor fixo");
  assert.equal(await h.prisma.pricingRule.count({ where: { propertyId: "villa" } }), 0);

  const pedindo = await h.copiar({ origemId: "casa", destinoIds: ["villa"], incluirValorFixo: true });
  assert.equal(pedindo.res.status, 200);
  assert.match(pedindo.body.aviso, /valor em reais de Casa dos Coqueiros/);
  assert.match(pedindo.body.aviso, /Revise/);
  assert.equal(await h.prisma.pricingRule.count({ where: { propertyId: "villa" } }), 1);
});

test("preço de dia nunca é copiado, nem apagado pelo destino", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5, priority: 10 });
  await h.definirPreco({ propertyId: "casa", dia: "2030-03-02", preco: 1200 });
  await h.definirPreco({ propertyId: "villa", dia: "2030-07-15", preco: 3000 });

  const r = await h.copiar({ origemId: "casa", destinoIds: ["villa"], substituir: true });
  assert.equal(r.res.status, 200);
  assert.equal(r.body.copiadas, 1, "o preço do dia da origem não é política de preço");

  const naVilla = await h.prisma.pricingRule.findMany({ where: { propertyId: "villa" } });
  assert.equal(naVilla.length, 2, "a regra copiada e o preço de dia que a villa já tinha");
  assert.ok(naVilla.some(regra => regra.name.includes("15/07/2030")),
    "o preço de dia do destino não é apagado por substituir: é decisão sobre uma data daquela casa");
});

test("substituir apaga só as regras automáticas do destino", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana casa", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5 });
  await h.criarRegra({ propertyId: "villa", name: "Regra antiga da villa", type: "SEASON", priceType: "MULTIPLIER", value: 1.2 });

  const r = await h.copiar({ origemId: "casa", destinoIds: ["villa"], substituir: true });
  assert.equal(r.body.destinos[0].apagadas, 1);

  const naVilla = await h.prisma.pricingRule.findMany({ where: { propertyId: "villa" } });
  assert.equal(naVilla.length, 1);
  assert.equal(naVilla[0].name, "Fim de semana casa");
});

test("copiar é só do administrador e recusa pedidos sem sentido", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5 });

  assert.equal((await h.copiar({ origemId: "casa", destinoIds: ["casa"] })).res.status, 400, "destino igual à origem");
  assert.equal((await h.copiar({ origemId: "casa", destinoIds: [] })).res.status, 400);
  assert.equal((await h.copiar({ origemId: "nao-existe", destinoIds: ["villa"] })).res.status, 404);
  assert.equal((await h.copiar({ origemId: "casa", destinoIds: ["nao-existe"] })).res.status, 404);

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  assert.equal((await h.copiar({ origemId: "casa", destinoIds: ["villa"] })).res.status, 403);
  assert.equal(await h.prisma.pricingRule.count({ where: { propertyId: "villa" } }), 0);
});

test("a cópia fica na auditoria do imóvel de destino", async t => {
  const h = await harness(t);
  await h.criarRegra({ propertyId: "casa", name: "Fim de semana", type: "WEEKEND", daysOfWeek: [5, 6], priceType: "MULTIPLIER", value: 1.5 });
  await h.copiar({ origemId: "casa", destinoIds: ["villa"] });

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "property", entityId: "villa", field: "regras de preco" } });
  assert.equal(trilha.length, 1);
  assert.match(trilha[0].summary, /copiada\(s\) de Casa dos Coqueiros para Villa Mare/);
  assert.equal(trilha[0].userName, "Synthetic Admin");
});

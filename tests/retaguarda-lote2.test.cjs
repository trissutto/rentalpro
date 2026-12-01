/**
 * Facilidades da retaguarda, lote 2 — cobrança, recebimento e custo da faxina.
 *
 * Banco sintético, nenhum dado real, nenhuma rede. Nenhuma mensagem de WhatsApp
 * sai daqui: o módulo de envio é substituído por um que só anota o que seria
 * enviado.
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
  await prisma.user.create({ data: { id: "dono", name: "Synthetic Dono", email: "dono@example.test", password: "x", role: "OWNER" } });

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 100, cleaningCost: 120, ownerId: "dono" } });
  await prisma.property.create({ data: { id: "villa", name: "Villa Mare", slug: "villa", address: "Rua B", city: "Itanhaem", state: "SP", basePrice: 800, cleaningFee: 200, cleaningCost: 0, ownerId: "dono" } });

  await prisma.cleaner.create({ data: { id: "diarista", name: "Synthetic Diarista", phone: "11988887777" } });

  const enviadas = [];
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
      module, exports: module.exports, Buffer, Date, URL, Intl, Math, JSON, Number, Set, Map, Object, Array, String, Boolean, Error, Promise, AbortSignal,
      console: { error() {}, warn() {}, log() {} },
      process: { cwd: () => root, env: { DATABASE_URL: "file:" + db.databasePath, NEXT_PUBLIC_BASE_URL: "https://local.example.test" } },
      fetch: async () => { throw new Error("Nenhuma chamada de rede neste teste"); },
      require(name) {
        if (name === "./prisma" || name === "@/lib/prisma") return { prisma };
        if (name === "@/lib/auth" || name === "./auth") return { getAuthUser: async () => state.user };
        if (name === "@/lib/whatsapp" || name === "./whatsapp") {
          // Não envia nada: anota o que o sistema teria mandado.
          return {
            enviarWhatsApp: async (phone, message) => { enviadas.push({ phone, message }); return { ok: true, simulado: false }; },
            enviarModelo: async (modelo, phone, valores) => { enviadas.push({ modelo, phone, valores }); return { ok: true, simulado: false }; },
            montarMensagem: async () => "sintético",
            formatCurrency: v => "R$ " + Number(v).toFixed(2),
            formatDate: d => new Date(d).toISOString().slice(0, 10),
            notifyNewReservation: async () => {},
            notifyCleanerTask: async () => {},
            notifyCleaningLate: async () => {},
          };
        }
        if (name === "@/lib/guest-access" || name === "./guest-access") {
          return {
            createGuestLink: (r, caminho) => "https://local.example.test" + caminho + "?access_token=t-" + r.code,
            createGuestAccess: r => ({ accessToken: "t-" + r.code, accessExpiresAt: "2099-01-01T00:00:00Z" }),
            PRIVATE_GUEST_HEADERS: { "Cache-Control": "private, no-store" },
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

  const cobranca = load("src/app/api/cobranca/route.ts");
  const limpezas = load("src/app/api/cleanings/[id]/route.ts");
  const modelos = load("src/app/api/settings/templates/route.ts");

  return {
    prisma, load, enviadas,
    as(user) { state.user = user; },

    /** Reserva com saldo em aberto e a linha de saldo no razão, como em produção. */
    async reserva(id, code, extra = {}) {
      const r = await prisma.reservation.create({ data: {
        id, code, propertyId: extra.propertyId ?? "casa", guestName: extra.guestName ?? "Joana Pereira",
        guestPhone: extra.guestPhone === null ? null : (extra.guestPhone ?? "11999990000"),
        checkIn: new Date(extra.checkIn ?? "2030-03-01T12:00:00Z"),
        checkOut: new Date(extra.checkOut ?? "2030-03-04T12:00:00Z"),
        nights: 3, totalAmount: extra.totalAmount ?? 1000,
        status: extra.status ?? "CONFIRMED", paymentStatus: extra.paymentStatus ?? "PENDING",
        installmentData: extra.installmentData ?? null,
        createdAt: new Date(extra.createdAt ?? "2030-02-01T12:00:00Z"),
      } });
      if (extra.semSaldo !== true) {
        await prisma.financialTransaction.create({ data: {
          id: "saldo-" + id, reservationId: r.id, propertyId: r.propertyId, type: "INCOME",
          category: "RESERVATION_INCOME", description: "Saldo em aberto", amount: r.totalAmount, isPaid: false,
        } });
      }
      return r;
    },

    async painel(qs = "") {
      const res = await cobranca.GET(pedido("/api/cobranca" + qs));
      return { res, body: await res.json() };
    },
    async cobrar(corpo) {
      const res = await cobranca.POST(pedido("/api/cobranca", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async atualizarLimpeza(id, corpo) {
      const res = await limpezas.PATCH(pedido("/api/cleanings/" + id, corpo, "PATCH"), { params: { id } });
      return { res, body: await res.json() };
    },
    async lerModelos() {
      const res = await modelos.GET(pedido("/api/settings/templates"));
      return { res, body: await res.json() };
    },
    async gravarModelos(corpo) {
      const res = await modelos.PUT(pedido("/api/settings/templates", corpo, "PUT"));
      return { res, body: await res.json() };
    },
  };
}

/* ───────────────────────── modelos de mensagem ───────────────────────── */

test("a variável sem valor remove a própria linha e não deixa buraco na mensagem", async t => {
  const h = await harness(t);
  const { renderTemplate } = h.load("src/lib/message-templates.ts");

  const modelo = "Olá, {{hospede}}!\n{{observacoes}}\nAté logo.";
  assert.equal(renderTemplate(modelo, { hospede: "Ana", observacoes: "Obs: trazer toalha" }),
    "Olá, Ana!\nObs: trazer toalha\nAté logo.");
  assert.equal(renderTemplate(modelo, { hospede: "Ana" }), "Olá, Ana!\nAté logo.");
  // Linha em branco escrita à mão não é mexida: o texto sai como foi escrito.
  assert.equal(renderTemplate("a\n\nb", {}), "a\n\nb");
});

test("o modelo é texto puro: nada dentro dele é executado", async t => {
  const h = await harness(t);
  const { renderTemplate } = h.load("src/lib/message-templates.ts");

  // O valor pode conter o que for; continua sendo texto.
  const saida = renderTemplate("Valor: {{v}}", { v: "${1+1} {{hospede}} <script>x</script>" });
  assert.equal(saida, "Valor: ${1+1} {{hospede}} <script>x</script>",
    "o valor substituído não pode ser interpretado como modelo nem como código");
  // Chave desconhecida no modelo não vira erro nem vaza o nome da variável.
  assert.equal(renderTemplate("{{naoExiste}}fim", {}), "fim");
});

test("modelo gravado torto não derruba as mensagens do sistema", async t => {
  const h = await harness(t);
  const { loadTemplates, defaultTemplates, TEMPLATE_SETTING_KEY } = h.load("src/lib/message-templates.ts");
  const padrao = defaultTemplates();

  const casos = ["isto não é json", "[]", "null", '{"reserva_criada": 42}', '{"reserva_criada": "   "}'];
  for (const valor of casos) {
    await h.prisma.setting.upsert({ where: { key: TEMPLATE_SETTING_KEY }, create: { key: TEMPLATE_SETTING_KEY, value: valor }, update: { value: valor } });
    const textos = await loadTemplates(key => h.prisma.setting.findUnique({ where: { key } }));
    assert.equal(textos.reserva_criada, padrao.reserva_criada, `caiu no padrão com ${valor}`);
  }
});

test("os textos de fábrica são os que o sistema já enviava", async t => {
  const h = await harness(t);
  const { TEMPLATES } = h.load("src/lib/message-templates.ts");

  // Trechos tirados do código anterior. Se alguém mexer no padrão sem querer,
  // o hóspede recebe outra mensagem e ninguém percebe.
  assert.match(TEMPLATES.reserva_criada.padrao, /🏠 \*Reserva Confirmada!\*/);
  assert.match(TEMPLATES.pagamento_confirmado.padrao, /Seu pagamento foi recebido e sua reserva está confirmada/);
  assert.match(TEMPLATES.lembrete_checkin.padrao, /🌟 \*Lembrete — Check-in em 2 dias!\*/);
  assert.match(TEMPLATES.checkout.padrao, /Hoje é o dia do seu check-out/);
  assert.match(TEMPLATES.cobranca_parcela.padrao, /Você tem uma parcela vencendo em 3 dias/);
  assert.match(TEMPLATES.alerta_parcela_vencida.padrao, /🚨 \*Parcela Vencida/);
  assert.match(TEMPLATES.tarefa_limpeza.padrao, /🧹 \*Nova Tarefa de Limpeza\*/);
  assert.match(TEMPLATES.limpeza_atrasada.padrao, /⚠️ \*ALERTA - Limpeza Atrasada\*/);

  // Toda variável citada no modelo tem de estar declarada, senão a tela de
  // Configurações não diz a quem edita o que ele pode usar.
  for (const [nome, spec] of Object.entries(TEMPLATES)) {
    const usadas = [...spec.padrao.matchAll(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g)].map(m => m[1]);
    for (const variavel of usadas) {
      assert.ok(spec.variaveis.includes(variavel), `${nome} usa {{${variavel}}} mas não a declara`);
    }
  }
});

test("só administrador lê e grava os modelos, e o padrão não é guardado como se fosse edição", async t => {
  const h = await harness(t);
  const { TEMPLATES, TEMPLATE_SETTING_KEY } = h.load("src/lib/message-templates.ts");

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  assert.equal((await h.lerModelos()).res.status, 403);
  assert.equal((await h.gravarModelos({ modelos: { checkout: "qualquer coisa" } })).res.status, 403);

  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin" });
  const lista = (await h.lerModelos()).body.modelos;
  assert.equal(lista.length, Object.keys(TEMPLATES).length);
  assert.equal(lista.every(m => m.editado === false), true, "nada editado ainda");

  // Regravar o padrão não deve ficar guardado: senão o texto de fábrica deixa
  // de evoluir junto com o sistema para quem só abriu a tela e salvou.
  await h.gravarModelos({ modelos: { checkout: TEMPLATES.checkout.padrao } });
  assert.equal((await h.prisma.setting.findUnique({ where: { key: TEMPLATE_SETTING_KEY } })).value, "{}");

  const gravado = await h.gravarModelos({ modelos: { checkout: "Tchau, {{hospede}}!" } });
  assert.equal(gravado.body.editados.join(), "checkout");
  const depois = (await h.lerModelos()).body.modelos.find(m => m.nome === "checkout");
  assert.equal(depois.texto, "Tchau, {{hospede}}!");
  assert.equal(depois.editado, true);

  const recusado = await h.gravarModelos({ modelos: { inventado: "x" } });
  assert.equal(recusado.res.status, 400);
});

/* ───────────────────────────── cobrança ──────────────────────────────── */

const plano = (itens) => JSON.stringify({ numInstallments: itens.length, entryAmount: 0, installmentAmount: 0, items: itens });

test("o painel separa vencida, a vencer, entrada próxima e reserva parada", async t => {
  const h = await harness(t);
  const { montarCobranca } = h.load("src/lib/cobranca.ts");

  const base = {
    guestPhone: "11999990000", checkOut: "2030-03-04", paymentStatus: "PENDING", status: "CONFIRMED",
    property: { id: "casa", name: "Casa" }, createdAt: "2030-01-01",
  };
  const reservas = [
    { ...base, id: "a", code: "RA", guestName: "Atrasada", checkIn: "2030-04-01", totalAmount: 1000,
      installmentData: plano([{ seq: 1, label: "1ª", amount: 400, dueDate: "2030-02-25", paid: false }]) },
    { ...base, id: "b", code: "RB", guestName: "A vencer", checkIn: "2030-04-10", totalAmount: 1000,
      installmentData: plano([{ seq: 1, label: "1ª", amount: 300, dueDate: "2030-03-05", paid: false }]) },
    { ...base, id: "c", code: "RC", guestName: "Entrada perto", checkIn: "2030-03-10", totalAmount: 1000, installmentData: null },
    { ...base, id: "d", code: "RD", guestName: "Parada", checkIn: "2030-09-01", totalAmount: 1000, installmentData: null },
    { ...base, id: "e", code: "RE", guestName: "Longe e com sinal", checkIn: "2030-09-01", totalAmount: 1000, installmentData: null },
  ];
  const pago = new Map([["e", 500]]);

  const { linhas, resumo } = montarCobranca(reservas, pago, { hoje: "2030-03-01", janelaDias: 15, paradaDias: 3 });

  const porCode = Object.fromEntries(linhas.map(l => [l.code, l]));
  assert.equal(porCode.RA.motivo, "VENCIDA");
  assert.equal(porCode.RA.dias, -4, "quatro dias de atraso");
  assert.equal(porCode.RB.motivo, "A_VENCER");
  assert.equal(porCode.RC.motivo, "SEM_PLANO");
  assert.equal(porCode.RD.motivo, "PARADA");
  assert.equal(porCode.RE, undefined, "reserva longe e com sinal pago não é cobrança");

  assert.equal(resumo.vencidas.quantidade, 1);
  assert.equal(resumo.vencidas.valor, 400, "o valor da vencida é o da parcela, não o saldo inteiro");
  assert.equal(resumo.aVencer.valor, 300);
  assert.equal(resumo.semPlano.valor, 1000, "sem plano, cobra-se o saldo");

  // Mais urgente primeiro.
  assert.equal(linhas[0].code, "RA");
});

test("o saldo da cobrança vem do razão, não do plano de parcelamento", async t => {
  const h = await harness(t);
  const { montarCobranca } = h.load("src/lib/cobranca.ts");

  const reserva = {
    id: "x", code: "RX", guestName: "Ana", guestPhone: "11999990000",
    checkIn: "2030-03-10", checkOut: "2030-03-14", totalAmount: 1000,
    paymentStatus: "PARTIAL", status: "CONFIRMED", installmentData: null,
    createdAt: "2030-01-01", property: { id: "casa", name: "Casa" },
  };

  // Pagou tudo por fora: não há o que cobrar, mesmo com paymentStatus PARTIAL.
  const quitada = montarCobranca([reserva], new Map([["x", 1000]]), { hoje: "2030-03-01" });
  assert.equal(quitada.linhas.length, 0);

  const meio = montarCobranca([reserva], new Map([["x", 600]]), { hoje: "2030-03-01" });
  assert.equal(meio.linhas[0].saldo, 400);
  assert.equal(meio.linhas[0].pago, 600);
});

test("quitada, cancelada e em conferência ficam fora da cobrança", async t => {
  const h = await harness(t);
  const { montarCobranca, emCobranca } = h.load("src/lib/cobranca.ts");

  assert.equal(emCobranca({ paymentStatus: "PAID", status: "CONFIRMED" }), false);
  assert.equal(emCobranca({ paymentStatus: "REVIEW", status: "CONFIRMED" }), false);
  assert.equal(emCobranca({ paymentStatus: "PENDING", status: "CANCELLED" }), false);
  assert.equal(emCobranca({ paymentStatus: "PENDING", status: "PAYMENT_REVIEW" }), false);
  assert.equal(emCobranca({ paymentStatus: "PARTIAL", status: "CONFIRMED" }), true);

  const fora = [
    { id: "1", code: "R1", guestName: "a", guestPhone: null, checkIn: "2030-03-02", checkOut: "2030-03-05", totalAmount: 100, paymentStatus: "PAID", status: "CONFIRMED", installmentData: null, createdAt: "2030-01-01", property: { id: "casa", name: "Casa" } },
    { id: "2", code: "R2", guestName: "b", guestPhone: null, checkIn: "2030-03-02", checkOut: "2030-03-05", totalAmount: 100, paymentStatus: "PENDING", status: "CANCELLED", installmentData: null, createdAt: "2030-01-01", property: { id: "casa", name: "Casa" } },
  ];
  assert.equal(montarCobranca(fora, new Map(), { hoje: "2030-03-01" }).linhas.length, 0);
});

test("o vencimento se compara em data de operação, não em UTC", async t => {
  const h = await harness(t);
  const { montarCobranca } = h.load("src/lib/cobranca.ts");
  const { operatingToday } = h.load("src/lib/installments.ts");

  // 01/03 às 23h de Brasília já é 02/03 em UTC. Uma parcela que vence no dia 2
  // não pode aparecer como vencendo "hoje" para quem está no Brasil no dia 1.
  assert.equal(operatingToday(new Date("2030-03-02T02:00:00Z")), "2030-03-01");

  const reserva = {
    id: "x", code: "RX", guestName: "Ana", guestPhone: "11999990000",
    checkIn: "2030-04-01", checkOut: "2030-04-05", totalAmount: 1000,
    paymentStatus: "PENDING", status: "CONFIRMED", createdAt: "2030-01-01",
    property: { id: "casa", name: "Casa" },
    installmentData: plano([{ seq: 1, label: "1ª", amount: 400, dueDate: "2030-03-02", paid: false }]),
  };
  const { linhas } = montarCobranca([reserva], new Map(), { hoje: operatingToday(new Date("2030-03-02T02:00:00Z")) });
  assert.equal(linhas[0].dias, 1, "vence amanhã, não hoje");
  assert.equal(linhas[0].motivo, "A_VENCER");
});

test("parcela paga não entra na cobrança", async t => {
  const h = await harness(t);
  const { montarCobranca } = h.load("src/lib/cobranca.ts");
  const reserva = {
    id: "x", code: "RX", guestName: "Ana", guestPhone: "11999990000",
    checkIn: "2030-04-01", checkOut: "2030-04-05", totalAmount: 1000,
    paymentStatus: "PARTIAL", status: "CONFIRMED", createdAt: "2030-01-01",
    property: { id: "casa", name: "Casa" },
    installmentData: plano([
      { seq: 1, label: "1ª", amount: 500, dueDate: "2030-02-01", paid: true },
      { seq: 2, label: "2ª", amount: 500, dueDate: "2030-03-05", paid: false },
    ]),
  };
  const { linhas } = montarCobranca([reserva], new Map([["x", 500]]), { hoje: "2030-03-01" });
  assert.equal(linhas.length, 1);
  assert.equal(linhas[0].parcela.seq, 2);
});

test("proprietário não enxerga a cobrança e não dispara mensagem", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.painel()).res.status, 403);
  assert.equal((await h.cobrar({ reservaId: "r1" })).res.status, 403);
  assert.equal(h.enviadas.length, 0);
});

test("cobrar exige telefone, saldo em aberto e reserva viva", async t => {
  const h = await harness(t);
  await h.reserva("semTel", "RSEMTEL1", { guestPhone: null });
  await h.reserva("quitada", "RQUIT111", { paymentStatus: "PAID" });
  await h.reserva("cancelada", "RCANC111", { status: "CANCELLED" });
  await h.reserva("semSaldo", "RSALDO11", { semSaldo: true });
  await h.prisma.financialTransaction.create({ data: {
    reservationId: "semSaldo", propertyId: "casa", type: "INCOME", category: "RESERVATION_INCOME",
    description: "pago", amount: 1000, isPaid: true, paidAt: new Date(),
  } });

  assert.equal((await h.cobrar({ reservaId: "semTel" })).res.status, 409);
  assert.equal((await h.cobrar({ reservaId: "quitada" })).res.status, 409);
  assert.equal((await h.cobrar({ reservaId: "cancelada" })).res.status, 409);
  assert.equal((await h.cobrar({ reservaId: "semSaldo" })).res.status, 409);
  assert.equal((await h.cobrar({ reservaId: "inexistente" })).res.status, 404);
  assert.equal(h.enviadas.length, 0, "nenhuma mensagem foi montada em caso recusado");
});

test("cobrar manda o modelo certo e deixa rastro na auditoria", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1000 });
  await h.reserva("r2", "RBBB2222", {
    totalAmount: 1000,
    installmentData: plano([{ seq: 1, label: "1ª parcela", amount: 400, dueDate: "2030-02-25", paid: false }]),
  });

  const saldo = await h.cobrar({ reservaId: "r1" });
  assert.equal(saldo.res.status, 200);
  assert.equal(h.enviadas[0].modelo, "link_pagamento");
  assert.equal(h.enviadas[0].valores.codigo, "RAAA1111");
  assert.match(String(h.enviadas[0].valores.linkPagamento), /\/pagar\/RAAA1111\?access_token=/);

  const parcela = await h.cobrar({ reservaId: "r2", seq: 1 });
  assert.equal(parcela.res.status, 200);
  assert.equal(h.enviadas[1].modelo, "cobranca_parcela");
  assert.equal(h.enviadas[1].valores.parcela, "1ª parcela");

  assert.equal((await h.cobrar({ reservaId: "r2", seq: 9 })).res.status, 404);

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "reservation" }, orderBy: { createdAt: "asc" } });
  assert.equal(trilha.length, 2);
  assert.equal(trilha[0].userName, "Synthetic Admin");
  assert.match(trilha[0].summary, /Cobrança enviada/);
});

/* ─────────────────── recebimento parcial sem plano ──────────────────── */

async function recebimento(h) {
  return h.load("src/lib/payment-integrity.ts");
}

test("recebimento parcial lança a entrada e reduz o saldo, sem dar a reserva por quitada", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1000 });
  const api = await recebimento(h);

  await api.confirmManualPayment({ id: "r1", method: "PIX", amount: 300, parcial: true, userId: "admin" });

  const reserva = await h.prisma.reservation.findUnique({ where: { id: "r1" } });
  assert.equal(reserva.paymentStatus, "PARTIAL");
  assert.equal(reserva.paidAt, null, "não se marca data de quitação em pagamento parcial");

  const recebido = await h.prisma.financialTransaction.findMany({ where: { reservationId: "r1", isPaid: true } });
  assert.equal(recebido.length, 1);
  assert.equal(recebido[0].category, "PARTIAL_PAYMENT");
  assert.equal(recebido[0].amount, 300);

  const emAberto = await h.prisma.financialTransaction.findFirst({ where: { reservationId: "r1", isPaid: false } });
  assert.equal(emAberto.amount, 700, "o saldo em aberto desceu");
});

test("dois recebimentos parciais que fecham o total quitam a reserva", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1000 });
  const api = await recebimento(h);

  await api.confirmManualPayment({ id: "r1", method: "PIX", amount: 400, parcial: true, userId: "admin" });
  await api.confirmManualPayment({ id: "r1", method: "Dinheiro", amount: 600, parcial: true, userId: "admin" });

  const reserva = await h.prisma.reservation.findUnique({ where: { id: "r1" } });
  assert.equal(reserva.paymentStatus, "PAID");
  assert.ok(reserva.paidAt, "quitou");
  assert.equal(reserva.status, "CONFIRMED");

  const recebidos = await h.prisma.financialTransaction.findMany({ where: { reservationId: "r1", isPaid: true } });
  assert.equal(recebidos.length, 2, "dois recebimentos, não um sobrescrevendo o outro");
  assert.equal(recebidos.reduce((s, l) => s + l.amount, 0), 1000);
  assert.equal(await h.prisma.financialTransaction.count({ where: { reservationId: "r1", isPaid: false } }), 0);
});

test("recebimento parcial não passa do saldo nem vale sem valor", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1000 });
  const api = await recebimento(h);

  await assert.rejects(
    api.confirmManualPayment({ id: "r1", method: "PIX", amount: 1500, parcial: true, userId: "admin" }),
    /passa do saldo/i);
  await assert.rejects(
    api.confirmManualPayment({ id: "r1", method: "PIX", amount: 0, parcial: true, userId: "admin" }),
    /valor recebido/i);
  await assert.rejects(
    api.confirmManualPayment({ id: "r1", method: "PIX", parcial: true, userId: "admin" }),
    /valor recebido/i);

  assert.equal((await h.prisma.reservation.findUnique({ where: { id: "r1" } })).paymentStatus, "PENDING");
  assert.equal(await h.prisma.financialTransaction.count({ where: { reservationId: "r1", isPaid: true } }), 0);
});

test("com plano de parcelamento o recebimento parcial é recusado: a parcela tem porta própria", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", {
    totalAmount: 1000,
    installmentData: plano([{ seq: 1, label: "1ª", amount: 500, dueDate: "2030-02-01", paid: false }]),
  });
  const api = await recebimento(h);

  await assert.rejects(
    api.confirmManualPayment({ id: "r1", method: "PIX", amount: 200, parcial: true, userId: "admin" }),
    /plano de parcelamento/i);
});

test("sem pedir parcial, valor diferente do saldo continua sendo recusado", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1000 });
  const api = await recebimento(h);

  // É a proteção de sempre: digitar 300 numa baixa normal não pode virar
  // meia baixa em silêncio.
  await assert.rejects(
    api.confirmManualPayment({ id: "r1", method: "PIX", amount: 300, userId: "admin" }),
    /saldo exato/i);
  assert.equal((await h.prisma.reservation.findUnique({ where: { id: "r1" } })).paymentStatus, "PENDING");
});

test("parcial seguido de quitação do saldo não conta dinheiro duas vezes", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { totalAmount: 1000 });
  const api = await recebimento(h);

  await api.confirmManualPayment({ id: "r1", method: "PIX", amount: 250, parcial: true, userId: "admin" });
  await api.confirmManualPayment({ id: "r1", method: "Dinheiro", userId: "admin" });

  const recebidos = await h.prisma.financialTransaction.findMany({ where: { reservationId: "r1", isPaid: true } });
  assert.equal(recebidos.reduce((s, l) => s + l.amount, 0), 1000, "soma exata do total, sem duplicar");
  assert.equal((await h.prisma.reservation.findUnique({ where: { id: "r1" } })).paymentStatus, "PAID");
});

/* ──────────────────────── custo da faxina ──────────────────────────── */

async function limpeza(h, extra = {}) {
  return h.prisma.cleaning.create({ data: {
    id: extra.id ?? "limp1", propertyId: extra.propertyId ?? "casa", cleanerId: extra.cleanerId ?? "diarista",
    scheduledDate: new Date("2030-03-04T12:00:00Z"), status: extra.status ?? "PENDING",
  } });
}

test("concluir a faxina lança o custo do imóvel no financeiro", async t => {
  const h = await harness(t);
  await limpeza(h);

  const feito = await h.atualizarLimpeza("limp1", { status: "DONE" });
  assert.equal(feito.res.status, 200);

  const despesas = await h.prisma.financialTransaction.findMany({ where: { category: "CLEANING_COST" } });
  assert.equal(despesas.length, 1);
  assert.equal(despesas[0].amount, 120, "o valor é o cleaningCost do imóvel");
  assert.equal(despesas[0].type, "EXPENSE");
  assert.equal(despesas[0].isPaid, false, "fica devendo à diarista até ser pago");
  assert.equal(despesas[0].payeeCleanerId, "diarista");
});

test("concluir duas vezes não lança duas despesas", async t => {
  const h = await harness(t);
  await limpeza(h);
  await h.atualizarLimpeza("limp1", { status: "DONE" });
  await h.atualizarLimpeza("limp1", { status: "IN_PROGRESS" });
  await h.atualizarLimpeza("limp1", { status: "DONE" });
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "CLEANING_COST" } }), 1);
});

test("reabrir a faxina estorna o custo, mas nunca apaga despesa já paga", async t => {
  const h = await harness(t);
  await limpeza(h);

  await h.atualizarLimpeza("limp1", { status: "DONE" });
  await h.atualizarLimpeza("limp1", { status: "PENDING" });
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "CLEANING_COST" } }), 0, "estornou");

  await h.atualizarLimpeza("limp1", { status: "DONE" });
  await h.prisma.financialTransaction.updateMany({ where: { category: "CLEANING_COST" }, data: { isPaid: true, paidAt: new Date() } });
  await h.atualizarLimpeza("limp1", { status: "PENDING" });

  const sobrou = await h.prisma.financialTransaction.findMany({ where: { category: "CLEANING_COST" } });
  assert.equal(sobrou.length, 1, "despesa paga não se apaga por mudança de situação");
  assert.equal(sobrou[0].isPaid, true);
});

test("imóvel sem custo de limpeza cadastrado não gera lançamento", async t => {
  const h = await harness(t);
  await limpeza(h, { id: "limp2", propertyId: "villa" });
  await h.atualizarLimpeza("limp2", { status: "DONE" });
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "CLEANING_COST" } }), 0);
});

test("reabrir limpa a data de conclusão, para não ficar concluída e aberta ao mesmo tempo", async t => {
  const h = await harness(t);
  await limpeza(h);
  await h.atualizarLimpeza("limp1", { status: "DONE" });
  assert.ok((await h.prisma.cleaning.findUnique({ where: { id: "limp1" } })).completedAt);
  await h.atualizarLimpeza("limp1", { status: "LATE" });
  assert.equal((await h.prisma.cleaning.findUnique({ where: { id: "limp1" } })).completedAt, null);
});

test("proprietário não mexe em limpeza", async t => {
  const h = await harness(t);
  await limpeza(h);
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.atualizarLimpeza("limp1", { status: "DONE" })).res.status, 403);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "CLEANING_COST" } }), 0);
});

test("situação inválida de limpeza é recusada", async t => {
  const h = await harness(t);
  await limpeza(h);
  assert.equal((await h.atualizarLimpeza("limp1", { status: "QUALQUER" })).res.status, 400);
});

test("a mudança de situação da limpeza fica na auditoria", async t => {
  const h = await harness(t);
  await limpeza(h);
  await h.atualizarLimpeza("limp1", { status: "DONE" });
  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "cleaning" } });
  assert.ok(trilha.some(l => l.field === "status" && l.before === "PENDING" && l.after === "DONE"));
  assert.ok(trilha.some(l => l.field === "custo" && /120/.test(l.summary)));
});

/* ─────────────────── modelo de conferência do imóvel ─────────────────── */

test("o modelo de conferência aceita texto por linha, tira repetido e limita o tamanho", async t => {
  const h = await harness(t);
  const { lerModeloChecklist, MAX_ITENS_CHECKLIST } = h.load("src/lib/cleaning-cost.ts");

  // Compara pelo conteúdo: a lista nasce dentro do contexto do módulo e não é
  // o mesmo Array do teste, o que deepStrictEqual recusaria sem motivo.
  const itens = valor => lerModeloChecklist(valor).join(" | ");

  assert.equal(itens("Trocar lençol\n  Limpar geladeira  \n\nTrocar lençol"), "Trocar lençol | Limpar geladeira");
  assert.equal(itens(["a", "", "  ", "b"]), "a | b");
  assert.equal(itens(undefined), "");
  assert.equal(itens('["x","y"]'), "x | y");
  assert.throws(() => lerModeloChecklist(Array.from({ length: MAX_ITENS_CHECKLIST + 1 }, (_, i) => "item " + i)), /não pode passar/);
  assert.throws(() => lerModeloChecklist({ nao: "lista" }), /lista de itens/);
});

/* ───────────────────────────── auditoria ────────────────────────────── */

test("a auditoria registra só o que mudou, com o antes e o depois legíveis", async t => {
  const h = await harness(t);
  const { diferencas, dinheiro, data } = h.load("src/lib/audit.ts");

  const campos = [
    { campo: "totalAmount", rotulo: "Valor total", formatar: dinheiro },
    { campo: "checkIn", rotulo: "Check-in", formatar: data },
    { campo: "status", rotulo: "Situação" },
    { campo: "notes", rotulo: "Observações" },
  ];
  const registros = diferencas(
    { totalAmount: 1000, checkIn: new Date("2030-03-01T12:00:00Z"), status: "PENDING", notes: null },
    { totalAmount: 1200, checkIn: new Date("2030-03-01T12:00:00Z"), status: "CONFIRMED", notes: "ok" },
    campos,
    { entity: "reservation", entityId: "r1", user: { id: "admin", name: "Synthetic Admin" } },
  );

  assert.equal(registros.length, 3, "a data não mudou e não deve virar registro");
  const porCampo = Object.fromEntries(registros.map(r => [r.field, r.summary]));
  assert.match(porCampo.totalAmount, /Valor total: R\$\s*1\.000,00 → R\$\s*1\.200,00/);
  assert.equal(porCampo.status, "Situação: PENDING → CONFIRMED");
  assert.equal(porCampo.notes, "Observações: vazio → ok");
});

test("auditoria sem autor identificado grava Sistema, e falha ao gravar não derruba a operação", async t => {
  const h = await harness(t);
  const { registrar } = h.load("src/lib/audit.ts");

  await registrar(h.prisma, { entity: "reservation", entityId: "r1", action: "update", summary: "sem autor" });
  assert.equal((await h.prisma.auditLog.findFirst({ where: { entityId: "r1" } })).userName, "Sistema");

  // Banco que recusa a gravação: a chamada não pode lançar.
  await h.prisma.$executeRawUnsafe("CREATE TRIGGER sem_auditoria BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'sintético'); END");
  await registrar(h.prisma, { entity: "reservation", entityId: "r2", action: "update", summary: "deve ser engolido" });
  assert.equal(await h.prisma.auditLog.count({ where: { entityId: "r2" } }), 0);
});

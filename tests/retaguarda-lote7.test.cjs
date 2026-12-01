/**
 * Facilidades da retaguarda, lote 7 — exportação, relatórios e fechamento.
 *
 * Banco sintético. O que estes testes mais protegem: o CSV tem de abrir certo
 * no Excel em português e não pode virar fórmula ativa na planilha do contador,
 * e o fechamento tem de travar de verdade os três caminhos que mexem em
 * dinheiro.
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
  await prisma.user.create({ data: { id: "equipe", name: "Synthetic Equipe", email: "e@example.test", password: "x", role: "TEAM", commissionRate: 20 } });
  await prisma.user.create({ data: { id: "outra", name: "Synthetic Outra", email: "o@example.test", password: "x", role: "TEAM", commissionRate: 20 } });
  await prisma.user.create({ data: { id: "dono1", name: "Synthetic Dono 1", email: "d1@example.test", password: "x", role: "OWNER" } });
  await prisma.user.create({ data: { id: "dono2", name: "Synthetic Dono 2", email: "d2@example.test", password: "x", role: "OWNER" } });

  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, cleaningCost: 120, commissionRate: 20, ownerId: "dono1" } });
  await prisma.property.create({ data: { id: "villa", name: "Villa Mare", slug: "villa", address: "Rua B", city: "Itanhaem", state: "SP", basePrice: 800, cleaningFee: 200, commissionRate: 20, ownerId: "dono2" } });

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

  const exportar = load("src/app/api/export/route.ts");
  const relatorios = load("src/app/api/relatorios/route.ts");
  const fechamento = load("src/app/api/fechamento/route.ts");
  const financeiro = load("src/app/api/financial/[id]/route.ts");
  const repasses = load("src/app/api/repasses/route.ts");
  const comissoes = load("src/app/api/commissions/pay/route.ts");

  return {
    prisma, load,
    as(user) { state.user = user; },

    async reserva(id, code, extra = {}) {
      const r = await prisma.reservation.create({ data: {
        id, code, propertyId: extra.propertyId ?? "casa",
        guestName: extra.nome ?? "Joana Pereira",
        guestPhone: extra.telefone ?? "13999990000", guestEmail: "joana@example.test",
        checkIn: new Date(extra.checkIn ?? "2030-03-05T00:00:00.000Z"),
        checkOut: new Date(extra.checkOut ?? "2030-03-08T00:00:00.000Z"),
        nights: extra.noites ?? 4, totalAmount: extra.total ?? 2200, cleaningFee: 200,
        commission: 400, ownerAmount: 1600,
        status: extra.status ?? "CONFIRMED", paymentStatus: extra.paymentStatus ?? "PAID",
        collaboratorId: extra.colaborador ?? null,
        collaboratorRate: extra.colaborador ? 20 : 0,
        collaboratorCommission: extra.colaborador ? 400 : 0,
        reviewRating: extra.nota ?? null,
      } });
      await prisma.financialTransaction.create({ data: {
        id: "rep-" + id, reservationId: id, propertyId: r.propertyId, type: "EXPENSE", category: "OWNER_REPASSE",
        description: "Repasse proprietário", amount: 1600, dueDate: new Date(extra.vencimento ?? "2030-03-10T00:00:00.000Z"),
        isPaid: false,
      } });
      if (extra.paymentStatus !== "PENDING") {
        await prisma.financialTransaction.create({ data: {
          id: "inc-" + id, reservationId: id, propertyId: r.propertyId, type: "INCOME", category: "RESERVATION_INCOME",
          description: "Reserva", amount: extra.total ?? 2200, isPaid: true,
          paidAt: new Date(extra.pagoEm ?? "2030-03-05T00:00:00.000Z"),
        } });
      }
      return r;
    },

    async exportar(qs) {
      const res = await exportar.GET(pedido("/api/export" + qs));
      if (!res.headers.get("content-type")?.includes("csv")) {
        return { res, texto: null, bytes: null, body: await res.json() };
      }
      // `res.text()` decodifica UTF-8 e REMOVE o BOM, por especificacao do
      // Fetch. Para conferir que o BOM esta no arquivo e preciso ler os bytes.
      const bytes = Buffer.from(await res.arrayBuffer());
      return { res, texto: bytes.toString("utf8"), bytes, body: null };
    },
    async relatorio(qs) {
      const res = await relatorios.GET(pedido("/api/relatorios" + qs));
      return { res, body: await res.json() };
    },
    async verFechamento() {
      const res = await fechamento.GET(pedido("/api/fechamento"));
      return { res, body: await res.json() };
    },
    async fechar(ate) {
      const res = await fechamento.PUT(pedido("/api/fechamento", { ate }, "PUT"));
      return { res, body: await res.json() };
    },
    async alterarLancamento(id, corpo) {
      const res = await financeiro.PATCH(pedido("/api/financial/" + id, corpo, "PATCH"), { params: { id } });
      return { res, body: await res.json() };
    },
    async pagarRepasse(corpo) {
      const res = await repasses.POST(pedido("/api/repasses", corpo, "POST"));
      return { res, body: await res.json() };
    },
    async pagarComissao(corpo) {
      const res = await comissoes.POST(pedido("/api/commissions/pay", corpo, "POST"));
      return { res, body: await res.json() };
    },
  };
}

/* ───────────────────── CSV: o arquivo tem de abrir certo ───────────────────── */

test("o CSV sai com BOM e ponto e vírgula, para o Excel em português abrir sem ajuste", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { nome: "José da Conceição" });

  const r = await h.exportar("?tipo=reservas");
  assert.equal(r.res.status, 200);
  assert.match(r.res.headers.get("content-type"), /text\/csv/);
  assert.match(r.res.headers.get("content-disposition"), /attachment; filename="reservas/);

  // O BOM em bytes: EF BB BF. Sem ele o Excel le o arquivo como ANSI e
  // "Itanhaém" vira "ItanhaÃ©m".
  assert.deepEqual([...r.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "o arquivo tem de começar com o BOM de UTF-8");
  const [cabecalho, primeira] = r.texto.slice(1).split("\r\n");
  assert.ok(cabecalho.includes(";"), "separador é ponto e vírgula");
  assert.equal(cabecalho.includes(","), false, "vírgula é separador decimal em pt-BR, não de coluna");
  assert.ok(primeira.includes("José da Conceição"), "o acento sai intacto");
  assert.ok(r.texto.endsWith("\r\n"), "quebra de linha do Windows, que é o que o Excel espera");
});

test("número sai com vírgula decimal: é o que o Excel em pt-BR entende como número", async t => {
  const h = await harness(t);
  const { celula } = h.load("src/lib/csv.ts");

  assert.equal(celula(1234.5, true), "1234,50", "sem separador de milhar, que o Excel leria como texto");
  assert.equal(celula(0, true), "0,00");
  assert.equal(celula(10, false), "10", "contagem inteira sai sem decimal");
  assert.equal(celula(Number.NaN, true), "");
  assert.equal(celula(null), "");
  assert.equal(celula(true), "Sim");
  assert.equal(celula(false), "Não");
});

test("data no CSV é o dia de calendário em UTC, não o dia do fuso de quem exporta", async t => {
  const h = await harness(t);
  const { celula } = h.load("src/lib/csv.ts");
  // O mesmo defeito que fazia 19/10 aparecer como 18/10 nas telas.
  assert.equal(celula(new Date("2026-10-19T00:00:00.000Z")), "19/10/2026");
  assert.equal(celula(new Date("2026-01-01T00:00:00.000Z")), "01/01/2026");
  assert.equal(celula(new Date("data torta")), "");
});

test("nome de hóspede que começa com = não vira fórmula na planilha do contador", async t => {
  const h = await harness(t);
  const { celula } = h.load("src/lib/csv.ts");

  // O nome é digitado num formulário público, sem login.
  for (const perigoso of ["=1+1", "+1", "-1", "@SUM(A1)", "\t=cmd"]) {
    assert.equal(celula(perigoso).startsWith("'"), true, `protege ${JSON.stringify(perigoso)}`);
  }
  assert.equal(celula("=HYPERLINK(\"http://x\")"), `"'=HYPERLINK(""http://x"")"`,
    "apóstrofo na frente e aspas escapadas");
  assert.equal(celula("José"), "José", "nome normal não é mexido");
});

test("texto com ponto e vírgula, aspas ou quebra de linha é protegido", async t => {
  const h = await harness(t);
  const { celula } = h.load("src/lib/csv.ts");
  assert.equal(celula("Casa; com ponto e vírgula"), '"Casa; com ponto e vírgula"');
  assert.equal(celula('Diz "oi"'), '"Diz ""oi"""');
  assert.equal(celula("linha 1\nlinha 2"), '"linha 1\nlinha 2"');
});

/* ───────────────────── exportação: quem leva o quê ───────────────────── */

test("o proprietário exporta só o que é dele, e sem o telefone do hóspede", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { propertyId: "casa" });
  await h.reserva("r2", "RBBB2222", { propertyId: "villa" });

  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1" });
  const r = await h.exportar("?tipo=reservas");
  assert.equal(r.res.status, 200);
  assert.ok(r.texto.includes("RAAA1111"));
  assert.equal(r.texto.includes("RBBB2222"), false, "reserva de imóvel alheio não sai");
  assert.equal(r.texto.includes("13999990000"), false, "contato do hóspede é da administradora");
  assert.equal(r.texto.includes("Colaborador"), false, "comissão interna não vai no arquivo do proprietário");
});

test("o proprietário não exporta comissões, hóspedes, limpezas nem auditoria", async t => {
  const h = await harness(t);
  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1" });
  for (const tipo of ["comissoes", "hospedes", "limpezas", "auditoria"]) {
    assert.equal((await h.exportar("?tipo=" + tipo)).res.status, 403, tipo);
  }
});

test("a equipe exporta só a comissão dela, e auditoria é só do administrador", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { colaborador: "equipe" });
  await h.reserva("r2", "RBBB2222", { colaborador: "outra" });

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  const r = await h.exportar("?tipo=comissoes");
  assert.ok(r.texto.includes("RAAA1111"));
  assert.equal(r.texto.includes("RBBB2222"), false, "comissão de colega não sai");
  assert.equal((await h.exportar("?tipo=auditoria")).res.status, 403);
});

test("exportar fica registrado: é dado saindo do sistema", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");
  await h.exportar("?tipo=reservas&de=2030-03-01&ate=2030-03-31");

  const trilha = await h.prisma.auditLog.findMany({ where: { entity: "settings", entityId: "exportacao" } });
  assert.equal(trilha.length, 1);
  assert.equal(trilha[0].field, "reservas");
  assert.match(trilha[0].summary, /Exportou reservas \(2030-03-01 a 2030-03-31\)/);
  assert.equal(trilha[0].userName, "Synthetic Admin");
});

test("tipo e período inválidos são recusados", async t => {
  const h = await harness(t);
  assert.equal((await h.exportar("?tipo=inventado")).res.status, 400);
  assert.equal((await h.exportar("")).res.status, 400);
  assert.equal((await h.exportar("?tipo=reservas&de=01/03/2030")).res.status, 400);
  assert.equal((await h.exportar("?tipo=reservas&de=2030-03-31&ate=2030-03-01")).res.status, 400);
});

/* ───────────────────── ocupação (r3) ───────────────────── */

test("a ocupação sai em dois números: sobre o período e sobre o que estava à venda", async t => {
  const h = await harness(t);
  const { calcularOcupacao } = h.load("src/lib/relatorios.ts");

  const imoveis = [{ id: "casa", name: "Casa", city: "Itanhaem", active: true }];
  // Março tem 31 dias. Reserva de 5 a 8 = 4 diárias (inclui o check-out).
  const reservas = [{
    id: "r1", propertyId: "casa", checkIn: "2030-03-05", checkOut: "2030-03-08",
    status: "CONFIRMED", totalAmount: 2200, cleaningFee: 200, nights: 4,
  }];
  // Imóvel fechado 10 dias para reforma.
  const bloqueios = [{ propertyId: "casa", startDate: "2030-03-20", endDate: "2030-03-29" }];

  const { linhas, total } = calcularOcupacao("2030-03-01", "2030-03-31", imoveis, reservas, bloqueios);
  const [linha] = linhas;

  assert.equal(linha.diasNoPeriodo, 31);
  assert.equal(linha.diasOcupados, 4, "o dia do check-out conta como diária, igual ao que foi cobrado");
  assert.equal(linha.diasBloqueados, 10);
  assert.equal(linha.diasOferecidos, 21);
  assert.equal(linha.taxaCrua, 12.9, "4 de 31");
  assert.equal(linha.taxaOferecida, 19, "4 de 21 — o que estava realmente à venda");
  assert.equal(linha.receita, 2200);
  assert.equal(linha.diariaMedia, 500, "(2200 − 200 de limpeza) / 4 diárias");
  assert.equal(total.taxaOferecida, 19);
});

test("reserva cancelada não ocupa, e estadia a cavalo de dois meses não conta receita duas vezes", async t => {
  const h = await harness(t);
  const { calcularOcupacao } = h.load("src/lib/relatorios.ts");
  const imoveis = [{ id: "casa", name: "Casa", city: "Itanhaem", active: true }];

  const reservas = [
    { id: "cancelada", propertyId: "casa", checkIn: "2030-03-05", checkOut: "2030-03-08", status: "CANCELLED", totalAmount: 2200, cleaningFee: 200, nights: 4 },
    // Entra em fevereiro, sai em março.
    { id: "cavalo", propertyId: "casa", checkIn: "2030-02-27", checkOut: "2030-03-02", status: "CONFIRMED", totalAmount: 3000, cleaningFee: 200, nights: 4 },
  ];

  const marco = calcularOcupacao("2030-03-01", "2030-03-31", imoveis, reservas, []);
  assert.equal(marco.linhas[0].diasOcupados, 2, "os dias de março da estadia a cavalo");
  assert.equal(marco.linhas[0].receita, 0, "a receita fica no mês em que a estadia começou");
  assert.equal(marco.linhas[0].reservas, 0);

  const fevereiro = calcularOcupacao("2030-02-01", "2030-02-28", imoveis, reservas, []);
  assert.equal(fevereiro.linhas[0].receita, 3000);
  assert.equal(fevereiro.linhas[0].diasOcupados, 2);
});

test("dia reservado em cima de bloqueio conta como ocupado, não como fechado", async t => {
  const h = await harness(t);
  const { calcularOcupacao } = h.load("src/lib/relatorios.ts");
  const imoveis = [{ id: "casa", name: "Casa", city: "Itanhaem", active: true }];
  const reservas = [{ id: "r1", propertyId: "casa", checkIn: "2030-03-05", checkOut: "2030-03-06", status: "CONFIRMED", totalAmount: 1000, cleaningFee: 0, nights: 2 }];
  const bloqueios = [{ propertyId: "casa", startDate: "2030-03-01", endDate: "2030-03-10" }];

  const { linhas } = calcularOcupacao("2030-03-01", "2030-03-10", imoveis, reservas, bloqueios);
  assert.equal(linhas[0].diasOcupados, 2, "o que gerou receita é ocupado");
  assert.equal(linhas[0].diasBloqueados, 8);
  assert.equal(linhas[0].diasOcupados + linhas[0].diasBloqueados, 10, "sem dia contado duas vezes");
});

test("o relatório de ocupação recorta por proprietário e diz quem gerou", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { propertyId: "casa" });
  await h.reserva("r2", "RBBB2222", { propertyId: "villa" });

  const admin = await h.relatorio("?tipo=ocupacao&de=2030-03-01&ate=2030-03-31");
  assert.equal(admin.res.status, 200);
  assert.equal(admin.body.linhas.length, 2);
  assert.equal(admin.body.por, "Synthetic Admin");
  assert.ok(admin.body.gerado);

  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1" });
  const dono = await h.relatorio("?tipo=ocupacao&de=2030-03-01&ate=2030-03-31");
  assert.equal(dono.body.linhas.length, 1);
  assert.equal(dono.body.linhas[0].nome, "Casa dos Coqueiros");
});

/* ───────────────────── desempenho por colaborador (r4) ───────────────────── */

test("o desempenho mede locações, ticket médio, aproveitamento e fatia da receita", async t => {
  const h = await harness(t);
  const { calcularDesempenho } = h.load("src/lib/relatorios.ts");

  const reservas = [
    { collaboratorId: "equipe", totalAmount: 2000, cleaningFee: 200, nights: 4, status: "CONFIRMED", paymentStatus: "PAID", collaboratorCommission: 360, reviewRating: 5, checkIn: "2030-03-01" },
    { collaboratorId: "equipe", totalAmount: 4000, cleaningFee: 200, nights: 6, status: "CONFIRMED", paymentStatus: "PARTIAL", collaboratorCommission: 760, reviewRating: 3, checkIn: "2030-03-10" },
    { collaboratorId: "equipe", totalAmount: 9000, cleaningFee: 200, nights: 8, status: "CANCELLED", paymentStatus: "PENDING", collaboratorCommission: 0, reviewRating: null, checkIn: "2030-03-15" },
    { collaboratorId: "outra", totalAmount: 1000, cleaningFee: 200, nights: 2, status: "CONFIRMED", paymentStatus: "PAID", collaboratorCommission: 160, reviewRating: null, checkIn: "2030-03-20" },
  ];

  const linhas = calcularDesempenho(reservas, [{ id: "equipe", name: "Equipe" }, { id: "outra", name: "Outra" }]);
  const [primeira] = linhas;

  assert.equal(primeira.nome, "Equipe", "maior receita primeiro");
  assert.equal(primeira.locacoes, 2, "a cancelada não é locação");
  assert.equal(primeira.canceladas, 1);
  assert.equal(primeira.aproveitamento, 66.7, "2 de 3 lançadas não foram canceladas");
  assert.equal(primeira.receita, 6000);
  assert.equal(primeira.ticketMedio, 3000);
  assert.equal(primeira.estadiaMedia, 5);
  assert.equal(primeira.comissaoPrevista, 1120);
  assert.equal(primeira.comissaoDevida, 360, "só a reserva quitada");
  assert.equal(primeira.notaMedia, 4, "média de 5 e 3");
  assert.equal(primeira.fatia, 85.7, "6000 de 7000 de receita viva");
});

test("o relatório de colaborador não é de proprietário, e a equipe só vê o próprio", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { colaborador: "equipe" });
  await h.reserva("r2", "RBBB2222", { colaborador: "outra" });

  const admin = await h.relatorio("?tipo=colaboradores&de=2030-03-01&ate=2030-03-31");
  assert.equal(admin.body.linhas.length, 3, "os três não-proprietários");
  assert.match(admin.body.nota, /Conversão não é mensurável/);

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  const daEquipe = await h.relatorio("?tipo=colaboradores&de=2030-03-01&ate=2030-03-31");
  assert.equal(daEquipe.body.linhas.length, 1);
  assert.equal(daEquipe.body.linhas[0].nome, "Synthetic Equipe");

  h.as({ id: "dono1", role: "OWNER", name: "Synthetic Dono 1" });
  assert.equal((await h.relatorio("?tipo=colaboradores")).res.status, 403);
});

test("reserva sem colaborador aparece à parte, para não desaparecer da conta", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { colaborador: "equipe" });
  await h.reserva("r2", "RBBB2222", { total: 5000 });

  const r = await h.relatorio("?tipo=colaboradores&de=2030-03-01&ate=2030-03-31");
  assert.equal(r.body.semColaborador.quantidade, 1);
  assert.equal(r.body.semColaborador.receita, 5000);
});

/* ───────────────────── fechamento mensal (r6) ───────────────────── */

test("fechar trava alteração de lançamento do período", async t => {
  const h = await harness(t);
  // Datas no passado: nao se fecha periodo que ainda nao terminou, e a data de
  // pagamento nao pode ser futura — as duas regras sao do proprio sistema.
  await h.reserva("r1", "RAAA1111", {
    checkIn: "2026-03-05T00:00:00.000Z", checkOut: "2026-03-08T00:00:00.000Z",
    vencimento: "2026-03-10T00:00:00.000Z", pagoEm: "2026-03-05T00:00:00.000Z",
  });

  // Antes de fechar, dá para corrigir.
  const antes = await h.alterarLancamento("rep-r1", { description: "Repasse corrigido" });
  assert.equal(antes.res.status, 200);

  assert.equal((await h.fechar("2026-03-31")).res.status, 200);

  const depois = await h.alterarLancamento("rep-r1", { description: "Mexendo depois do fechamento" });
  assert.equal(depois.res.status, 409);
  assert.match(depois.body.error, /fechado até 31\/03\/2026/);
  assert.match(depois.body.error, /reabra o período/);

  const intacto = await h.prisma.financialTransaction.findUniqueOrThrow({ where: { id: "rep-r1" } });
  assert.equal(intacto.description, "Repasse corrigido", "nada foi gravado");
});

test("lançamento fora do período fechado continua editável", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { vencimento: "2026-05-10T00:00:00.000Z" });
  assert.equal((await h.fechar("2026-03-31")).res.status, 200);

  const r = await h.alterarLancamento("rep-r1", { description: "Maio ainda está aberto" });
  assert.equal(r.res.status, 200);
});

test("fechar trava a baixa de repasse e de comissão com data no período", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", {
    colaborador: "equipe",
    checkIn: "2026-03-05T00:00:00.000Z", checkOut: "2026-03-08T00:00:00.000Z",
    vencimento: "2026-03-10T00:00:00.000Z", pagoEm: "2026-03-05T00:00:00.000Z",
  });
  assert.equal((await h.fechar("2026-03-31")).res.status, 200);

  const repasse = await h.pagarRepasse({
    transactionIds: ["rep-r1"], method: "PIX", paidAt: "2026-03-15T12:00:00.000Z", liberarSemRecebimento: true,
  });
  assert.equal(repasse.res.status, 409);
  assert.match(repasse.body.error, /fechado até/);
  assert.equal((await h.prisma.financialTransaction.findUniqueOrThrow({ where: { id: "rep-r1" } })).isPaid, false);

  const comissao = await h.pagarComissao({
    reservationIds: ["r1"], method: "PIX", paidAt: "2026-03-15T12:00:00.000Z",
  });
  assert.equal(comissao.res.status, 409);
  assert.match(comissao.body.error, /fechado até/);
  assert.equal(await h.prisma.financialTransaction.count({ where: { category: "AGENT_COMMISSION", isPaid: true } }), 0);

  // Com data fora do período, passa.
  const fora = await h.pagarRepasse({
    transactionIds: ["rep-r1"], method: "PIX", paidAt: "2026-04-02T12:00:00.000Z", liberarSemRecebimento: true,
  });
  assert.equal(fora.res.status, 200);
});

test("só administrador fecha e reabre, e reabrir fica na auditoria", async t => {
  const h = await harness(t);

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  assert.equal((await h.fechar("2026-03-31")).res.status, 403);
  // Mas a equipe vê até quando está fechado: precisa saber antes de tentar.
  assert.equal((await h.verFechamento()).res.status, 200);

  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin" });
  assert.equal((await h.fechar("2026-03-31")).res.status, 200);
  const reaberto = await h.fechar(null);
  assert.equal(reaberto.res.status, 200);
  assert.equal(reaberto.body.reaberto, true);
  assert.equal(reaberto.body.fechadoAte, null);

  const trilha = await h.prisma.auditLog.findMany({
    where: { entity: "settings", field: "fechamento do financeiro" }, orderBy: { createdAt: "asc" },
  });
  assert.equal(trilha.length, 2);
  assert.match(trilha[0].summary, /fechado até 2026-03-31/);
  assert.match(trilha[1].summary, /REABERTO/);
  assert.equal(trilha[1].userName, "Synthetic Admin");
});

test("não se fecha período que ainda não terminou, nem com data torta", async t => {
  const h = await harness(t);
  const amanha = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  assert.equal((await h.fechar(amanha)).res.status, 400);
  assert.equal((await h.fechar("31/03/2026")).res.status, 400);
  assert.equal((await h.fechar("2026-13-45")).res.status, 400);
  assert.equal((await h.verFechamento()).body.fechadoAte, null);
});

test("a data que vale para a trava é a do pagamento, que é a que entrou no relatório", async t => {
  const h = await harness(t);
  const { dataDeCompetencia, estaFechado } = h.load("src/lib/fechamento.ts");

  const pago = new Date("2030-03-15T00:00:00.000Z");
  const vence = new Date("2030-05-10T00:00:00.000Z");
  const criado = new Date("2030-01-01T00:00:00.000Z");

  assert.equal(dataDeCompetencia({ paidAt: pago, dueDate: vence, createdAt: criado }), pago);
  assert.equal(dataDeCompetencia({ paidAt: null, dueDate: vence, createdAt: criado }), vence);
  assert.equal(dataDeCompetencia({ paidAt: null, dueDate: null, createdAt: criado }), criado);

  // O último dia do mês fechado está dentro, e não escapa por fuso.
  assert.equal(estaFechado("2030-03-31", "2030-03-31"), true);
  assert.equal(estaFechado(new Date("2030-03-31T23:00:00.000Z"), "2030-03-31"), true);
  assert.equal(estaFechado("2030-04-01", "2030-03-31"), false);
  assert.equal(estaFechado(null, "2030-03-31"), false);
  assert.equal(estaFechado("2030-03-31", null), false, "sem fechamento, nada está travado");
});

/* ───── a exportacao nao pode contornar o que a tela esconde ───── */

test("a equipe não exporta a comissão do colega — nem na planilha de reservas", async t => {
  const h = await harness(t);
  await h.reserva("minha", "RMINHA11", { colaborador: "equipe" });
  await h.reserva("dela", "RDELA111", { colaborador: "outra" });

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  const r = await h.exportar("?tipo=reservas");
  assert.equal(r.res.status, 200);

  const linhas = r.texto.slice(1).split("\r\n").filter(Boolean);
  const cabecalho = linhas[0].split(";");
  const coluna = cabecalho.indexOf("Comissão do colaborador");
  assert.ok(coluna > 0, "a coluna existe para a equipe");

  const porCodigo = Object.fromEntries(linhas.slice(1).map(linha => {
    const campos = linha.split(";");
    return [campos[0], campos];
  }));

  // A reserva da própria pessoa traz o valor; a do colega vem vazia. É a mesma
  // regra que a lista de reservas aplica linha por linha (ownCommission).
  assert.equal(porCodigo.RMINHA11[coluna], "400,00");
  assert.equal(porCodigo.RDELA111[coluna], "",
    "baixar a planilha não pode ser o caminho curto para ver o que a tela esconde");

  // O nome de quem alugou continua visível: é o que a tela também mostra.
  const colunaNome = cabecalho.indexOf("Colaborador");
  assert.equal(porCodigo.RDELA111[colunaNome], "Synthetic Outra");
});

test("a equipe não exporta o lançamento de comissão do colega no financeiro", async t => {
  const h = await harness(t);
  await h.reserva("minha", "RMINHA11", { colaborador: "equipe" });
  await h.reserva("dela", "RDELA111", { colaborador: "outra" });

  await h.prisma.financialTransaction.create({ data: {
    id: "com-minha", reservationId: "minha", propertyId: "casa", type: "EXPENSE", category: "AGENT_COMMISSION",
    description: "Comissão Synthetic Equipe — reserva RMINHA11", amount: 400, payeeUserId: "equipe", isPaid: false,
  } });
  await h.prisma.financialTransaction.create({ data: {
    id: "com-dela", reservationId: "dela", propertyId: "casa", type: "EXPENSE", category: "AGENT_COMMISSION",
    description: "Comissão Synthetic Outra — reserva RDELA111", amount: 400, payeeUserId: "outra", isPaid: false,
  } });

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  const r = await h.exportar("?tipo=financeiro");
  assert.equal(r.res.status, 200);
  assert.ok(r.texto.includes("Comissão Synthetic Equipe"), "a própria sai");
  assert.equal(r.texto.includes("Comissão Synthetic Outra"), false, "a do colega não sai");
  // O resto do razão continua saindo: saber o que a casa deve faz parte do trabalho.
  assert.ok(r.texto.includes("OWNER_REPASSE"), "repasse ao proprietário continua no arquivo");

  // Para o administrador, as duas.
  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin" });
  const doAdmin = await h.exportar("?tipo=financeiro");
  assert.ok(doAdmin.texto.includes("Comissão Synthetic Outra"));
});

test("o filtro de período não apaga o filtro de equipe no financeiro", async t => {
  const h = await harness(t);
  await h.reserva("minha", "RMINHA11", { colaborador: "equipe" });
  await h.reserva("dela", "RDELA111", { colaborador: "outra" });

  await h.prisma.financialTransaction.create({ data: {
    id: "com-minha", reservationId: "minha", propertyId: "casa", type: "EXPENSE", category: "AGENT_COMMISSION",
    description: "Comissão Synthetic Equipe — reserva RMINHA11", amount: 400, payeeUserId: "equipe", isPaid: false,
  } });
  await h.prisma.financialTransaction.create({ data: {
    id: "com-dela", reservationId: "dela", propertyId: "casa", type: "EXPENSE", category: "AGENT_COMMISSION",
    description: "Comissão Synthetic Outra — reserva RDELA111", amount: 400, payeeUserId: "outra", isPaid: false,
  } });

  const dia = (deslocamento) =>
    new Date(Date.now() + deslocamento * 86_400_000).toISOString().slice(0, 10);

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });

  // Dois `OR` espalhados no mesmo objeto não se somam: em JavaScript o segundo
  // apaga o primeiro. Como a tela SEMPRE manda período, o filtro de data
  // apagava o filtro de equipe e a planilha trazia a comissão do colega de
  // volta — a trava valia só no caso que ninguém usa.
  const comPeriodo = await h.exportar(`?tipo=financeiro&de=${dia(-1)}&ate=${dia(1)}`);
  assert.equal(comPeriodo.res.status, 200);
  assert.ok(comPeriodo.texto.includes("Comissão Synthetic Equipe"), "a própria sai");
  assert.equal(comPeriodo.texto.includes("Comissão Synthetic Outra"), false,
    "com período, a comissão do colega continua fora");

  // E o período continua filtrando de verdade: num intervalo antigo não sai
  // nada. Sem esta prova, juntar as condições com AND poderia ter silenciado
  // o filtro de data em vez do de equipe, e o teste de cima passaria igual.
  const periodoVazio = await h.exportar("?tipo=financeiro&de=2020-01-01&ate=2020-01-31");
  assert.equal(periodoVazio.res.status, 200);
  assert.equal(periodoVazio.texto.includes("Comissão Synthetic Equipe"), false,
    "fora do período não sai nada");
  assert.equal(periodoVazio.texto.includes("OWNER_REPASSE"), false);

  // O administrador com período vê as duas.
  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin" });
  const doAdmin = await h.exportar(`?tipo=financeiro&de=${dia(-1)}&ate=${dia(1)}`);
  assert.ok(doAdmin.texto.includes("Comissão Synthetic Equipe"));
  assert.ok(doAdmin.texto.includes("Comissão Synthetic Outra"));
});

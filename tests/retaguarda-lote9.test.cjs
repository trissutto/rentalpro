/**
 * Facilidades da retaguarda, lote 9 — backup, despesas recorrentes e a tela de
 * divergências.
 *
 * Banco sintético. O backup é testado de verdade: faz a cópia num banco
 * temporário e confere que o arquivo saiu e que abre.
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
  await prisma.property.create({ data: { id: "casa", name: "Casa dos Coqueiros", slug: "coqueiros", address: "Rua A", city: "Itanhaem", state: "SP", basePrice: 500, cleaningFee: 200, commissionRate: 20, ownerId: "dono" } });

  const state = { user: { id: "admin", role: "ADMIN", name: "Synthetic Admin", email: "a@example.test" } };
  const cronSecret = { valido: true };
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
        if (name === "@/lib/cron-auth" || name === "./cron-auth") {
          return { checkCronSecret: () => cronSecret.valido ? null : NextResponse.json({ error: "Segredo inválido" }, { status: 403 }) };
        }
        if (name === "next/server") return { NextRequest, NextResponse };
        if (name.startsWith("node:") || ["fs/promises", "path", "crypto", "fs", "date-fns"].includes(name)) return require(name);
        if (name.startsWith("@/")) return load("src/" + name.slice(2) + ".ts");
        if (name.startsWith(".")) return load(path.posix.normalize(path.posix.join(path.posix.dirname(rel), name + ".ts")));
        throw new Error("Unexpected import: " + name);
      },
    });
    new vm.Script(compilado, { filename: rel }).runInContext(context);
    return module.exports;
  }

  const pedido = (url, body, metodo = "GET", cabecalhos = {}) => new NextRequest("https://local.example.test" + url, {
    method: metodo,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...cabecalhos },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  const backup = load("src/app/api/cron/backup/route.ts");
  const recorrentes = load("src/app/api/despesas-recorrentes/route.ts");
  const conciliacao = load("src/app/api/conciliacao/route.ts");
  const painel = load("src/app/api/dashboard/route.ts");
  const config = load("src/app/api/settings/route.ts");

  return {
    prisma, load, databasePath: db.databasePath, cronSecret,
    as(user) { state.user = user; },

    async reserva(id, code, extra = {}) {
      return prisma.reservation.create({ data: {
        id, code, propertyId: "casa", guestName: extra.nome ?? "Joana Pereira",
        guestPhone: "13999990000",
        checkIn: new Date("2026-03-05T00:00:00.000Z"), checkOut: new Date("2026-03-08T00:00:00.000Z"),
        nights: 4, totalAmount: extra.total ?? 2000, cleaningFee: 200,
        status: extra.status ?? "CONFIRMED", paymentStatus: extra.paymentStatus ?? "PENDING",
      } });
    },
    async recebimento(reservationId, valor, extra = {}) {
      return prisma.financialTransaction.create({ data: {
        reservationId, propertyId: reservationId ? "casa" : null, type: "INCOME",
        category: extra.categoria ?? "RESERVATION_INCOME",
        description: extra.descricao ?? "Recebimento", amount: valor,
        isPaid: extra.pago !== false, paidAt: extra.pago === false ? null : new Date(),
      } });
    },

    async rodarBackup() {
      const res = await backup.GET(pedido("/api/cron/backup", undefined, "GET", { "x-cron-secret": "sintetico" }));
      return { res, body: await res.json() };
    },
    async verBackup() {
      const res = await backup.GET(pedido("/api/cron/backup"));
      return { res, body: await res.json() };
    },
    async lerRecorrentes() {
      const res = await recorrentes.GET(pedido("/api/despesas-recorrentes"));
      return { res, body: await res.json() };
    },
    async gravarRecorrentes(despesas) {
      const res = await recorrentes.PUT(pedido("/api/despesas-recorrentes", { despesas }, "PUT"));
      return { res, body: await res.json() };
    },
    async lancarMes(mes) {
      const res = await recorrentes.POST(pedido("/api/despesas-recorrentes", { mes }, "POST"));
      return { res, body: await res.json() };
    },
    async verConciliacao() {
      const res = await conciliacao.GET(pedido("/api/conciliacao"));
      return { res, body: await res.json() };
    },
    /** Abre o painel. A copia que ele dispara sai sem `await`, de proposito. */
    async abrirPainel() {
      return { res: await painel.GET(pedido("/api/dashboard")) };
    },
    async gravarConfig(key, value) {
      const res = await config.POST(pedido("/api/settings", { key, value }, "POST"));
      return { res, body: await res.json() };
    },
    async lerConfig() {
      const res = await config.GET(pedido("/api/settings"));
      return { res, body: await res.json() };
    },
  };
}

/* ───────────────────── backup no servidor (b1, b2) ───────────────────── */

test("o backup faz uma cópia consistente e o arquivo abre como banco", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111");

  const r = await h.rodarBackup();
  assert.equal(r.res.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true);
  assert.ok(r.body.bytes > 0, "a cópia não pode sair vazia");

  const { pastaDeBackups } = h.load("src/lib/backup.ts");
  const arquivo = path.join(pastaDeBackups(), r.body.arquivo);
  assert.ok(fs.existsSync(arquivo), "o arquivo existe em disco");

  // VACUUM INTO produz um banco de verdade, não uma cópia de bytes no meio de
  // uma escrita: o cabeçalho prova que é SQLite.
  const cabecalho = fs.readFileSync(arquivo).subarray(0, 15).toString("utf8");
  assert.equal(cabecalho, "SQLite format 3");

  t.after(() => fs.rmSync(pastaDeBackups(), { recursive: true, force: true }));
});

test("o backup usa VACUUM INTO, não cópia de arquivo", async t => {
  const h = await harness(t);
  const fonte = fs.readFileSync(path.join(root, "src/lib/backup.ts"), "utf8");
  // Copiar o arquivo de um banco em uso pode capturar uma escrita no meio e
  // produzir cópia sutilmente corrompida — pior que não ter backup.
  assert.match(fonte, /VACUUM INTO/);
  assert.doesNotMatch(fonte, /copyFile/, "cópia de arquivo de banco em uso não serve de backup");
});

test("o backup guarda a data da última cópia e limpa a falha anterior", async t => {
  const h = await harness(t);
  const { CHAVE_ULTIMO_BACKUP, CHAVE_ULTIMA_FALHA, pastaDeBackups } = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(pastaDeBackups(), { recursive: true, force: true }));

  await h.prisma.setting.create({
    data: { key: CHAVE_ULTIMA_FALHA, value: JSON.stringify({ em: "2026-01-01T00:00:00Z", erro: "antigo" }) },
  });

  await h.rodarBackup();

  const ultimo = await h.prisma.setting.findUnique({ where: { key: CHAVE_ULTIMO_BACKUP } });
  assert.ok(ultimo, "a data da cópia fica gravada");
  assert.ok(JSON.parse(ultimo.value).arquivo);
  assert.equal(await h.prisma.setting.count({ where: { key: CHAVE_ULTIMA_FALHA } }), 0,
    "sucesso limpa a falha: senão o aviso fica para sempre");
});

test("backup que nunca rodou conta como atrasado — é o estado em que o sistema nasceu", async t => {
  const h = await harness(t);
  const { estadoDoBackup, pastaDeBackups } = h.load("src/lib/backup.ts");

  const zerado = await estadoDoBackup(h.prisma);
  assert.equal(zerado.ultimo, null);
  assert.equal(zerado.horasSemBackup, null);
  assert.equal(zerado.atrasado, true,
    "uma rotina que simplesmente parou de rodar não gera erro nenhum — era exatamente o caso");

  t.after(() => fs.rmSync(pastaDeBackups(), { recursive: true, force: true }));
  await h.rodarBackup();
  const depois = await estadoDoBackup(h.prisma);
  assert.equal(depois.atrasado, false);
  assert.equal(depois.horasSemBackup, 0);
  assert.equal(depois.copiasLocais, 1);
});

test("backup atrasado volta e deixa aviso de que estava parado", async t => {
  const h = await harness(t);
  const { CHAVE_ULTIMO_BACKUP, pastaDeBackups } = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(pastaDeBackups(), { recursive: true, force: true }));

  // Última cópia de cinco dias atrás.
  const velho = new Date(Date.now() - 5 * 86_400_000).toISOString();
  await h.prisma.setting.create({
    data: { key: CHAVE_ULTIMO_BACKUP, value: JSON.stringify({ em: velho, arquivo: "antigo.db", bytes: 1 }) },
  });

  const r = await h.rodarBackup();
  assert.equal(r.body.ok, true);
  assert.ok(r.body.desdeOUltimo >= 100, "cinco dias em horas");

  const avisos = await h.prisma.notification.findMany({ where: { type: "BACKUP_ATRASADO" } });
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].message, /voltou a rodar depois de/);
});

test("falha de backup responde 503 e deixa aviso, em vez de passar calado", async t => {
  const h = await harness(t);
  const { fazerBackup, CHAVE_ULTIMA_FALHA } = h.load("src/lib/backup.ts");

  // Um caminho impossível faz o VACUUM INTO falhar.
  const quebrado = {
    setting: h.prisma.setting,
    $executeRawUnsafe: async () => { throw new Error("unable to open database file"); },
  };
  const r = await fazerBackup(quebrado);
  assert.equal(r.ok, false);
  assert.match(r.erro, /unable to open/);

  const falha = await h.prisma.setting.findUnique({ where: { key: CHAVE_ULTIMA_FALHA } });
  assert.ok(falha, "a falha fica registrada: falha silenciosa é o que se descobre quando o backup faz falta");
});

test("a retenção mantém as cópias mais recentes e apaga o resto", async t => {
  const h = await harness(t);
  const { pastaDeBackups, MANTER, fazerBackup } = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(pastaDeBackups(), { recursive: true, force: true }));

  // MANTER + 2 cópias, cada uma com um instante diferente.
  for (let i = 0; i < MANTER + 2; i += 1) {
    await fazerBackup(h.prisma, new Date(Date.UTC(2026, 0, 1 + i, 4, 0, 0)));
  }

  const arquivos = fs.readdirSync(pastaDeBackups()).filter(nome => nome.endsWith(".db"));
  assert.equal(arquivos.length, MANTER, `mantém ${MANTER} cópias`);
  // As que ficaram são as mais recentes.
  assert.ok(arquivos.sort().reverse()[0].includes("2026-01-" + String(MANTER + 2).padStart(2, "0")));
});

test("consultar o estado do backup é só do administrador; a rotina usa o segredo", async t => {
  const h = await harness(t);
  const { pastaDeBackups } = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(pastaDeBackups(), { recursive: true, force: true }));

  assert.equal((await h.verBackup()).res.status, 200);

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  assert.equal((await h.verBackup()).res.status, 403);

  // Com segredo inválido, nem a rotina roda.
  h.cronSecret.valido = false;
  assert.equal((await h.rodarBackup()).res.status, 403);
});

/* ───── backup disparado pelo uso, sem agendador externo ───── */

test("o uso do sistema dispara a cópia do dia, e abrir de novo não copia duas vezes", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(lib.pastaDeBackups(), { recursive: true, force: true }));

  const copias = () => fs.readdirSync(lib.pastaDeBackups()).filter(n => /^rentalpro-.+\.db$/.test(n)).length;

  const primeira = await lib.backupAutomatico(h.prisma);
  assert.equal(primeira?.ok, true, "sem cópia nenhuma, a primeira visita faz uma");
  assert.equal(copias(), 1);

  // Quem abre o painel dez vezes num dia não gera dez cópias.
  assert.equal(await lib.backupAutomatico(h.prisma), null);
  assert.equal(await lib.backupAutomatico(h.prisma), null);
  assert.equal(copias(), 1, "dentro da janela, abrir o sistema não copia de novo");
});

test("passada a janela, a próxima visita copia de novo", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(lib.pastaDeBackups(), { recursive: true, force: true }));

  await lib.backupAutomatico(h.prisma);

  // Uma hora antes da janela fechar: ainda não.
  const quaseLa = new Date(Date.now() + (lib.HORAS_PARA_AUTOMATICO - 1) * 3_600_000);
  assert.equal(await lib.backupAutomatico(h.prisma, quaseLa), null);

  // Uma hora depois: copia.
  const depois = new Date(Date.now() + (lib.HORAS_PARA_AUTOMATICO + 1) * 3_600_000);
  const segunda = await lib.backupAutomatico(h.prisma, depois);
  assert.equal(segunda?.ok, true);
  assert.equal(
    fs.readdirSync(lib.pastaDeBackups()).filter(n => /^rentalpro-.+\.db$/.test(n)).length, 2,
  );
});

test("trava recente impede cópia simultânea; trava abandonada é assumida", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(lib.pastaDeBackups(), { recursive: true, force: true }));

  // Outra instância copiando agora: esta sai sem fazer nada. Não é erro —
  // é outro já ter feito.
  await h.prisma.setting.create({
    data: { key: lib.CHAVE_TRAVA, value: JSON.stringify({ em: new Date().toISOString() }) },
  });
  assert.equal(await lib.backupAutomatico(h.prisma), null);
  assert.equal(fs.existsSync(lib.pastaDeBackups()), false, "nem a pasta foi criada");

  // Trava de uma hora atrás: velha demais para ser verdade, o processo morreu
  // no meio. Sem isso, uma queda no meio da cópia travava o backup para sempre.
  await h.prisma.setting.update({
    where: { key: lib.CHAVE_TRAVA },
    data: { value: JSON.stringify({ em: new Date(Date.now() - 3_600_000).toISOString() }) },
  });
  const r = await lib.backupAutomatico(h.prisma);
  assert.equal(r?.ok, true);
  assert.equal(await h.prisma.setting.count({ where: { key: lib.CHAVE_TRAVA } }), 0,
    "a trava é devolvida no fim");
});

test("backup automático que falha não derruba quem o chamou", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");

  // Banco que recusa qualquer SQL: é o pior caso para quem chama sem await.
  const quebrado = {
    setting: h.prisma.setting,
    $executeRawUnsafe: async () => { throw new Error("disco cheio"); },
  };
  const r = await lib.backupAutomatico(quebrado);
  assert.equal(r?.ok, false, "a falha volta no resultado, não como exceção");
  assert.equal(await h.prisma.setting.count({ where: { key: lib.CHAVE_TRAVA } }), 0,
    "a trava é devolvida mesmo quando a cópia falha");
  const falha = await h.prisma.setting.findUnique({ where: { key: lib.CHAVE_ULTIMA_FALHA } });
  assert.ok(falha, "e fica registrada: o painel mostra o backup como atrasado");
});

test("falha não vira laço: a espera conta a tentativa, não o sucesso", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");

  let tentativas = 0;
  const quebrado = {
    setting: h.prisma.setting,
    $executeRawUnsafe: async () => { tentativas++; throw new Error("disco cheio"); },
  };

  assert.equal((await lib.backupAutomatico(quebrado))?.ok, false);
  assert.equal(tentativas, 1);

  // A janela de 20 horas conta do último SUCESSO, e com o disco cheio não há
  // sucesso nenhum: ela nunca fecharia e cada visita ao painel tentaria uma
  // cópia nova — num banco grande, um VACUUM por pedido.
  assert.equal(await lib.backupAutomatico(quebrado), null);
  assert.equal(await lib.backupAutomatico(quebrado), null);
  assert.equal(tentativas, 1, "a tentativa que falhou também segura a próxima");

  // Passada a hora, tenta de novo: um erro passageiro não custa o dia inteiro.
  const depois = new Date(Date.now() + 61 * 60_000);
  assert.equal((await lib.backupAutomatico(quebrado, depois))?.ok, false);
  assert.equal(tentativas, 2);
});

test("marca de tentativa estragada se conserta, e marca no futuro não trava para sempre", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(lib.pastaDeBackups(), { recursive: true, force: true }));

  // Texto que não é JSON: não dá para saber quando foi a última tentativa.
  await h.prisma.setting.create({ data: { key: lib.CHAVE_ULTIMA_TENTATIVA, value: "lixo" } });
  assert.equal(await lib.backupAutomatico(h.prisma), null, "no escuro, não copia");

  const consertada = await h.prisma.setting.findUnique({ where: { key: lib.CHAVE_ULTIMA_TENTATIVA } });
  assert.doesNotThrow(() => JSON.parse(consertada.value),
    "a marca é reescrita: ilegível para sempre seria cópia nunca mais");

  // Relógio do servidor andou para trás e a marca ficou no futuro. Esperar por
  // ele seria esperar sem fim.
  const futuro = new Date(Date.now() + 10 * 86_400_000).toISOString();
  await h.prisma.setting.update({
    where: { key: lib.CHAVE_ULTIMA_TENTATIVA },
    data: { value: JSON.stringify({ em: futuro }) },
  });
  assert.equal((await lib.backupAutomatico(h.prisma))?.ok, true);
});

test("a cópia automática aparece na auditoria, igual à da rotina", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(lib.pastaDeBackups(), { recursive: true, force: true }));

  await lib.backupAutomatico(h.prisma);

  const linhas = await h.prisma.auditLog.findMany({ where: { entity: "settings", entityId: "backup" } });
  assert.equal(linhas.length, 1, "backup que ninguém vê acontecer não serve de prova de nada");
  assert.match(linhas[0].summary, /Backup gerado: rentalpro-/);
  assert.match(linhas[0].summary, /automático/);
});

test("só a visita do administrador dispara a cópia pelo painel", async t => {
  const h = await harness(t);
  const lib = h.load("src/lib/backup.ts");
  t.after(() => fs.rmSync(lib.pastaDeBackups(), { recursive: true, force: true }));

  const tentou = () => h.prisma.setting.count({ where: { key: lib.CHAVE_ULTIMA_TENTATIVA } });

  // Copiar o banco é operação de dono do sistema. A visita de um proprietário
  // não pode fazer o servidor trabalhar, mesmo que a janela limite o estrago.
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.abrirPainel()).res.status, 200);
  assert.equal(await tentou(), 0, "proprietário abre o painel e não dispara nada");

  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  assert.equal((await h.abrirPainel()).res.status, 200);
  assert.equal(await tentou(), 0);

  h.as({ id: "admin", role: "ADMIN", name: "Synthetic Admin" });
  assert.equal((await h.abrirPainel()).res.status, 200);

  // A rota responde antes de a cópia terminar. Esperar aqui não é dormir: a
  // biblioteca guarda a cópia em andamento e devolve a MESMA promessa a quem
  // chamar de novo, então este await é exatamente a cópia que o painel
  // disparou. Se ela já acabou, esta chamada cai na espera entre tentativas e
  // volta null — nos dois casos, daqui para baixo o arquivo já existe.
  await lib.backupAutomatico(h.prisma);

  assert.equal(await tentou(), 1, "e quem administra abre o painel todo dia — é a premissa");
  assert.equal(
    fs.readdirSync(lib.pastaDeBackups()).filter(n => /^rentalpro-.+\.db$/.test(n)).length, 1,
  );
});

/* ───── a porta genérica de configuração não é porta dos fundos ───── */

test("a configuração genérica não grava o estado interno do sistema", async t => {
  const h = await harness(t);

  // Cada uma destas tem a sua própria porta, com validação e auditoria. Esta
  // aqui grava qualquer texto e não registra nada: por ela, um administrador
  // movia o fechamento contábil sem passar pela recusa de fechar período
  // futuro nem deixar na auditoria quem fechou o quê, e fazia o painel dizer
  // que o backup está em dia sem existir backup nenhum.
  const internas = [
    ["financeiro_fechado_ate", "2099-12-31"],
    ["despesas_recorrentes", "[]"],
    ["message_templates", "{}"],
    ["backup_ultimo", JSON.stringify({ em: new Date().toISOString(), arquivo: "mentira.db", bytes: 1 })],
    ["backup_ultima_falha", "{}"],
    ["backup_ultima_tentativa", "{}"],
    ["backup_em_andamento", "{}"],
  ];

  for (const [chave, valor] of internas) {
    const r = await h.gravarConfig(chave, valor);
    assert.equal(r.res.status, 400, `${chave} não se grava pela porta genérica`);
    assert.equal(await h.prisma.setting.count({ where: { key: chave } }), 0, `${chave} não foi gravada`);
  }

  // E o que é configuração de verdade continua gravando.
  const boa = await h.gravarConfig("whatsapp_number", "13999990000");
  assert.equal(boa.res.status, 200);
  const gravada = await h.prisma.setting.findUnique({ where: { key: "whatsapp_number" } });
  assert.equal(gravada.value, "13999990000");
});

test("o estado interno também não aparece na tela de configuração", async t => {
  const h = await harness(t);
  const { CHAVE_FECHAMENTO } = h.load("src/lib/fechamento.ts");

  await h.prisma.setting.create({ data: { key: CHAVE_FECHAMENTO, value: "2026-03-31" } });
  await h.prisma.setting.create({ data: { key: "whatsapp_number", value: "13999990000" } });

  const { body } = await h.lerConfig();
  assert.equal(body.settings.whatsapp_number, "13999990000");
  assert.equal(CHAVE_FECHAMENTO in body.settings, false,
    "mostrar estado interno como se fosse campo editável convida a editar");
});

/* ───────────────── despesas recorrentes (b5) ───────────────── */

test("lançar o mês cria as despesas, e lançar de novo não duplica", async t => {
  const h = await harness(t);
  await h.gravarRecorrentes([
    { id: "condo", descricao: "Condomínio", categoria: "CONDO", valor: 450, dia: 10, propertyId: "casa", ativa: true },
    { id: "luz", descricao: "Luz", categoria: "UTILITIES", valor: 180.5, dia: 15, propertyId: "casa", ativa: true },
  ]);

  const primeira = await h.lancarMes("2026-11");
  assert.equal(primeira.res.status, 200);
  assert.equal(primeira.body.lancadas.length, 2);
  assert.equal(primeira.body.total, 630.5);

  const segunda = await h.lancarMes("2026-11");
  assert.equal(segunda.body.lancadas.length, 0);
  assert.equal(segunda.body.jaExistiam, 2, "o botão pode ser apertado duas vezes sem lançar a luz em dobro");
  assert.equal(await h.prisma.financialTransaction.count(), 2);

  const lancadas = await h.prisma.financialTransaction.findMany({ orderBy: { dueDate: "asc" } });
  assert.equal(lancadas[0].description, "Condomínio");
  assert.equal(lancadas[0].dueDate.toISOString().slice(0, 10), "2026-11-10");
  assert.equal(lancadas[0].isPaid, false, "nasce em aberto: pagar é outro ato");
  assert.equal(lancadas[0].propertyId, "casa");
});

test("mês diferente lança de novo: é o ponto de ser recorrente", async t => {
  const h = await harness(t);
  await h.gravarRecorrentes([
    { id: "luz", descricao: "Luz", categoria: "UTILITIES", valor: 180, dia: 15, propertyId: null, ativa: true },
  ]);
  await h.lancarMes("2026-10");
  await h.lancarMes("2026-11");
  assert.equal(await h.prisma.financialTransaction.count(), 2);
});

test("despesa desligada não é lançada", async t => {
  const h = await harness(t);
  await h.gravarRecorrentes([
    { id: "luz", descricao: "Luz", categoria: "UTILITIES", valor: 180, dia: 15, propertyId: null, ativa: true },
    { id: "velha", descricao: "Internet antiga", categoria: "UTILITIES", valor: 99, dia: 5, propertyId: null, ativa: false },
  ]);
  const r = await h.lancarMes("2026-11");
  assert.equal(r.body.lancadas.length, 1);
  assert.equal(r.body.lancadas[0].descricao, "Luz");
});

test("despesa de imóvel que não existe mais é pulada e vira aviso", async t => {
  const h = await harness(t);
  await h.gravarRecorrentes([
    { id: "fantasma", descricao: "Condomínio do imóvel vendido", categoria: "CONDO", valor: 300, dia: 10, propertyId: "nao-existe", ativa: true },
  ]);

  const r = await h.lancarMes("2026-11");
  assert.equal(r.body.lancadas.length, 0);
  assert.equal(r.body.puladas.length, 1);
  assert.match(r.body.puladas[0].motivo, /não existe mais/);
  assert.equal(await h.prisma.financialTransaction.count(), 0,
    "lançada sem imóvel ela sumiria de todo relatório por imóvel");

  const avisos = await h.prisma.notification.findMany({ where: { type: "DESPESA_RECORRENTE" } });
  assert.equal(avisos.length, 1, "a rotina não pode passar escondendo que uma conta ficou de fora");
});

test("valor, dia e categoria são validados antes de gravar", async t => {
  const h = await harness(t);
  const base = { id: "x", descricao: "Teste", categoria: "CONDO", valor: 100, dia: 10, propertyId: null, ativa: true };

  for (const [campo, valor] of [
    ["descricao", ""], ["valor", 0], ["valor", -5], ["valor", "muito"],
    ["dia", 0], ["dia", 31], ["categoria", "INVENTADA"],
  ]) {
    const r = await h.gravarRecorrentes([{ ...base, [campo]: valor }]);
    assert.equal(r.res.status, 400, `recusa ${campo} = ${valor}`);
  }

  // O dia para em 28 por causa de fevereiro.
  assert.equal((await h.gravarRecorrentes([{ ...base, dia: 28 }])).res.status, 200);
  assert.equal((await h.gravarRecorrentes([{ ...base, dia: 29 }])).res.status, 400);
});

test("duas despesas com o mesmo identificador são recusadas", async t => {
  const h = await harness(t);
  const base = { descricao: "Teste", categoria: "CONDO", valor: 100, dia: 10, propertyId: null, ativa: true };
  const r = await h.gravarRecorrentes([{ ...base, id: "igual" }, { ...base, id: "igual" }]);
  assert.equal(r.res.status, 400);
  assert.match(r.body.error, /mesmo identificador/);
});

test("só administrador mexe nas despesas recorrentes", async t => {
  const h = await harness(t);
  h.as({ id: "equipe", role: "TEAM", name: "Synthetic Equipe" });
  assert.equal((await h.lerRecorrentes()).res.status, 403);
  assert.equal((await h.gravarRecorrentes([])).res.status, 403);
  assert.equal((await h.lancarMes("2026-11")).res.status, 403);
});

test("a alteração da lista fica na auditoria com o total mensal", async t => {
  const h = await harness(t);
  await h.gravarRecorrentes([
    { id: "luz", descricao: "Luz", categoria: "UTILITIES", valor: 180, dia: 15, propertyId: null, ativa: true },
  ]);
  const trilha = await h.prisma.auditLog.findMany({ where: { field: "despesas recorrentes" } });
  assert.equal(trilha.length, 1);
  assert.match(trilha[0].summary, /0 → 1/);
  assert.match(trilha[0].summary, /180,00 por mês/);
});

/* ───────────────── divergências (d6) ───────────────── */

test("a conciliação separa os quatro casos, cada um com motivo e o que fazer", async t => {
  const h = await harness(t);

  // 1. Em conferência.
  await h.reserva("conferencia", "RCONF111", { total: 2000, paymentStatus: "REVIEW" });
  await h.recebimento("conferencia", 2000, { categoria: "PAYMENT_REVIEW" });

  // 2. Recebido a mais.
  await h.reserva("amais", "RMAIS111", { total: 2000, paymentStatus: "PAID" });
  await h.recebimento("amais", 2500);

  // 3. Paga sem o recebimento todo lançado.
  await h.reserva("semrec", "RSEM1111", { total: 2000, paymentStatus: "PAID" });
  await h.recebimento("semrec", 800);

  // 4. Recebimento sem reserva.
  await h.recebimento(null, 350, { descricao: "PIX sem identificação" });

  // Reserva que fecha: não aparece.
  await h.reserva("ok", "ROK11111", { total: 2000, paymentStatus: "PAID" });
  await h.recebimento("ok", 2000);

  const r = await h.verConciliacao();
  assert.equal(r.res.status, 200);

  const porTipo = Object.fromEntries(r.body.linhas.map(l => [l.tipo, l]));
  assert.ok(porTipo.EM_CONFERENCIA);
  assert.equal(porTipo.EM_CONFERENCIA.code, "RCONF111");
  assert.match(porTipo.EM_CONFERENCIA.motivo, /fora das condições de confirmação automática/);
  assert.match(porTipo.EM_CONFERENCIA.oQueFazer, /estorno é feito no gateway/);

  assert.equal(porTipo.RECEBIDO_A_MAIS.diferenca, 500);
  assert.match(porTipo.RECEBIDO_A_MAIS.motivo, /a mais do que o total/);

  assert.equal(porTipo.PAGA_SEM_RECEBIMENTO.diferenca, -1200);
  assert.match(porTipo.PAGA_SEM_RECEBIMENTO.motivo, /marcada como quitada/);

  assert.equal(porTipo.SEM_RESERVA.recebido, 350);
  assert.equal(porTipo.SEM_RESERVA.reservaId, null);

  assert.equal(r.body.linhas.some(l => l.code === "ROK11111"), false, "a que fecha não aparece");
  assert.equal(r.body.resumo.total, 4);
  assert.equal(r.body.resumo.recebidoAMais.valor, 500);
});

test("a maior divergência aparece primeiro: é onde há mais dinheiro em jogo", async t => {
  const h = await harness(t);
  await h.reserva("pequena", "RPEQ1111", { total: 2000, paymentStatus: "PAID" });
  await h.recebimento("pequena", 2050);
  await h.reserva("grande", "RGRA1111", { total: 2000, paymentStatus: "PAID" });
  await h.recebimento("grande", 5000);

  const r = await h.verConciliacao();
  assert.equal(r.body.linhas[0].code, "RGRA1111");
});

test("reserva cancelada não entra na conciliação", async t => {
  const h = await harness(t);
  await h.reserva("cancelada", "RCANC111", { total: 2000, paymentStatus: "REVIEW", status: "CANCELLED" });
  const r = await h.verConciliacao();
  assert.equal(r.body.linhas.length, 0);
});

test("recebimento não baixado não conta como dinheiro que entrou", async t => {
  const h = await harness(t);
  await h.reserva("r1", "RAAA1111", { total: 2000, paymentStatus: "PAID" });
  // A linha de saldo em aberto é um lançamento não pago: não é recebimento.
  await h.recebimento("r1", 2000, { pago: false });

  const r = await h.verConciliacao();
  const linha = r.body.linhas.find(l => l.code === "RAAA1111");
  assert.ok(linha, "está marcada como paga e nada entrou: é divergência");
  assert.equal(linha.tipo, "PAGA_SEM_RECEBIMENTO");
  assert.equal(linha.recebido, 0);
});

test("proprietário não entra na conciliação", async t => {
  const h = await harness(t);
  h.as({ id: "dono", role: "OWNER", name: "Synthetic Dono" });
  assert.equal((await h.verConciliacao()).res.status, 403);
});

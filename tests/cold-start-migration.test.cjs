/**
 * Estrutura do banco no arranque (src/lib/db-migrations.ts).
 *
 * O banco de produção é um arquivo SQLite num volume. Quando o `prisma db push`
 * do entrypoint não roda — porque a plataforma substituiu o start command do
 * container, por exemplo —, a coluna nova simplesmente não existe e toda
 * consulta que a seleciona falha. Foi assim que a tela de Usuários apareceu
 * vazia em 01/12/2026, logo depois de `users.commissionRate` entrar no schema.
 *
 * Os outros testes não pegam isso: o banco sintético deles é criado a partir do
 * schema e já nasce com tudo. Aqui conferimos a própria lista de instruções,
 * que é o que salva o deploy nesse cenário.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Prisma } = require("@prisma/client");

const raiz = path.resolve(__dirname, "..");
const ler = (...partes) => fs.readFileSync(path.resolve(raiz, ...partes), "utf8");
const fonte = ler("src", "lib", "db-migrations.ts");

/** Cada ALTER TABLE declarado na lista. */
function colunasDaMigracao() {
  const encontradas = [];
  const padrao = /ALTER TABLE\s+(\w+)\s+ADD COLUMN\s+(\w+)/g;
  let achado;
  while ((achado = padrao.exec(fonte)) !== null) encontradas.push({ tabela: achado[1], coluna: achado[2] });
  return encontradas;
}

/** Cada CREATE TABLE declarado na lista, com as colunas que ele cria. */
function tabelasDaMigracao() {
  const encontradas = [];
  const padrao = /CREATE TABLE IF NOT EXISTS\s+(\w+)\s*\(([\s\S]*?)\n\s*\)/g;
  let achado;
  while ((achado = padrao.exec(fonte)) !== null) {
    const colunas = achado[2]
      .split(",")
      .map(linha => linha.trim().split(/\s+/)[0])
      .filter(nome => /^\w+$/.test(nome));
    encontradas.push({ tabela: achado[1], colunas });
  }
  return encontradas;
}

/** Colunas que o schema realmente tem, por nome de tabela no banco. */
function colunasDoSchema() {
  const mapa = new Map();
  for (const model of Prisma.dmmf.datamodel.models) {
    const tabela = model.dbName || model.name;
    mapa.set(tabela, new Set(model.fields
      .filter(campo => campo.kind === "scalar" || campo.kind === "enum")
      .map(campo => campo.dbName || campo.name)));
  }
  return mapa;
}

test("toda coluna da migração de cold start existe no schema", () => {
  const schema = colunasDoSchema();
  const migracao = colunasDaMigracao();
  assert.ok(migracao.length > 0, "a lista de migração não pode estar vazia");
  for (const { tabela, coluna } of migracao) {
    const colunas = schema.get(tabela);
    assert.ok(colunas, `a migração mexe na tabela ${tabela}, que não existe no schema`);
    assert.ok(colunas.has(coluna),
      `${tabela}.${coluna} está na migração mas não no schema — o ALTER TABLE nunca serve para nada ` +
      `e o erro é engolido como aviso`);
  }
});

test("toda tabela criada no arranque bate com o schema, coluna por coluna", () => {
  const schema = colunasDoSchema();
  const tabelas = tabelasDaMigracao();
  assert.ok(tabelas.length > 0, "nenhum CREATE TABLE encontrado — a leitura da lista quebrou");
  for (const { tabela, colunas } of tabelas) {
    const doSchema = schema.get(tabela);
    assert.ok(doSchema, `o arranque cria a tabela ${tabela}, que não existe no schema`);
    for (const coluna of colunas) {
      assert.ok(doSchema.has(coluna), `${tabela}.${coluna} é criada no arranque mas não existe no schema`);
    }
    // O outro lado: uma coluna do schema que o CREATE TABLE esquece só aparece
    // como erro em produção, na primeira consulta que a seleciona.
    for (const coluna of doSchema) {
      assert.ok(colunas.includes(coluna),
        `${tabela}.${coluna} está no schema mas o CREATE TABLE do arranque não a cria`);
    }
  }
});

test("as colunas críticas estão na lista de arranque", () => {
  const migracao = colunasDaMigracao().map(item => item.tabela + "." + item.coluna);
  // Sem estas, a tela de Usuários, a lista de reservas, o painel de comissões e
  // a operação da limpeza quebram em qualquer ambiente onde o "db push" do boot
  // não tenha rodado.
  const obrigatorias = [
    "users.commissionRate",
    "reservations.collaboratorId",
    "reservations.collaboratorRate",
    "reservations.collaboratorCommission",
    "financial_transactions.payeeUserId",
    "financial_transactions.payeeCleanerId",
    "financial_transactions.receiptUrl",
    "financial_transactions.receiptAt",
    "financial_transactions.receiptById",
    "property_items.photos",
    "properties.cleaningCost",
    "properties.cleaningChecklist",
    "cleanings.photosBefore",
    "cleanings.checklist",
  ];
  for (const coluna of obrigatorias) {
    assert.ok(migracao.includes(coluna),
      `${coluna} entrou no schema mas ficou fora da estrutura de arranque`);
  }
});

test("o arranque e a rota manual usam a mesma lista, não duas cópias", () => {
  // Antes as instruções estavam escritas à mão nos dois arquivos: bastava
  // esquecer uma linha para o banco da rota ficar diferente do do arranque.
  for (const arquivo of [
    ["src", "lib", "prisma.ts"],
    ["src", "app", "api", "migrate", "route.ts"],
  ]) {
    const conteudo = ler(...arquivo);
    assert.match(conteudo, /applyDbStatements/,
      `${arquivo.join("/")} deveria aplicar a estrutura pela lista compartilhada`);
    assert.doesNotMatch(conteudo, /ALTER TABLE/,
      `${arquivo.join("/")} voltou a escrever ALTER TABLE à mão — as duas listas vão divergir de novo`);
  }
});

test("a tabela de auditoria guarda o antes, o depois e o autor", () => {
  const auditoria = Prisma.dmmf.datamodel.models.find(m => (m.dbName || m.name) === "audit_logs");
  assert.ok(auditoria, "audit_logs não existe no schema");
  const campos = new Set(auditoria.fields.map(c => c.name));
  for (const campo of ["entity", "entityId", "action", "field", "before", "after", "summary", "userId", "userName", "createdAt"]) {
    assert.ok(campos.has(campo), `audit_logs.${campo} faltando — o registro não serve de prova sem ele`);
  }
  // O nome fica copiado: se a conta for apagada, o registro continua dizendo quem fez.
  const nome = auditoria.fields.find(c => c.name === "userName");
  assert.equal(nome.isRequired, true, "userName precisa ser obrigatório: é o que sobra se a conta sair");
});

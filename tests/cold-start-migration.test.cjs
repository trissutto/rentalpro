/**
 * Migração de cold start (src/lib/prisma.ts).
 *
 * O banco de produção é um arquivo SQLite num volume. Quando o `prisma db push`
 * do entrypoint não roda — porque a plataforma substituiu o start command do
 * container, por exemplo —, a coluna nova simplesmente não existe e toda
 * consulta que a seleciona falha. Foi assim que a tela de Usuários apareceu
 * vazia em 01/12/2026, logo depois de `users.commissionRate` entrar no schema.
 *
 * Os outros testes não pegam isso: o banco sintético deles é criado a partir do
 * schema e já nasce com todas as colunas. Aqui conferimos a própria lista de
 * ALTER TABLE, que é o que salva o deploy nesse cenário.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Prisma } = require("@prisma/client");

const fonte = fs.readFileSync(path.resolve(__dirname, "..", "src", "lib", "prisma.ts"), "utf8");

/** Cada ALTER TABLE declarado na migração de cold start. */
function colunasDaMigracao() {
  const encontradas = [];
  const padrao = /ALTER TABLE\s+(\w+)\s+ADD COLUMN\s+(\w+)/g;
  let achado;
  while ((achado = padrao.exec(fonte)) !== null) encontradas.push({ tabela: achado[1], coluna: achado[2] });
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

test("as colunas da comissão estão na migração de cold start", () => {
  const migracao = colunasDaMigracao().map(item => item.tabela + "." + item.coluna);
  // Sem estas, a tela de Usuários, a lista de reservas e o painel de comissões
  // quebram em qualquer ambiente onde o "db push" do boot não tenha rodado.
  const obrigatorias = [
    "users.commissionRate",
    "reservations.collaboratorId",
    "reservations.collaboratorRate",
    "reservations.collaboratorCommission",
    "financial_transactions.payeeUserId",
    "financial_transactions.receiptUrl",
    "financial_transactions.receiptAt",
    "financial_transactions.receiptById",
    "property_items.photos",
  ];
  for (const coluna of obrigatorias) {
    assert.ok(migracao.includes(coluna),
      `${coluna} entrou no schema mas ficou fora da migração de cold start`);
  }
});

test("a rota manual de migração cobre as mesmas colunas", () => {
  const rota = fs.readFileSync(path.resolve(__dirname, "..", "src", "app", "api", "migrate", "route.ts"), "utf8");
  for (const { tabela, coluna } of colunasDaMigracao()) {
    assert.match(rota, new RegExp("ALTER TABLE\\s+" + tabela + "\\s+ADD COLUMN\\s+" + coluna + "\\b"),
      `${tabela}.${coluna} está no cold start mas falta em /api/migrate, que é o caminho para forçar sem reiniciar`);
  }
});

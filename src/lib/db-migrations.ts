/**
 * Estrutura do banco aplicada no arranque.
 *
 * Por que isto existe: o `docker-entrypoint.sh` roda `prisma db push`, mas a
 * plataforma substitui o start command do container e o push não acontece.
 * Quando isso ocorre, toda consulta que seleciona uma coluna nova falha — foi
 * o que esvaziou a tela de Usuários no deploy da comissão.
 *
 * A lista mora aqui, e não em dois lugares, porque antes `lib/prisma.ts` e a
 * rota `/api/migrate` repetiam as mesmas instruções à mão: bastava esquecer uma
 * para o banco do arranque ficar diferente do banco da rota.
 *
 * Toda instrução é idempotente e pode rodar em qualquer ordem, em qualquer
 * banco, quantas vezes for. Nenhuma apaga ou reescreve dado.
 */

export interface DbStatement {
  sql: string;
  label: string;
}

/** Tabelas criadas por instrução direta: `ALTER TABLE` não cria tabela. */
const TABELAS: DbStatement[] = [
  {
    label: "audit_logs",
    sql: `CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT NOT NULL PRIMARY KEY,
      entity TEXT NOT NULL,
      entityId TEXT NOT NULL,
      action TEXT NOT NULL,
      field TEXT,
      before TEXT,
      after TEXT,
      summary TEXT NOT NULL,
      userId TEXT,
      userName TEXT NOT NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  },
  {
    label: "audit_logs (índice por registro)",
    sql: `CREATE INDEX IF NOT EXISTS audit_logs_entity_entityId_idx ON audit_logs(entity, entityId)`,
  },
  {
    label: "audit_logs (índice por data)",
    sql: `CREATE INDEX IF NOT EXISTS audit_logs_createdAt_idx ON audit_logs(createdAt)`,
  },
  {
    label: "date_blocks",
    sql: `CREATE TABLE IF NOT EXISTS date_blocks (
      id TEXT NOT NULL PRIMARY KEY,
      propertyId TEXT NOT NULL,
      startDate DATETIME NOT NULL,
      endDate DATETIME NOT NULL,
      reason TEXT NOT NULL DEFAULT 'Bloqueio',
      type TEXT NOT NULL DEFAULT 'MANUAL',
      source TEXT,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (propertyId) REFERENCES properties(id) ON DELETE CASCADE ON UPDATE CASCADE
    )`,
  },
  {
    label: "date_blocks (indice por imovel)",
    sql: `CREATE INDEX IF NOT EXISTS date_blocks_propertyId_idx ON date_blocks(propertyId)`,
  },
  {
    label: "guest_profiles",
    sql: `CREATE TABLE IF NOT EXISTS guest_profiles (
      id TEXT NOT NULL PRIMARY KEY,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      phone TEXT,
      email TEXT,
      document TEXT,
      restricted BOOLEAN NOT NULL DEFAULT false,
      restrictedReason TEXT,
      notes TEXT,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,
  },
  {
    label: "guest_profiles (chave única)",
    sql: `CREATE UNIQUE INDEX IF NOT EXISTS guest_profiles_key_key ON guest_profiles(key)`,
  },
];

/** Colunas acrescentadas a tabelas que já existem. */
const COLUNAS: DbStatement[] = [
  { label: "properties.idealGuests", sql: `ALTER TABLE properties ADD COLUMN idealGuests INTEGER NOT NULL DEFAULT 2` },
  { label: "properties.maxGuests", sql: `ALTER TABLE properties ADD COLUMN maxGuests INTEGER NOT NULL DEFAULT 6` },
  { label: "properties.extraGuestFee", sql: `ALTER TABLE properties ADD COLUMN extraGuestFee REAL NOT NULL DEFAULT 0` },
  { label: "properties.accessInstructions", sql: `ALTER TABLE properties ADD COLUMN accessInstructions TEXT` },
  { label: "properties.wifiName", sql: `ALTER TABLE properties ADD COLUMN wifiName TEXT` },
  { label: "properties.wifiPassword", sql: `ALTER TABLE properties ADD COLUMN wifiPassword TEXT` },
  { label: "properties.checkInTime", sql: `ALTER TABLE properties ADD COLUMN checkInTime TEXT DEFAULT '14:00'` },
  { label: "properties.checkOutTime", sql: `ALTER TABLE properties ADD COLUMN checkOutTime TEXT DEFAULT '12:00'` },
  { label: "financial_transactions.propertyId", sql: `ALTER TABLE financial_transactions ADD COLUMN propertyId TEXT` },

  // Promoções: estas duas eram criadas por um `ensureColumns` que rodava um
  // ALTER TABLE a CADA requisição de três rotas diferentes, cada uma com a sua
  // lista. Agora vêm daqui, uma vez, no arranque.
  { label: "promotions.imageUrl", sql: `ALTER TABLE promotions ADD COLUMN imageUrl TEXT` },
  { label: "promotions.showAsPopup", sql: `ALTER TABLE promotions ADD COLUMN showAsPopup BOOLEAN NOT NULL DEFAULT false` },

  // Comissão do colaborador (01/12/2026).
  { label: "users.commissionRate", sql: `ALTER TABLE users ADD COLUMN commissionRate REAL NOT NULL DEFAULT 0` },
  { label: "reservations.collaboratorId", sql: `ALTER TABLE reservations ADD COLUMN collaboratorId TEXT` },
  { label: "reservations.collaboratorRate", sql: `ALTER TABLE reservations ADD COLUMN collaboratorRate REAL NOT NULL DEFAULT 0` },
  { label: "reservations.collaboratorCommission", sql: `ALTER TABLE reservations ADD COLUMN collaboratorCommission REAL NOT NULL DEFAULT 0` },
  { label: "financial_transactions.payeeUserId", sql: `ALTER TABLE financial_transactions ADD COLUMN payeeUserId TEXT` },
  { label: "financial_transactions.receiptUrl", sql: `ALTER TABLE financial_transactions ADD COLUMN receiptUrl TEXT` },
  { label: "financial_transactions.receiptAt", sql: `ALTER TABLE financial_transactions ADD COLUMN receiptAt DATETIME` },
  { label: "financial_transactions.receiptById", sql: `ALTER TABLE financial_transactions ADD COLUMN receiptById TEXT` },

  // Fotos do inventário: em produção desde outubro, mas pode faltar num
  // ambiente que nunca rodou o push.
  { label: "property_items.photos", sql: `ALTER TABLE property_items ADD COLUMN photos TEXT NOT NULL DEFAULT '[]'` },

  // Retaguarda (01/12/2026): custo da faxina, conferência e pagamento da
  // diarista; beneficiário diarista no razão financeiro.
  { label: "properties.cleaningCost", sql: `ALTER TABLE properties ADD COLUMN cleaningCost REAL NOT NULL DEFAULT 0` },
  { label: "properties.cleaningChecklist", sql: `ALTER TABLE properties ADD COLUMN cleaningChecklist TEXT NOT NULL DEFAULT '[]'` },
  { label: "cleanings.photosBefore", sql: `ALTER TABLE cleanings ADD COLUMN photosBefore TEXT NOT NULL DEFAULT '[]'` },
  { label: "cleanings.checklist", sql: `ALTER TABLE cleanings ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]'` },
  { label: "financial_transactions.payeeCleanerId", sql: `ALTER TABLE financial_transactions ADD COLUMN payeeCleanerId TEXT` },

  // Pesquisa de satisfacao no check-out.
  { label: "reservations.reviewRating", sql: `ALTER TABLE reservations ADD COLUMN reviewRating INTEGER` },
  { label: "reservations.reviewComment", sql: `ALTER TABLE reservations ADD COLUMN reviewComment TEXT` },
  { label: "reservations.reviewedAt", sql: `ALTER TABLE reservations ADD COLUMN reviewedAt DATETIME` },
];

/** Tudo, na ordem de aplicação: tabela antes de qualquer coluna dela. */
export const DB_STATEMENTS: DbStatement[] = [...TABELAS, ...COLUNAS];

/** "Já existe" não é falha: é o caso normal a partir do segundo arranque. */
export function jaExiste(mensagem: string): boolean {
  return /duplicate column|already exists/i.test(mensagem);
}

export interface DbStatementResult {
  label: string;
  status: "aplicado" | "existia" | "falhou";
  erro?: string;
}

const ADD_COLUMN = /^ALTER TABLE\s+(\w+)\s+ADD COLUMN\s+(\w+)/i;

/**
 * Aplica a estrutura. Nunca lança: um banco que já está em dia devolve tudo
 * como "existia", e uma instrução que falha não impede as seguintes.
 *
 * `consultar` é opcional e serve só para calar o log. Sem ele, cada coluna que
 * já existe faz o SQLite recusar o ALTER TABLE, e o Prisma registra isso como
 * erro: a partir do segundo arranque o log abre com dezenas de linhas
 * vermelhas normais. O problema não é a feiura — é que uma falha de verdade
 * passa a ser indistinguível do barulho. Com ele, pergunta-se ao banco antes
 * de tentar.
 *
 * Tabela que não existe continua caindo no caminho do erro, e deve: aí o aviso
 * é legítimo.
 */
export async function applyDbStatements(
  executar: (sql: string) => Promise<unknown>,
  consultar?: (sql: string) => Promise<unknown>,
): Promise<DbStatementResult[]> {
  const resultados: DbStatementResult[] = [];

  /** Colunas por tabela, perguntadas ao banco uma vez só. */
  const colunasDe = new Map<string, Set<string> | null>();
  async function colunas(tabela: string): Promise<Set<string> | null> {
    if (colunasDe.has(tabela)) return colunasDe.get(tabela)!;
    let conhecidas: Set<string> | null = null;
    if (consultar) {
      try {
        const linhas = await consultar(`PRAGMA table_info(${tabela})`);
        // Tabela ausente devolve lista vazia: aí não se sabe nada e deixa tentar.
        if (Array.isArray(linhas) && linhas.length) {
          conhecidas = new Set(linhas.map(linha => String((linha as { name?: unknown }).name ?? "")));
        }
      } catch {
        conhecidas = null;
      }
    }
    colunasDe.set(tabela, conhecidas);
    return conhecidas;
  }

  for (const { sql, label } of DB_STATEMENTS) {
    const alvo = ADD_COLUMN.exec(sql.trim());
    if (alvo) {
      const conhecidas = await colunas(alvo[1]);
      if (conhecidas?.has(alvo[2])) {
        resultados.push({ label, status: "existia" });
        continue;
      }
    }
    try {
      await executar(sql);
      resultados.push({ label, status: "aplicado" });
      // A coluna nova passa a existir para as instruções seguintes.
      if (alvo) colunasDe.get(alvo[1])?.add(alvo[2]);
    } catch (erro: unknown) {
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      resultados.push(
        jaExiste(mensagem) ? { label, status: "existia" } : { label, status: "falhou", erro: mensagem },
      );
    }
  }
  return resultados;
}

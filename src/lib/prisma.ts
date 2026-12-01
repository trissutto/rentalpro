import { PrismaClient } from "@prisma/client";
import { recuperarAdmin } from "./admin-recovery";

const globalForPrisma = globalThis as unknown as {
  prisma: PrismaClient;
  migrationDone: boolean;
};

export const prisma =
  globalForPrisma.prisma ||
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;

// Auto-migration: add new columns if they don't exist yet.
// Safe to run on every cold start — each ALTER TABLE is idempotent.
async function runMigrations() {
  if (globalForPrisma.migrationDone) return;
  globalForPrisma.migrationDone = true;

  const migrations: [string, string][] = [
    [
      `ALTER TABLE properties ADD COLUMN idealGuests INTEGER NOT NULL DEFAULT 2`,
      "properties.idealGuests",
    ],
    [
      `ALTER TABLE properties ADD COLUMN maxGuests INTEGER NOT NULL DEFAULT 6`,
      "properties.maxGuests",
    ],
    [
      `ALTER TABLE properties ADD COLUMN extraGuestFee REAL NOT NULL DEFAULT 0`,
      "properties.extraGuestFee",
    ],
    [
      `ALTER TABLE properties ADD COLUMN accessInstructions TEXT`,
      "properties.accessInstructions",
    ],
    [
      `ALTER TABLE properties ADD COLUMN wifiName TEXT`,
      "properties.wifiName",
    ],
    [
      `ALTER TABLE properties ADD COLUMN wifiPassword TEXT`,
      "properties.wifiPassword",
    ],
    [
      `ALTER TABLE properties ADD COLUMN checkInTime TEXT DEFAULT '14:00'`,
      "properties.checkInTime",
    ],
    [
      `ALTER TABLE properties ADD COLUMN checkOutTime TEXT DEFAULT '12:00'`,
      "properties.checkOutTime",
    ],
    [
      `ALTER TABLE financial_transactions ADD COLUMN propertyId TEXT`,
      "financial_transactions.propertyId",
    ],
    // Comissão do colaborador (01/12/2026). O "db push" do entrypoint não
    // roda quando a plataforma substitui o start command do container, e aí
    // toda consulta que seleciona estas colunas falha — foi o que esvaziou a
    // tela de Usuários logo depois do deploy.
    [
      `ALTER TABLE users ADD COLUMN commissionRate REAL NOT NULL DEFAULT 0`,
      "users.commissionRate",
    ],
    [
      `ALTER TABLE reservations ADD COLUMN collaboratorId TEXT`,
      "reservations.collaboratorId",
    ],
    [
      `ALTER TABLE reservations ADD COLUMN collaboratorRate REAL NOT NULL DEFAULT 0`,
      "reservations.collaboratorRate",
    ],
    [
      `ALTER TABLE reservations ADD COLUMN collaboratorCommission REAL NOT NULL DEFAULT 0`,
      "reservations.collaboratorCommission",
    ],
    [
      `ALTER TABLE financial_transactions ADD COLUMN payeeUserId TEXT`,
      "financial_transactions.payeeUserId",
    ],
    [
      `ALTER TABLE financial_transactions ADD COLUMN receiptUrl TEXT`,
      "financial_transactions.receiptUrl",
    ],
    [
      `ALTER TABLE financial_transactions ADD COLUMN receiptAt DATETIME`,
      "financial_transactions.receiptAt",
    ],
    [
      `ALTER TABLE financial_transactions ADD COLUMN receiptById TEXT`,
      "financial_transactions.receiptById",
    ],
    // Fotos do inventário: existe em produção desde outubro, mas pode faltar
    // num ambiente que nunca rodou o push.
    [
      `ALTER TABLE property_items ADD COLUMN photos TEXT NOT NULL DEFAULT '[]'`,
      "property_items.photos",
    ],
  ];

  for (const [sql, label] of migrations) {
    try {
      await prisma.$executeRawUnsafe(sql);
      console.log(`[migration] ✅ ${label}`);
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("duplicate column") || msg.includes("already exists")) {
        // Column already there — skip silently
      } else {
        console.warn(`[migration] ⚠ ${label}:`, msg);
      }
    }
  }
}

// Fire and forget — runs once on first import
runMigrations()
  // A recuperacao de acesso roda depois das colunas estarem no lugar.
  .then(() => recuperarAdmin(prisma))
  .catch(console.error);

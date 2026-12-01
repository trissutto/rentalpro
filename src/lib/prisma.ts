import { PrismaClient } from "@prisma/client";
import { recuperarAdmin } from "./admin-recovery";
import { applyDbStatements, jaExiste } from "./db-migrations";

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

/**
 * Estrutura do banco no arranque a frio.
 *
 * A lista de instruções mora em `db-migrations.ts`, compartilhada com a rota
 * `/api/migrate`, para as duas não divergirem. Aqui só se aplica e se registra.
 */
async function runMigrations() {
  if (globalForPrisma.migrationDone) return;
  globalForPrisma.migrationDone = true;

  const resultados = await applyDbStatements(
    sql => prisma.$executeRawUnsafe(sql),
    sql => prisma.$queryRawUnsafe(sql),
  );
  for (const { label, status, erro } of resultados) {
    if (status === "aplicado") console.log(`[migration] ✅ ${label}`);
    else if (status === "falhou" && erro && !jaExiste(erro)) console.warn(`[migration] ⚠ ${label}:`, erro);
  }
}

// Fire and forget — runs once on first import
runMigrations()
  // A recuperacao de acesso roda depois das colunas estarem no lugar.
  .then(() => recuperarAdmin(prisma))
  .catch(console.error);

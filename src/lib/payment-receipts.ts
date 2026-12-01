import path from "path";

export function privateReceiptRoot() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl?.startsWith("file:")) throw new Error("Armazenamento privado indisponível.");
  const databaseFile = databaseUrl.slice(5);
  const resolved = path.isAbsolute(databaseFile) ? databaseFile : path.resolve(process.cwd(), "prisma", databaseFile);
  return path.join(path.dirname(resolved), "private-receipts");
}

export function receiptFilePath(code: string, filename: string) {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(code) || !/^parcela-\d+-[a-zA-Z0-9-]+\.(jpg|jpeg|png|webp|pdf|heic|heif)$/.test(filename)) throw new Error("Comprovante inválido.");
  return path.join(privateReceiptRoot(), code.toUpperCase(), filename);
}

export function privateReceiptUrl(code: string, filename: string) {
  receiptFilePath(code, filename);
  return `/api/public/payments/receipt/${encodeURIComponent(code.toUpperCase())}/${encodeURIComponent(filename)}`;
}

/**
 * Comprovantes de lancamentos financeiros (recebimento do hospede a vista e
 * repasse de comissao ao colaborador).
 *
 * Ficam numa raiz separada da dos comprovantes de parcela porque esses sao
 * entregues ao hospede com token de reserva. O comprovante de comissao e
 * informacao interna: a leitura passa por rota autenticada do painel.
 */
export function ledgerReceiptRoot() {
  return path.join(path.dirname(privateReceiptRoot()), "private-ledger-receipts");
}

const LEDGER_FILENAME = /^comprovante-[A-Za-z0-9-]{8,80}\.(jpg|jpeg|png|webp|pdf|heic|heif)$/;

export function ledgerReceiptFilePath(transactionId: string, filename: string) {
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(transactionId) || !LEDGER_FILENAME.test(filename)) throw new Error("Comprovante invalido.");
  return path.join(ledgerReceiptRoot(), transactionId, filename);
}

export function ledgerReceiptUrl(transactionId: string, filename: string) {
  ledgerReceiptFilePath(transactionId, filename);
  return `/api/financial/${encodeURIComponent(transactionId)}/receipt/${encodeURIComponent(filename)}`;
}

export const RECEIPT_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "pdf", "heic", "heif"] as const;
export const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;

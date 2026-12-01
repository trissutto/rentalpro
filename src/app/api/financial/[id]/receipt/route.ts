/**
 * Arquivo do comprovante de um lançamento financeiro.
 *
 * Serve os dois lados do dinheiro: o comprovante do pagamento do hóspede
 * (recebimento) e o comprovante do repasse da comissão ao colaborador.
 *
 * O arquivo nunca vai para a pasta pública de uploads: fica em
 * `private-ledger-receipts/<id do lançamento>/`, ao lado do banco, e só é
 * entregue pela rota autenticada do painel.
 */
import { NextRequest, NextResponse } from "next/server";
import { mkdir, writeFile } from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { AGENT_COMMISSION } from "@/lib/commission";
import { ledgerReceiptFilePath, ledgerReceiptUrl, RECEIPT_EXTENSIONS, RECEIPT_MAX_BYTES } from "@/lib/payment-receipts";

const headers = { "Cache-Control": "private, no-store" };

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  try {
    const transaction = await prisma.financialTransaction.findUnique({
      where: { id: params.id }, select: { id: true, category: true, receiptUrl: true },
    });
    if (!transaction) return NextResponse.json({ error: "Lançamento não encontrado." }, { status: 404, headers });
    // Comissão é dinheiro saindo para a equipe: só administrador anexa ou troca.
    if (transaction.category === AGENT_COMMISSION && user.role !== "ADMIN") {
      return NextResponse.json({ error: "Somente administrador anexa comprovante de comissão." }, { status: 403, headers });
    }
    // Anexar o que falta é trabalho de equipe; substituir evidência já
    // arquivada é decisão de administrador.
    if (transaction.receiptUrl && user.role !== "ADMIN") {
      return NextResponse.json({ error: "Este lançamento já tem comprovante. Peça a um administrador para substituir." }, { status: 409, headers });
    }

    const form = await req.formData();
    const file = form.get("file");
    if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
      return NextResponse.json({ error: "Envie o arquivo do comprovante." }, { status: 400, headers });
    }
    if (file.size <= 0 || file.size > RECEIPT_MAX_BYTES) {
      return NextResponse.json({ error: "O comprovante deve ter até 5 MB." }, { status: 400, headers });
    }
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (!RECEIPT_EXTENSIONS.includes(ext as (typeof RECEIPT_EXTENSIONS)[number])) {
      return NextResponse.json({ error: "Use JPG, PNG, WebP, HEIC ou PDF." }, { status: 400, headers });
    }

    const filename = "comprovante-" + randomUUID() + "." + ext;
    const destination = ledgerReceiptFilePath(transaction.id, filename);
    await mkdir(path.dirname(destination), { recursive: true });
    // `wx` falha se o nome já existir: nunca sobrescreve um comprovante arquivado.
    await writeFile(destination, Buffer.from(await file.arrayBuffer()), { flag: "wx", mode: 0o600 });

    const receiptUrl = ledgerReceiptUrl(transaction.id, filename);
    await prisma.financialTransaction.update({ where: { id: transaction.id }, data: { receiptUrl, receiptAt: new Date(), receiptById: user.id } });
    // Substituição mantém o arquivo anterior em disco de propósito: o histórico
    // do que já foi arquivado não é apagado por uma troca de comprovante.
    return NextResponse.json({ ok: true, receiptUrl, replaced: !!transaction.receiptUrl }, { headers });
  } catch {
    return NextResponse.json({ error: "Não foi possível arquivar o comprovante." }, { status: 503, headers });
  }
}

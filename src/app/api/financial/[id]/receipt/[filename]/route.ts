/**
 * Entrega do comprovante arquivado de um lançamento financeiro.
 *
 * Só serve o arquivo que o próprio lançamento referencia: assim um nome de
 * arquivo adivinhado não lista nem baixa o comprovante de outro pagamento.
 */
import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { ledgerReceiptFilePath } from "@/lib/payment-receipts";
import { AGENT_COMMISSION } from "@/lib/commission";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest, { params }: { params: { id: string; filename: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  try {
    const transaction = await prisma.financialTransaction.findUnique({
      where: { id: params.id }, select: { receiptUrl: true, category: true, payeeUserId: true },
    });
    if (!transaction?.receiptUrl || !transaction.receiptUrl.endsWith("/" + encodeURIComponent(params.filename))) {
      return NextResponse.json({ error: "Comprovante não encontrado." }, { status: 404, headers });
    }
    // Comprovante de repasse de comissão costuma mostrar dados bancários do
    // colaborador. Só o administrador e o próprio beneficiário baixam — e a
    // recusa é 404 para não confirmar que o comprovante existe.
    if (transaction.category === AGENT_COMMISSION && user.role !== "ADMIN" && transaction.payeeUserId !== user.id) {
      return NextResponse.json({ error: "Comprovante não encontrado." }, { status: 404, headers });
    }
    const bytes = await readFile(ledgerReceiptFilePath(params.id, params.filename));
    return new NextResponse(new Uint8Array(bytes), { headers: {
      ...headers,
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="' + params.filename + '"',
      "X-Content-Type-Options": "nosniff",
    } });
  } catch {
    return NextResponse.json({ error: "Comprovante não encontrado." }, { status: 404, headers });
  }
}

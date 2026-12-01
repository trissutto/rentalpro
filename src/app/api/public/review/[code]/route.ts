/**
 * Pesquisa de satisfação do hóspede.
 *
 * A mensagem de check-out já era enviada: é onde a pergunta cabe. O link vai
 * com escopo próprio (`review:write`) e mais nenhum — um link que só pede uma
 * nota não precisa carregar permissão de pagamento nem de check-in.
 *
 * A nota pertence à ESTADIA, não ao hóspede: a mesma pessoa pode adorar uma
 * casa e detestar outra, e a média por hóspede só faz sentido lida assim.
 *
 * Responder duas vezes substitui a resposta anterior. Não se trava: hóspede que
 * clica de novo e quer corrigir a nota não deve bater numa porta fechada.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { authorizeGuestRequest, PRIVATE_GUEST_HEADERS } from "@/lib/guest-access";

const headers = PRIVATE_GUEST_HEADERS;

/**
 * Comentário do hóspede: texto simples, limitado.
 *
 * Tira caracteres de controle (menos a quebra de linha) porque o comentário vai
 * aparecer na tela da equipe e, um dia, num PDF — e porque não há motivo
 * legítimo para um deles estar aí.
 */
function lerComentario(bruto: unknown): string | null {
  if (bruto === undefined || bruto === null || bruto === "") return null;
  if (typeof bruto !== "string") throw new Error("Comentário inválido.");
  const texto = bruto
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "")
    .trim()
    .slice(0, 1500);
  return texto || null;
}

/** Dados que a página mostra antes de perguntar. */
export async function GET(req: NextRequest, { params }: { params: { code: string } }) {
  const denied = await authorizeGuestRequest(req, params.code, "review:write");
  if (denied) return denied;

  const reserva = await prisma.reservation.findUnique({
    where: { code: params.code.toUpperCase() },
    select: {
      code: true, guestName: true, checkIn: true, checkOut: true, status: true,
      reviewRating: true, reviewComment: true, reviewedAt: true,
      property: { select: { name: true, city: true } },
    },
  });
  if (!reserva) return NextResponse.json({ error: "Reserva não encontrada." }, { status: 404, headers });

  return NextResponse.json({
    reserva: {
      code: reserva.code,
      hospede: reserva.guestName,
      imovel: reserva.property.name,
      cidade: reserva.property.city,
      checkIn: reserva.checkIn,
      checkOut: reserva.checkOut,
    },
    resposta: reserva.reviewedAt
      ? { nota: reserva.reviewRating, comentario: reserva.reviewComment, em: reserva.reviewedAt }
      : null,
  }, { headers });
}

export async function POST(req: NextRequest, { params }: { params: { code: string } }) {
  const denied = await authorizeGuestRequest(req, params.code, "review:write");
  if (denied) return denied;

  try {
    const body = await req.json();
    const nota = Number(body.nota);
    if (!Number.isInteger(nota) || nota < 1 || nota > 5) {
      return NextResponse.json({ error: "Dê uma nota de 1 a 5." }, { status: 400, headers });
    }

    // O mesmo saneamento dos outros campos de hóspede: texto simples, limitado.
    const comentario = lerComentario(body.comentario);

    const reserva = await prisma.reservation.findUnique({
      where: { code: params.code.toUpperCase() },
      select: { id: true, status: true, checkIn: true },
    });
    if (!reserva) return NextResponse.json({ error: "Reserva não encontrada." }, { status: 404, headers });
    if (["CANCELLED", "CANCELED"].includes(reserva.status)) {
      return NextResponse.json({ error: "Esta reserva foi cancelada." }, { status: 409, headers });
    }
    // Avaliar antes de a estadia começar não é avaliação de nada.
    if (reserva.checkIn > new Date()) {
      return NextResponse.json({ error: "A pesquisa fica disponível depois da estadia." }, { status: 409, headers });
    }

    await prisma.reservation.update({
      where: { id: reserva.id },
      data: { reviewRating: nota, reviewComment: comentario, reviewedAt: new Date() },
    });

    return NextResponse.json({ ok: true, nota }, { headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    const mensagem = erro instanceof Error ? erro.message : "";
    if (/inválid|limite|caracter/i.test(mensagem)) {
      return NextResponse.json({ error: mensagem }, { status: 400, headers });
    }
    console.error("Erro ao gravar a avaliação:", erro);
    return NextResponse.json({ error: "Não foi possível registrar a avaliação." }, { status: 503, headers });
  }
}

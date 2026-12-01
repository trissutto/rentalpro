/**
 * Mensagem manual para o hóspede, pelo painel.
 *
 * Só existia o envio automático da régua. Para falar fora dela, a equipe usava
 * o celular — e aí a conversa não ficava registrada em lugar nenhum: ninguém
 * depois sabia o que havia sido combinado nem quando.
 *
 * O texto é escrito por quem envia. O modelo "mensagem livre" serve de ponto de
 * partida na tela, mas o que sai é o que a pessoa digitou.
 *
 * Fica registrado na auditoria com o texto enviado: é o ponto todo.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { enviarWhatsApp } from "@/lib/whatsapp";
import { chaveDoHospede } from "@/lib/guests";
import { registrar } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

const LIMITE = 3000;

export async function POST(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const body = await req.json();

    const texto = typeof body.texto === "string" ? body.texto.trim().slice(0, LIMITE) : "";
    if (!texto) return NextResponse.json({ error: "Escreva a mensagem." }, { status: 400, headers });

    // O destino vem de uma reserva ou de uma ficha de hóspede — nunca de um
    // telefone digitado solto. Mandar mensagem para um número avulso pelo
    // sistema é o caminho curto para mandar para a pessoa errada.
    let telefone: string | null = null;
    let quem = "";
    let reservaId: string | null = null;
    let chave: string | null = null;

    if (typeof body.reservaId === "string" && body.reservaId) {
      const reserva = await prisma.reservation.findUnique({
        where: { id: body.reservaId },
        select: { id: true, code: true, guestName: true, guestPhone: true, guestEmail: true },
      });
      if (!reserva) return NextResponse.json({ error: "Reserva não encontrada." }, { status: 404, headers });
      telefone = reserva.guestPhone;
      quem = `${reserva.guestName} (reserva ${reserva.code})`;
      reservaId = reserva.id;
      chave = chaveDoHospede({ nome: reserva.guestName, telefone: reserva.guestPhone, email: reserva.guestEmail }) ?? null;
    } else if (typeof body.chave === "string" && body.chave) {
      chave = body.chave.slice(0, 200);
      const ficha = await prisma.guestProfile.findUnique({ where: { key: chave! } });
      if (ficha?.phone) {
        telefone = ficha.phone;
        quem = ficha.name;
      } else {
        // Sem ficha gravada, o telefone sai da reserva mais recente da pessoa.
        const recentes = await prisma.reservation.findMany({
          select: { guestName: true, guestPhone: true, guestEmail: true },
          orderBy: { checkIn: "desc" },
          take: 3000,
        });
        const achada = recentes.find(reserva =>
          chaveDoHospede({ nome: reserva.guestName, telefone: reserva.guestPhone, email: reserva.guestEmail }) === chave);
        if (!achada) return NextResponse.json({ error: "Hóspede não encontrado." }, { status: 404, headers });
        telefone = achada.guestPhone;
        quem = achada.guestName;
      }
    } else {
      return NextResponse.json({ error: "Informe a reserva ou o hóspede." }, { status: 400, headers });
    }

    if (!telefone) {
      return NextResponse.json({ error: "Este hóspede não tem telefone cadastrado." }, { status: 409, headers });
    }

    const resultado = await enviarWhatsApp(telefone, texto);
    if (!resultado.ok) {
      return NextResponse.json({ error: resultado.erro ?? "Não foi possível enviar a mensagem." }, { status: 502, headers });
    }

    await registrar(prisma, {
      entity: reservaId ? "reservation" : "guest",
      entityId: reservaId ?? chave ?? "desconhecido",
      action: "create",
      field: "mensagem",
      after: texto,
      summary: resultado.simulado
        ? `Mensagem preparada para ${quem} — WhatsApp não configurado, nada foi enviado`
        : `Mensagem enviada por WhatsApp para ${quem}`,
      user,
    });

    // `simulado` vai para a tela: sem credencial nada saiu, e dizer "enviado"
    // nesse caso faria alguém acreditar que avisou o hóspede.
    return NextResponse.json({ ok: true, simulado: resultado.simulado, para: quem }, { headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao enviar mensagem manual:", erro);
    return NextResponse.json({ error: "Não foi possível enviar a mensagem." }, { status: 503, headers });
  }
}

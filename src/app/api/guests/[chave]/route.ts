/**
 * Ficha de um hóspede: restrição e observações.
 *
 * O que se guarda aqui são DECISÕES sobre a pessoa, que valem para todas as
 * reservas dela e não cabem em nenhuma específica. O histórico continua saindo
 * das reservas — esta ficha não é a fonte da verdade sobre quem a pessoa é.
 *
 * Restringir é decisão de administrador: a equipe vê a marca e a respeita, mas
 * não decide quem pode ou não voltar à casa. E tudo fica na auditoria — uma
 * marca dessas, posta ou retirada sem rastro, é o tipo de coisa que vira
 * discussão depois.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { chaveDoHospede, montarFichas, telefoneLegivel, type ReservaDoHospede } from "@/lib/guests";
import { registrar } from "@/lib/audit";

const headers = { "Cache-Control": "private, no-store" };

/** Reservas da pessoa, pela mesma chave que a lista usa. */
async function reservasDaChave(chave: string): Promise<ReservaDoHospede[]> {
  const todas = (await prisma.reservation.findMany({
    select: {
      id: true, code: true, guestName: true, guestEmail: true, guestPhone: true, guestCpf: true,
      checkIn: true, checkOut: true, nights: true, totalAmount: true, status: true, paymentStatus: true,
      reviewRating: true, reviewComment: true,
      property: { select: { id: true, name: true } },
    },
    orderBy: { checkIn: "desc" },
    take: 3000,
  })) as ReservaDoHospede[];

  return todas.filter(reserva =>
    chaveDoHospede({ nome: reserva.guestName, telefone: reserva.guestPhone, email: reserva.guestEmail }) === chave);
}

export async function GET(req: NextRequest, { params }: { params: { chave: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const chave = decodeURIComponent(params.chave).slice(0, 200);
  const perfil = await prisma.guestProfile.findUnique({ where: { key: chave } });
  const reservas = await reservasDaChave(chave);

  if (!reservas.length && !perfil) {
    return NextResponse.json({ error: "Hóspede não encontrado." }, { status: 404, headers });
  }

  const perfis = new Map(perfil ? [[chave, perfil]] : []);
  const [ficha] = montarFichas(reservas, perfis);

  // Ficha sem reserva nenhuma: existe porque alguém marcou a pessoa.
  const resposta = ficha ?? {
    chave, nome: perfil!.name, telefone: perfil!.phone,
    telefoneFormatado: telefoneLegivel(perfil!.phone), email: perfil!.email, documento: perfil!.document,
    restrito: perfil!.restricted, motivoRestricao: perfil!.restrictedReason, observacoes: perfil!.notes,
    estadias: 0, noites: 0, totalGasto: 0, primeira: null, ultima: null,
    cancelamentos: 0, notaMedia: null, imoveis: [], reservas: [],
  };

  const avaliacoes = reservas
    .filter(reserva => reserva.reviewRating)
    .map(reserva => ({
      code: reserva.code, imovel: reserva.property.name, nota: reserva.reviewRating!,
      comentario: reserva.reviewComment ?? null, checkOut: reserva.checkOut,
    }));

  return NextResponse.json({ hospede: resposta, avaliacoes }, { headers });
}

export async function PATCH(req: NextRequest, { params }: { params: { chave: string } }) {
  const user = await getAuthUser(req);
  if (!user || user.role !== "ADMIN") {
    return NextResponse.json({ error: "Somente administrador marca ou libera um hóspede." }, { status: 403, headers });
  }

  try {
    const chave = decodeURIComponent(params.chave).slice(0, 200);
    if (!chave) return NextResponse.json({ error: "Hóspede inválido." }, { status: 400, headers });
    const body = await req.json();

    const reservas = await reservasDaChave(chave);
    const anterior = await prisma.guestProfile.findUnique({ where: { key: chave } });
    const recente = reservas[0];
    if (!recente && !anterior) {
      return NextResponse.json({ error: "Hóspede não encontrado." }, { status: 404, headers });
    }

    const dados: Record<string, unknown> = {};

    if (body.restrito !== undefined) {
      if (typeof body.restrito !== "boolean") {
        return NextResponse.json({ error: "Informe se o hóspede fica restrito." }, { status: 400, headers });
      }
      dados.restricted = body.restrito;
      if (body.restrito) {
        const motivo = typeof body.motivo === "string" ? body.motivo.trim().slice(0, 500) : "";
        // Restrição sem motivo não serve a ninguém: quem for atender depois
        // precisa saber o que aconteceu para decidir o que fazer.
        if (!motivo) return NextResponse.json({ error: "Diga o motivo da restrição." }, { status: 400, headers });
        dados.restrictedReason = motivo;
      } else {
        dados.restrictedReason = null;
      }
    }

    if (body.observacoes !== undefined) {
      dados.notes = typeof body.observacoes === "string" && body.observacoes.trim()
        ? body.observacoes.trim().slice(0, 2000)
        : null;
    }

    if (!Object.keys(dados).length) {
      return NextResponse.json({ error: "Nada para atualizar." }, { status: 400, headers });
    }

    const nome = anterior?.name ?? recente?.guestName ?? "Hóspede";
    const ficha = await prisma.guestProfile.upsert({
      where: { key: chave },
      create: {
        key: chave,
        name: nome,
        phone: recente?.guestPhone ?? anterior?.phone ?? null,
        email: recente?.guestEmail ?? anterior?.email ?? null,
        document: recente?.guestCpf ?? anterior?.document ?? null,
        restricted: false,
        ...dados,
      },
      update: {
        // O nome e o contato acompanham a reserva mais recente.
        ...(recente ? { name: recente.guestName, phone: recente.guestPhone, email: recente.guestEmail } : {}),
        ...dados,
      },
    });

    if (dados.restricted !== undefined && (anterior?.restricted ?? false) !== dados.restricted) {
      await registrar(prisma, {
        entity: "guest",
        entityId: chave,
        action: "update",
        field: "restricted",
        before: anterior?.restricted ?? false,
        after: dados.restricted,
        summary: dados.restricted
          ? `Hóspede ${nome} marcado como restrito: ${dados.restrictedReason}`
          : `Restrição retirada de ${nome}`,
        user,
      });
    }
    if (dados.notes !== undefined && (anterior?.notes ?? null) !== dados.notes) {
      await registrar(prisma, {
        entity: "guest",
        entityId: chave,
        action: "update",
        field: "notes",
        before: anterior?.notes ?? null,
        after: dados.notes,
        summary: `Observações sobre ${nome} ${dados.notes ? "atualizadas" : "apagadas"}`,
        user,
      });
    }

    return NextResponse.json({
      hospede: {
        chave,
        nome: ficha.name,
        restrito: ficha.restricted,
        motivoRestricao: ficha.restrictedReason,
        observacoes: ficha.notes,
      },
    }, { headers });
  } catch (erro) {
    if (erro instanceof SyntaxError) return NextResponse.json({ error: "JSON inválido" }, { status: 400, headers });
    console.error("Erro ao atualizar a ficha do hóspede:", erro);
    return NextResponse.json({ error: "Não foi possível atualizar a ficha." }, { status: 503, headers });
  }
}

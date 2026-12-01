/**
 * Hóspedes: lista, busca, histórico e quem pode voltar.
 *
 * Os dados ficavam guardados em cada reserva e no check-in online, e não havia
 * tela para procurar uma pessoa. O histórico sai das reservas agrupadas pelo
 * telefone; a ficha guardada tem só as decisões sobre a pessoa.
 *
 * Operação interna: proprietário não lista hóspedes de ninguém.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { candidatosAVoltar, montarFichas, perfisPorChave, chaveDoHospede, type ReservaDoHospede } from "@/lib/guests";
import { operatingToday } from "@/lib/installments";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(req: NextRequest) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  const query = new URL(req.url).searchParams;
  const termo = (query.get("q") ?? "").trim().slice(0, 80);
  const so = query.get("so"); // "restritos" | "recorrentes" | "voltar"
  const janelaDias = Math.min(365, Math.max(7, Math.floor(Number(query.get("janela")) || 90)));

  const reservas = (await prisma.reservation.findMany({
    where: termo
      ? {
          OR: [
            { guestName: { contains: termo } },
            { guestEmail: { contains: termo } },
            { guestPhone: { contains: termo } },
            { guestCpf: { contains: termo } },
            { code: { contains: termo } },
          ],
        }
      : {},
    select: {
      id: true, code: true, guestName: true, guestEmail: true, guestPhone: true, guestCpf: true,
      checkIn: true, checkOut: true, nights: true, totalAmount: true, status: true, paymentStatus: true,
      reviewRating: true, reviewComment: true,
      property: { select: { id: true, name: true } },
    },
    orderBy: { checkIn: "desc" },
    take: 3000,
  })) as ReservaDoHospede[];

  const chaves = reservas
    .map(reserva => chaveDoHospede({ nome: reserva.guestName, telefone: reserva.guestPhone, email: reserva.guestEmail }))
    .filter((chave): chave is string => !!chave);

  let fichas = montarFichas(reservas, await perfisPorChave(prisma, chaves));

  // Restrito que não apareceu na busca ainda precisa aparecer na aba de
  // restritos: a ficha existe mesmo sem reserva recente.
  const hoje = operatingToday();
  const voltar = candidatosAVoltar(fichas, { hoje, janelaDias });

  if (so === "restritos") fichas = fichas.filter(ficha => ficha.restrito);
  if (so === "recorrentes") fichas = fichas.filter(ficha => ficha.estadias > 1);
  if (so === "voltar") {
    const chavesVoltar = new Set(voltar.map(candidato => candidato.chave));
    fichas = fichas.filter(ficha => chavesVoltar.has(ficha.chave));
  }

  return NextResponse.json({
    hospedes: fichas.slice(0, 400),
    total: fichas.length,
    voltar,
    hoje,
    janelaDias,
    resumo: {
      hospedes: fichas.length,
      recorrentes: fichas.filter(ficha => ficha.estadias > 1).length,
      restritos: fichas.filter(ficha => ficha.restrito).length,
      podemVoltar: voltar.length,
    },
  }, { headers });
}

/**
 * Atualização de uma limpeza.
 *
 * Três coisas mudaram aqui:
 *
 * 1. A rota aceitava qualquer sessão autenticada, proprietário incluído, e
 *    deixava mexer em qualquer limpeza. Agora é operação interna.
 *
 * 2. Concluir a faxina lança o custo no financeiro. A categoria já existia, o
 *    lançamento era manual e costumava ficar para trás — o resultado do mês
 *    saía melhor do que foi porque a despesa nunca entrou.
 *
 * 3. Fotos do antes e conferência item a item passam por aqui.
 */
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { registrar } from "@/lib/audit";
import { CLEANING_COST, lancamentoDaLimpeza } from "@/lib/cleaning-cost";

const headers = { "Cache-Control": "private, no-store" };

const STATUS = ["PENDING", "IN_PROGRESS", "DONE", "LATE"];

/** Conferência: [{ item, ok, at }]. O texto do item vem do modelo do imóvel. */
function lerChecklist(bruto: unknown): string | null {
  if (bruto === undefined) return null;
  if (!Array.isArray(bruto)) throw new Error("A conferência deve ser uma lista.");
  if (bruto.length > 80) throw new Error("A conferência não pode passar de 80 itens.");
  const limpa = bruto.map(linha => {
    const item = String((linha as Record<string, unknown>)?.item ?? "").trim().slice(0, 160);
    if (!item) throw new Error("Item da conferência sem descrição.");
    const ok = (linha as Record<string, unknown>)?.ok === true;
    return { item, ok, at: ok ? new Date().toISOString() : null };
  });
  return JSON.stringify(limpa);
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) {
    return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });
  }

  try {
    const body = await req.json();
    const { status, cleanerId, notes, checklist } = body;

    /*
     * Foto NAO entra por aqui, de proposito.
     *
     * Eu havia aceitado `photos`/`photosBefore` neste PATCH, e isso abria duas
     * portas: gravar uma URL qualquer (que a tela depois carrega num <img>) e
     * APAGAR foto mandando uma lista menor, sem passar pelo registro de
     * auditoria que a rota de exclusao escreve. Apagar prova sem rastro e
     * exatamente o que nao pode acontecer.
     *
     * Toda alteracao de foto passa por /api/cleanings/[id]/photos, que gera a
     * URL no servidor e registra a exclusao.
     */
    if (body.photos !== undefined || body.photosBefore !== undefined) {
      return NextResponse.json({
        error: "As fotos da faxina sao enviadas e removidas pela porta de fotos, nao por aqui.",
      }, { status: 400, headers });
    }

    const atual = await prisma.cleaning.findUnique({
      where: { id: params.id },
      include: { property: { select: { id: true, name: true, cleaningCost: true } } },
    });
    if (!atual) return NextResponse.json({ error: "Limpeza não encontrada" }, { status: 404, headers });

    const updateData: Record<string, unknown> = {};

    if (status !== undefined) {
      if (!STATUS.includes(status)) return NextResponse.json({ error: "Situação inválida" }, { status: 400, headers });
      updateData.status = status;
      if (status === "IN_PROGRESS" && !atual.startedAt) updateData.startedAt = new Date();
      if (status === "DONE") updateData.completedAt = new Date();
      // Voltar atrás limpa a conclusão: senão a faxina fica "reaberta" com data
      // de término, e o relatório conta como concluída.
      if (status !== "DONE" && atual.completedAt) updateData.completedAt = null;
    }

    if (cleanerId !== undefined) {
      // O id pode vir da tabela de usuários (prefixo "user_"): nesse caso
      // acha ou cria o perfil de diarista correspondente.
      let resolvedCleanerId = cleanerId;
      if (typeof cleanerId === "string" && cleanerId.startsWith("user_")) {
        const userId = cleanerId.replace("user_", "");
        const existing = await prisma.cleaner.findFirst({ where: { userId } });
        if (existing) {
          resolvedCleanerId = existing.id;
        } else {
          const userRecord = await prisma.user.findUnique({
            where: { id: userId },
            select: { name: true, phone: true, specialty: true },
          });
          if (userRecord) {
            const newCleaner = await prisma.cleaner.create({
              data: { userId, name: userRecord.name, phone: userRecord.phone ?? "", region: userRecord.specialty ?? "Equipe" },
            });
            resolvedCleanerId = newCleaner.id;
          }
        }
      }
      updateData.cleanerId = resolvedCleanerId;
    }

    if (notes !== undefined) updateData.notes = typeof notes === "string" ? notes.slice(0, 2000) : null;
    if (checklist !== undefined) {
      const lida = lerChecklist(checklist);
      if (lida !== null) updateData.checklist = lida;
    }

    const cleaning = await prisma.$transaction(async tx => {
      const atualizada = await tx.cleaning.update({
        where: { id: params.id },
        data: updateData,
        include: {
          property: { select: { id: true, name: true, cleaningCost: true } },
          cleaner: { select: { id: true, name: true, phone: true } },
        },
      });

      // O custo entra quando a faxina é concluída e sai se ela for reaberta,
      // desde que ninguém tenha pago ainda.
      if (status !== undefined && status !== atual.status) {
        await lancamentoDaLimpeza(tx, atualizada, user);
      }

      return atualizada;
    });

    if (status !== undefined && status !== atual.status) {
      await registrar(prisma, {
        entity: "cleaning",
        entityId: cleaning.id,
        action: "update",
        field: "status",
        before: atual.status,
        after: status,
        summary: `Limpeza de ${cleaning.property.name}: ${atual.status} → ${status}`,
        user,
      });
    }

    return NextResponse.json({ cleaning, categoriaCusto: CLEANING_COST }, { headers });
  } catch (error) {
    const mensagem = error instanceof Error ? error.message : "";
    if (/conferência|lista|foto/i.test(mensagem)) {
      return NextResponse.json({ error: mensagem }, { status: 400, headers });
    }
    console.error("Erro ao atualizar limpeza:", error);
    return NextResponse.json({ error: "Erro ao atualizar limpeza" }, { status: 500, headers });
  }
}

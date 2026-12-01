/**
 * Fotos da faxina: antes e depois.
 *
 * Já existiam fotos nos itens de inventário, mas o fluxo da limpeza não tinha
 * nenhuma — e é justamente nele que a foto resolve discussão: "a casa estava
 * assim quando cheguei" e "entreguei limpa" não se provam de outro jeito.
 *
 * Reaproveita o caminho das fotos de inventário (mesma conversão para WebP,
 * mesmo limite, mesma pasta privada servida por `/api/files`). O que muda é o
 * destino: `photosBefore` ou `photos`, que é o depois.
 */
import { NextRequest, NextResponse } from "next/server";
import { mkdir, writeFile, unlink } from "fs/promises";
import path from "path";
import { randomBytes } from "crypto";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { gerarFotoInventario } from "@/lib/image";
import { lerFotos, MAX_BYTES_ENTRADA, MAX_FOTOS_POR_ITEM } from "@/lib/inventory-photos";
import { registrar } from "@/lib/audit";

export const maxDuration = 60;

const headers = { "Cache-Control": "private, no-store" };

/** Limite estourado dentro da transação, onde a conferência é confiável. */
class LimiteDeFotos extends Error {}

/** `antes` é o estado em que a casa foi encontrada; `depois`, como foi entregue. */
type Momento = "antes" | "depois";

const campoDoMomento = (momento: Momento) => (momento === "antes" ? "photosBefore" : "photos");

function lerMomento(valor: string | null): Momento | null {
  return valor === "antes" || valor === "depois" ? valor : null;
}

function pastaDaFaxina(cleaningId: string) {
  return path.join(process.cwd(), "prisma", "uploads", "limpezas", cleaningId);
}

async function autorizar(req: NextRequest) {
  const user = await getAuthUser(req);
  // Operação interna: o proprietário não documenta a faxina da casa dele.
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return null;
  return user;
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await autorizar(req);
  if (!user) return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  const momento = lerMomento(new URL(req.url).searchParams.get("momento"));
  if (!momento) return NextResponse.json({ error: "Informe o momento: antes ou depois." }, { status: 400, headers });

  const atual = await prisma.cleaning.findUnique({
    where: { id: params.id },
    select: { id: true, photos: true, photosBefore: true, property: { select: { name: true } } },
  });
  if (!atual) return NextResponse.json({ error: "Limpeza não encontrada" }, { status: 404, headers });

  const existentes = lerFotos(momento === "antes" ? atual.photosBefore : atual.photos);
  if (existentes.length >= MAX_FOTOS_POR_ITEM) {
    return NextResponse.json({ error: `Limite de ${MAX_FOTOS_POR_ITEM} fotos no ${momento}.` }, { status: 400, headers });
  }

  let file: File | null = null;
  try {
    const form = await req.formData();
    const campo = form.get("file");
    file = campo && typeof campo !== "string" ? campo : null;
  } catch {
    return NextResponse.json({ error: "Envio inválido" }, { status: 400, headers });
  }
  if (!file || !file.size) return NextResponse.json({ error: "Foto obrigatória" }, { status: 400, headers });
  if (file.size > MAX_BYTES_ENTRADA) return NextResponse.json({ error: "Foto muito grande" }, { status: 413, headers });
  if (file.type && !file.type.startsWith("image/")) {
    return NextResponse.json({ error: "Envie uma imagem" }, { status: 400, headers });
  }

  let foto: Buffer, miniatura: Buffer;
  try {
    ({ foto, miniatura } = await gerarFotoInventario(Buffer.from(await file.arrayBuffer())));
  } catch (erro) {
    console.error("[limpeza] imagem ilegível:", erro);
    return NextResponse.json({ error: "Não foi possível ler a imagem" }, { status: 400, headers });
  }

  const pasta = pastaDaFaxina(params.id);
  const nome = `${momento}-${Date.now()}-${randomBytes(6).toString("hex")}`;
  await mkdir(pasta, { recursive: true });
  await writeFile(path.join(pasta, `${nome}.webp`), foto);
  await writeFile(path.join(pasta, `${nome}-thumb.webp`), miniatura);

  // Porta autenticada, nao a publica de /api/files: foto de faxina mostra o
  // interior da casa logo depois da estadia de alguem.
  const base = `/api/cleanings/${params.id}/photos`;
  const nova = { url: `${base}/${nome}.webp`, thumb: `${base}/${nome}-thumb.webp`, at: new Date().toISOString() };

  /*
   * Relê na hora de gravar, por dois motivos:
   *
   * · duas fotos enviadas juntas não podem apagar uma à outra;
   * · o LIMITE tem de ser conferido no mesmo valor em que se escreve. A
   *   checagem lá em cima serve para recusar cedo e não processar a imagem em
   *   vão, mas dois envios ao mesmo tempo passariam os dois por ela.
   */
  let cleaning;
  try {
    cleaning = await prisma.$transaction(async tx => {
      const linha = await tx.cleaning.findUniqueOrThrow({
        where: { id: params.id },
        select: { photos: true, photosBefore: true },
      });
      const anteriores = lerFotos(momento === "antes" ? linha.photosBefore : linha.photos);
      if (anteriores.length >= MAX_FOTOS_POR_ITEM) throw new LimiteDeFotos();
      return tx.cleaning.update({
        where: { id: params.id },
        data: { [campoDoMomento(momento)]: JSON.stringify([...anteriores, nova]) },
        include: {
          property: { select: { id: true, name: true } },
          cleaner: { select: { id: true, name: true } },
        },
      });
    });
  } catch (erro) {
    // O arquivo já está em disco; sem apagar aqui ele viraria lixo órfão —
    // referenciado por nada e servido por ninguém, mas ocupando o volume.
    for (const caminho of [nova.url, nova.thumb]) {
      await unlink(path.join(pasta, path.basename(caminho))).catch(() => {});
    }
    if (erro instanceof LimiteDeFotos) {
      return NextResponse.json({ error: `Limite de ${MAX_FOTOS_POR_ITEM} fotos no ${momento}.` }, { status: 400, headers });
    }
    console.error("[limpeza] não foi possível guardar a foto:", erro);
    return NextResponse.json({ error: "Não foi possível guardar a foto." }, { status: 503, headers });
  }

  return NextResponse.json({ cleaning, photo: nova, momento }, { status: 201, headers });
}


export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const user = await autorizar(req);
  if (!user) return NextResponse.json({ error: "Sem permissão" }, { status: 403, headers });

  let url: unknown;
  let momentoBruto: unknown;
  try {
    ({ url, momento: momentoBruto } = await req.json());
  } catch {
    return NextResponse.json({ error: "Envio inválido" }, { status: 400, headers });
  }
  const momento = lerMomento(typeof momentoBruto === "string" ? momentoBruto : null);
  if (!momento) return NextResponse.json({ error: "Informe o momento: antes ou depois." }, { status: 400, headers });

  const resultado = await prisma.$transaction(async tx => {
    const atual = await tx.cleaning.findUnique({
      where: { id: params.id },
      select: { photos: true, photosBefore: true, property: { select: { name: true } } },
    });
    if (!atual) return { erro: "Limpeza não encontrada" } as const;
    const fotos = lerFotos(momento === "antes" ? atual.photosBefore : atual.photos);
    const alvo = fotos.find(foto => foto.url === url);
    if (!alvo) return { erro: "Foto não encontrada" } as const;
    const cleaning = await tx.cleaning.update({
      where: { id: params.id },
      data: { [campoDoMomento(momento)]: JSON.stringify(fotos.filter(foto => foto !== alvo)) },
      include: {
        property: { select: { id: true, name: true } },
        cleaner: { select: { id: true, name: true } },
      },
    });
    return { cleaning, alvo, imovel: atual.property.name };
  });
  if ("erro" in resultado) return NextResponse.json({ error: resultado.erro }, { status: 404, headers });

  // Apagar prova é o que mais merece rastro.
  await registrar(prisma, {
    entity: "cleaning",
    entityId: params.id,
    action: "delete",
    field: `foto ${momento}`,
    before: resultado.alvo.url,
    summary: `Foto do ${momento} removida da limpeza de ${resultado.imovel}`,
    user,
  });

  // O banco já não aponta para os arquivos; se apagar falhar, sobra só lixo.
  const pasta = pastaDaFaxina(params.id);
  for (const caminho of [resultado.alvo.url, resultado.alvo.thumb]) {
    await unlink(path.join(pasta, path.basename(caminho))).catch(() => {});
  }

  return NextResponse.json({ cleaning: resultado.cleaning }, { headers });
}

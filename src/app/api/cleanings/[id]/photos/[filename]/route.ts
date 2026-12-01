/**
 * Serve uma foto de faxina.
 *
 * Por que não usa `/api/files`, que já serve as fotos de inventário: aquela
 * rota é pública DE PROPÓSITO — é por ela que a galeria do site mostra as fotos
 * dos imóveis. Foto de faxina é outra coisa: mostra o interior da casa logo
 * depois de alguém ter ficado nela, às vezes com pertences à vista. Um link
 * desses, vazado uma vez, fica aberto para sempre.
 *
 * O desenho é o mesmo do comprovante financeiro: a rota serve apenas o arquivo
 * que o registro referencia, e quem não pode ver recebe 404 — não 403. Um 403
 * confirmaria que o arquivo existe.
 */
import { NextRequest, NextResponse } from "next/server";
import { readFile } from "fs/promises";
import path from "path";
import { prisma } from "@/lib/prisma";
import { getAuthUser } from "@/lib/auth";
import { lerFotos } from "@/lib/inventory-photos";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

const naoEncontrado = () => new NextResponse(null, { status: 404, headers });

export async function GET(req: NextRequest, { params }: { params: { id: string; filename: string } }) {
  const user = await getAuthUser(req);
  if (!user || !["ADMIN", "TEAM"].includes(user.role)) return naoEncontrado();

  const nome = params.filename;
  // O nome vem da URL já decodificado, então %2f também cai aqui.
  if (!nome || nome.includes("/") || nome.includes("\\") || nome.includes("..") || !nome.endsWith(".webp")) {
    return naoEncontrado();
  }

  const limpeza = await prisma.cleaning.findUnique({
    where: { id: params.id },
    select: { photos: true, photosBefore: true },
  });
  if (!limpeza) return naoEncontrado();

  // Só o arquivo que a limpeza referencia. Sem isto, saber o id de uma faxina
  // daria acesso a qualquer .webp na pasta dela.
  const referenciadas = [...lerFotos(limpeza.photosBefore), ...lerFotos(limpeza.photos)]
    .flatMap(foto => [foto.url, foto.thumb])
    .map(url => path.basename(url));
  if (!referenciadas.includes(nome)) return naoEncontrado();

  const base = path.join(process.cwd(), "prisma", "uploads", "limpezas", params.id);
  const arquivo = path.join(base, nome);
  // Cinto e suspensório: o caminho final continua dentro da pasta da faxina.
  if (arquivo !== base && !arquivo.startsWith(base + path.sep)) return naoEncontrado();

  try {
    const conteudo = await readFile(arquivo);
    return new NextResponse(new Uint8Array(conteudo), {
      headers: { ...headers, "Content-Type": "image/webp" },
    });
  } catch {
    return naoEncontrado();
  }
}

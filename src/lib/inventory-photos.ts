/**
 * Fotos tiradas de cada item do inventário (geladeira, TV, jogo de pratos)
 * para conferir o estado entre uma hospedagem e outra.
 *
 * Este arquivo roda no navegador e no servidor — nada de sharp ou fs aqui.
 * A conversão da imagem fica em lib/image.ts (gerarFotoInventario).
 */
export const MAX_FOTOS_POR_ITEM = 12;
export const MAX_BYTES_ENTRADA = 15 * 1024 * 1024;

export interface FotoInventario {
  url: string;
  thumb: string;
  at: string;
}

/**
 * Lê a lista de fotos sem derrubar a tela se vier algo inesperado.
 *
 * Aceita as duas formas que aparecem na prática: o campo JSON como está no
 * banco e a lista já pronta, que é o que uma tela manda no corpo do pedido.
 * Antes só aceitava string, e um array chegava como lista vazia — a foto era
 * engolida em silêncio, sem erro nenhum.
 */
export function lerFotos(raw: unknown): FotoInventario[] {
  if (Array.isArray(raw)) return filtrarFotos(raw);
  if (typeof raw !== "string" || !raw) return [];
  try {
    const lista = JSON.parse(raw);
    if (!Array.isArray(lista)) return [];
    return filtrarFotos(lista);
  } catch {
    return [];
  }
}

function filtrarFotos(lista: unknown[]): FotoInventario[] {
  return lista.filter((candidato): candidato is FotoInventario => {
    const foto = candidato as Partial<FotoInventario> | null;
    return !!foto
      && typeof foto.url === "string"
      && typeof foto.thumb === "string"
      && typeof foto.at === "string";
  });
}

/**
 * Backup do banco, feito pelo servidor.
 *
 * Todo o sistema — reservas, hóspedes, financeiro, auditoria — vive num único
 * arquivo SQLite dentro do volume. O backup dependia de uma tarefa agendada no
 * computador do usuário: com ele desligado, não existia cópia daquele dia, e
 * ninguém era avisado.
 *
 * Duas decisões que valem explicação:
 *
 * 1. A cópia é feita com `VACUUM INTO`, não com uma cópia de arquivo. Copiar o
 *    arquivo de um banco em uso pode capturar uma escrita no meio e produzir
 *    uma cópia sutilmente corrompida — pior que não ter backup, porque dá
 *    confiança. `VACUUM INTO` produz um snapshot consistente e já compactado.
 *
 * 2. A cópia local protege contra engano (apagar, sobrescrever, migração
 *    errada), mas NÃO contra perda do volume: ela mora no mesmo volume. É por
 *    isso que a rotina externa continua existindo e baixando o arquivo para
 *    fora — as duas coisas resolvem problemas diferentes, e o log diz isso.
 */
import { mkdir, readdir, stat, unlink } from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";

export const CHAVE_ULTIMO_BACKUP = "backup_ultimo";
export const CHAVE_ULTIMA_FALHA = "backup_ultima_falha";

/** Quantas cópias locais manter. */
export const MANTER = 7;

/** Depois de quantas horas sem backup o sistema reclama. */
export const HORAS_PARA_RECLAMAR = 36;

export interface ResultadoBackup {
  ok: boolean;
  arquivo?: string;
  bytes?: number;
  apagados?: string[];
  erro?: string;
  /** Quanto tempo passou desde o backup anterior, em horas. */
  desdeOUltimo?: number | null;
}

/** Caminho do arquivo SQLite, a partir da DATABASE_URL. */
export function caminhoDoBanco(databaseUrl = process.env.DATABASE_URL ?? "file:./dev.db"): string {
  const semPrefixo = databaseUrl.replace(/^file:/, "");
  return path.isAbsolute(semPrefixo)
    ? semPrefixo
    : path.join(process.cwd(), "prisma", semPrefixo.replace(/^\.\//, ""));
}

export function pastaDeBackups(): string {
  return path.join(path.dirname(caminhoDoBanco()), "backups");
}

/** Nome com data e hora: duas cópias no mesmo dia não se sobrescrevem. */
export function nomeDoBackup(agora = new Date()): string {
  const iso = agora.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `rentalpro-${iso}.db`;
}

const ehBackup = (nome: string) => /^rentalpro-.+\.db$/.test(nome);

/**
 * Faz a cópia e apaga as mais antigas além do limite.
 *
 * Nunca lança: uma falha de backup não pode derrubar o processo que a chamou.
 * O erro volta no resultado, e quem chamou decide o que fazer com ele — que
 * neste sistema é registrar um aviso, porque falha silenciosa de backup é
 * exatamente o que se descobre no dia em que o backup faz falta.
 */
export async function fazerBackup(
  tx: Prisma.TransactionClient,
  agora = new Date(),
): Promise<ResultadoBackup> {
  const destino = pastaDeBackups();
  const nome = nomeDoBackup(agora);
  const caminho = path.join(destino, nome);

  let desdeOUltimo: number | null = null;
  try {
    const anterior = await tx.setting.findUnique({ where: { key: CHAVE_ULTIMO_BACKUP } });
    if (anterior?.value) {
      const quando = Date.parse(JSON.parse(anterior.value).em ?? "");
      if (Number.isFinite(quando)) desdeOUltimo = Math.round((agora.getTime() - quando) / 3_600_000);
    }
  } catch {
    // Sem histórico legível: segue e grava o de agora.
  }

  try {
    await mkdir(destino, { recursive: true });

    // VACUUM INTO: snapshot consistente de um banco em uso. O caminho é gerado
    // aqui, nunca vem de pedido — mas escapa-se a aspa de qualquer forma,
    // porque é uma string indo para dentro de SQL.
    await tx.$executeRawUnsafe(`VACUUM INTO '${caminho.replace(/'/g, "''")}'`);

    const info = await stat(caminho);
    if (!info.size) throw new Error("A cópia saiu vazia.");

    // Retenção: mantém as mais recentes e apaga o resto.
    const apagados: string[] = [];
    const arquivos = (await readdir(destino)).filter(ehBackup).sort().reverse();
    for (const antigo of arquivos.slice(MANTER)) {
      await unlink(path.join(destino, antigo)).catch(() => {});
      apagados.push(antigo);
    }

    const registro = JSON.stringify({ em: agora.toISOString(), arquivo: nome, bytes: info.size });
    await tx.setting.upsert({
      where: { key: CHAVE_ULTIMO_BACKUP },
      create: { key: CHAVE_ULTIMO_BACKUP, value: registro },
      update: { value: registro },
    });
    // Sucesso limpa a falha anterior: senão o aviso fica para sempre.
    await tx.setting.deleteMany({ where: { key: CHAVE_ULTIMA_FALHA } });

    return { ok: true, arquivo: nome, bytes: info.size, apagados, desdeOUltimo };
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    const registro = JSON.stringify({ em: agora.toISOString(), erro: mensagem.slice(0, 500) });
    await tx.setting.upsert({
      where: { key: CHAVE_ULTIMA_FALHA },
      create: { key: CHAVE_ULTIMA_FALHA, value: registro },
      update: { value: registro },
    }).catch(() => {});
    return { ok: false, erro: mensagem, desdeOUltimo };
  }
}

export interface EstadoBackup {
  ultimo: { em: string; arquivo: string; bytes: number } | null;
  ultimaFalha: { em: string; erro: string } | null;
  horasSemBackup: number | null;
  atrasado: boolean;
  copiasLocais: number;
}

/**
 * Como está o backup, para a tela e para o aviso.
 *
 * "Atrasado" é mais importante que "falhou": uma rotina que simplesmente
 * parou de rodar não gera erro nenhum, e era exatamente esse o caso — a tarefa
 * no computador do usuário não rodava com a máquina desligada e nada reclamava.
 */
export async function estadoDoBackup(
  tx: Prisma.TransactionClient,
  agora = new Date(),
): Promise<EstadoBackup> {
  const ler = async (chave: string) => {
    const linha = await tx.setting.findUnique({ where: { key: chave } });
    if (!linha?.value) return null;
    try {
      return JSON.parse(linha.value);
    } catch {
      return null;
    }
  };

  const ultimo = await ler(CHAVE_ULTIMO_BACKUP);
  const ultimaFalha = await ler(CHAVE_ULTIMA_FALHA);

  const quando = ultimo?.em ? Date.parse(ultimo.em) : NaN;
  const horasSemBackup = Number.isFinite(quando)
    ? Math.round((agora.getTime() - quando) / 3_600_000)
    : null;

  let copiasLocais = 0;
  try {
    copiasLocais = (await readdir(pastaDeBackups())).filter(ehBackup).length;
  } catch {
    copiasLocais = 0;
  }

  return {
    ultimo: ultimo ?? null,
    ultimaFalha: ultimaFalha ?? null,
    horasSemBackup,
    // Nunca ter rodado também é atraso: é o estado em que o sistema nasceu.
    atrasado: horasSemBackup === null || horasSemBackup >= HORAS_PARA_RECLAMAR,
    copiasLocais,
  };
}

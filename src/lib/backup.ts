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
 *    errada), mas NÃO contra perda do volume: ela mora no mesmo volume. Cópia
 *    para fora é outro problema e se resolve por fora — snapshot do volume na
 *    Railway ou download pelo painel. Este arquivo não faz isso e não finge
 *    fazer: dizer que o backup é externo quando ele é local é pior do que não
 *    ter backup, porque dá confiança.
 */
import { mkdir, readdir, stat, unlink } from "fs/promises";
import path from "path";
import type { Prisma } from "@prisma/client";
import { registrar } from "./audit";

export const CHAVE_ULTIMO_BACKUP = "backup_ultimo";
export const CHAVE_ULTIMA_FALHA = "backup_ultima_falha";
export const CHAVE_TRAVA = "backup_em_andamento";
export const CHAVE_ULTIMA_TENTATIVA = "backup_ultima_tentativa";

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

/** Uma linha de auditoria que diz o que a cópia produziu, não só que rodou. */
export function resumoDoBackup(resultado: ResultadoBackup): string {
  return `Backup gerado: ${resultado.arquivo} (${Math.round((resultado.bytes ?? 0) / 1024)} KB)`
    + (resultado.apagados?.length ? `, ${resultado.apagados.length} cópia(s) antiga(s) removida(s)` : "");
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

/**
 * Depois de quantas horas sem cópia o próprio sistema faz uma.
 *
 * 20 e não 24 de propósito: quem abre o sistema todo dia abre mais ou menos no
 * mesmo horário, e com 24 o backup atrasaria alguns minutos por dia até pular
 * um dia inteiro.
 */
export const HORAS_PARA_AUTOMATICO = 20;

/** Trava considerada abandonada: processo que morreu no meio da cópia. */
const MINUTOS_DE_TRAVA = 15;

/**
 * Intervalo mínimo entre TENTATIVAS, deu certo ou não.
 *
 * A janela de 20 horas conta do último SUCESSO. Com o disco cheio não há
 * sucesso nenhum, então ela nunca fecha e cada visita ao painel tentaria uma
 * cópia nova — num banco grande, um VACUUM por pedido. Contar a tentativa
 * resolve isso: na falha o sistema espera uma hora antes de tentar de novo,
 * que é curto para não custar o backup do dia por um erro passageiro e longo
 * o bastante para não virar laço.
 */
const MINUTOS_PARA_RETENTAR = 60;

/** Uma cópia por processo de cada vez, sem esperar o pedido que a disparou. */
let emAndamento: Promise<ResultadoBackup | null> | null = null;

/**
 * Backup automático, disparado pelo uso do sistema.
 *
 * A rotina de backup precisava de um agendador: tarefa no computador do
 * usuário (que fica desligado) ou agendador externo (que ninguém confere). O
 * sistema é usado todo dia por quem administra as reservas, então o próprio
 * uso serve de relógio: a primeira visita do dia faz a cópia.
 *
 * Isso NÃO substitui um agendador em todos os casos: numa semana sem ninguém
 * abrindo o sistema, não há cópia nova — e é por isso que o aviso de backup
 * atrasado continua existindo. O que isso resolve é o caso comum, que era o
 * que estava descoberto.
 *
 * Nunca lança e nunca deve ser aguardado por um pedido de tela: a cópia leva
 * alguns segundos e a tela não tem nada a ver com isso.
 */
export async function backupAutomatico(
  tx: Prisma.TransactionClient,
  agora = new Date(),
): Promise<ResultadoBackup | null> {
  if (emAndamento) return emAndamento;

  emAndamento = (async () => {
    try {
      // Tentativa antes de sucesso, de propósito: é a tentativa que custa
      // disco e tempo, e é só ela que não depende de a cópia ter dado certo.
      const marcarTentativa = async () => {
        const marca = JSON.stringify({ em: agora.toISOString() });
        await tx.setting.upsert({
          where: { key: CHAVE_ULTIMA_TENTATIVA },
          create: { key: CHAVE_ULTIMA_TENTATIVA, value: marca },
          update: { value: marca },
        });
      };

      const tentativa = await tx.setting.findUnique({ where: { key: CHAVE_ULTIMA_TENTATIVA } });
      if (tentativa?.value) {
        let quando = NaN;
        try {
          quando = Date.parse(JSON.parse(tentativa.value).em ?? "");
        } catch {
          quando = NaN;
        }
        if (!Number.isFinite(quando)) {
          // Marca ilegível: conta como tentativa de agora (não dá para saber
          // quando foi a última), mas é REESCRITA aqui — senão ficaria
          // ilegível para sempre e a cópia nunca mais aconteceria.
          await marcarTentativa();
          return null;
        }
        // Marca no futuro não pode travar a cópia sem fim: só pode vir do
        // relógio do servidor andar para trás, e esperar por ele é esperar
        // sem fim. Por isso a distância, não a diferença com sinal.
        if (Math.abs(agora.getTime() - quando) < MINUTOS_PARA_RETENTAR * 60_000) return null;
      }

      const estado = await estadoDoBackup(tx, agora);
      if (estado.horasSemBackup !== null && estado.horasSemBackup < HORAS_PARA_AUTOMATICO) return null;

      // Trava no banco: duas instâncias não fazem VACUUM no mesmo arquivo.
      // `create` falha na chave única se alguém já pegou a trava — é o que
      // torna a reivindicação atômica, em vez de ler-e-depois-escrever.
      const limite = new Date(agora.getTime() - MINUTOS_DE_TRAVA * 60_000);
      try {
        await tx.setting.create({
          data: { key: CHAVE_TRAVA, value: JSON.stringify({ em: agora.toISOString() }) },
        });
      } catch {
        const trava = await tx.setting.findUnique({ where: { key: CHAVE_TRAVA } });
        let desde = NaN;
        try {
          desde = Date.parse(JSON.parse(trava?.value ?? "{}").em ?? "");
        } catch {
          desde = NaN;
        }
        // Trava fresca: outra instância está copiando agora. Sai sem fazer
        // nada, que é o certo — não é erro, é outro já ter feito.
        if (Number.isFinite(desde) && desde > limite.getTime()) return null;
        // Trava velha demais para ser verdade: assume que o processo morreu.
        await tx.setting.update({
          where: { key: CHAVE_TRAVA },
          data: { value: JSON.stringify({ em: agora.toISOString() }) },
        });
      }

      try {
        await marcarTentativa();
        const resultado = await fazerBackup(tx, agora);
        // Toda cópia aparece na auditoria, venha da rotina ou do uso: um
        // backup que ninguém vê acontecer não serve de prova de nada.
        if (resultado.ok) {
          await registrar(tx, {
            entity: "settings",
            entityId: "backup",
            action: "create",
            field: "backup",
            after: resultado.arquivo ?? null,
            summary: resumoDoBackup(resultado) + " (automático, disparado pelo uso)",
            user: null,
          });
        }
        return resultado;
      } finally {
        await tx.setting.deleteMany({ where: { key: CHAVE_TRAVA } }).catch(() => {});
      }
    } catch (erro) {
      // Backup é o único lugar do sistema onde falhar calado seria aceitável
      // em teoria — e é exatamente por isso que aqui não é: fica no log do
      // servidor, e o estado "atrasado" aparece na tela de qualquer forma.
      console.error("[backup automatico] falhou:", erro);
      return null;
    } finally {
      emAndamento = null;
    }
  })();

  return emAndamento;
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

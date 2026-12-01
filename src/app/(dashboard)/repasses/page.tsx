"use client";

/**
 * Repasses: o que a casa deve ao proprietário e à diarista.
 *
 * Antes era um lançamento por vez na tela de Financeiro, o que fazia o acerto
 * virar uma sessão de cliques. Aqui se escolhe o beneficiário, marca o que vai
 * no acerto e paga de uma vez, anexando um comprovante para o lote.
 *
 * "Liberado" e "aguardando o hóspede" aparecem separados de propósito: pagar o
 * proprietário com dinheiro que ainda não entrou é decisão, não descuido, e
 * precisa de autorização explícita.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle, CheckCircle2, Download, HandCoins, Home, Loader2,
  Paperclip, Search, Sparkles, X, Zap,
} from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest, useAuthStore } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDate } from "@/lib/utils";

type Tipo = "proprietario" | "diarista";

interface Linha {
  transactionId: string;
  tipo: Tipo;
  beneficiarioId: string | null;
  beneficiario: string;
  imovelId: string | null;
  imovel: string;
  reservaId: string | null;
  code: string | null;
  hospede: string | null;
  descricao: string;
  valor: number;
  vencimento: string | null;
  pago: boolean;
  pagoEm: string | null;
  comprovante: string | null;
  liberado: boolean;
  pendencia: string | null;
}

interface Grupo {
  beneficiarioId: string | null;
  beneficiario: string;
  tipo: Tipo;
  emAberto: number;
  liberado: number;
  pago: number;
  quantidade: number;
  semComprovante: number;
}

interface Resumo {
  emAberto: number;
  liberado: number;
  aguardandoHospede: number;
  pago: number;
  semComprovante: number;
}

const METODOS = ["PIX", "Transferência", "Dinheiro", "Depósito", "Outro"];

export default function RepassesPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === "ADMIN";

  const [tipo, setTipo] = useState<Tipo>("proprietario");
  const [situacao, setSituacao] = useState("aberto");
  const [beneficiario, setBeneficiario] = useState("");
  const [busca, setBusca] = useState("");
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [grupos, setGrupos] = useState<Grupo[]>([]);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [marcadas, setMarcadas] = useState<string[]>([]);
  const [pagarAberto, setPagarAberto] = useState(false);
  const [ocupado, setOcupado] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const params = new URLSearchParams({ tipo });
      if (situacao) params.set("situacao", situacao);
      if (beneficiario) params.set("beneficiario", beneficiario);
      const res = await apiRequest(`/api/repasses?${params}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setLinhas(dados.linhas ?? []);
      setGrupos(dados.grupos ?? []);
      setResumo(dados.resumo ?? null);
      setMarcadas([]);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar repasses");
    } finally {
      setCarregando(false);
    }
  }, [tipo, situacao, beneficiario]);

  useEffect(() => { carregar(); }, [carregar]);

  const visiveis = useMemo(() => {
    const termo = busca.trim().toLowerCase();
    if (!termo) return linhas;
    return linhas.filter(linha =>
      [linha.beneficiario, linha.imovel, linha.code, linha.hospede, linha.descricao]
        .some(campo => campo?.toLowerCase().includes(termo)));
  }, [linhas, busca]);

  const selecionadas = useMemo(
    () => linhas.filter(linha => marcadas.includes(linha.transactionId) && !linha.pago),
    [linhas, marcadas]);
  const totalSelecionado = selecionadas.reduce((soma, linha) => soma + linha.valor, 0);
  const adiantadas = selecionadas.filter(linha => !linha.liberado);

  async function anexar(linha: Linha, arquivo: File | undefined) {
    if (!arquivo) return;
    setOcupado(true);
    try {
      const form = new FormData();
      form.append("file", arquivo);
      const token = typeof window === "undefined" ? null : localStorage.getItem("token");
      const res = await fetch(`/api/financial/${linha.transactionId}/receipt`, {
        method: "POST", body: form, cache: "no-store",
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      const dados = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(dados.error ?? "Falha ao arquivar o comprovante");
      toast.success("Comprovante arquivado");
      await carregar();
    } catch (erro) {
      toast.error(erro instanceof Error ? erro.message : "Erro ao arquivar");
    } finally {
      setOcupado(false);
    }
  }

  return (
    <div className="max-w-5xl mx-auto pb-16">
      <div className="flex items-start justify-between gap-3 mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Repasses</h1>
          <p className="text-sm text-slate-400">
            {isAdmin ? "Acerto com proprietários e diaristas, em lote e com comprovante." : "O que a casa deve."}
          </p>
        </div>
        {user?.role !== "OWNER" && (
          <Link href="/extrato" className="text-xs font-semibold text-brand-600 hover:underline whitespace-nowrap pt-2">
            Extrato do proprietário →
          </Link>
        )}
      </div>

      {resumo && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
          <Ficha rotulo="Liberado para pagar" valor={resumo.liberado} cor="text-emerald-600" dica="hóspede já quitou" />
          <Ficha rotulo="Aguardando o hóspede" valor={resumo.aguardandoHospede} cor="text-amber-600" dica="pagar aqui é adiantamento" />
          <Ficha rotulo="Em aberto (total)" valor={resumo.emAberto} cor="text-slate-700" dica="liberado + aguardando" />
          <Ficha rotulo="Já pago" valor={resumo.pago} cor="text-slate-500"
            dica={resumo.semComprovante ? `${resumo.semComprovante} sem comprovante` : "com comprovante"} />
        </div>
      )}

      {/* Filtros */}
      <div className="card mb-4 space-y-3">
        {user?.role !== "OWNER" && (
          <div className="flex gap-2">
            <Aba ativa={tipo === "proprietario"} onClick={() => { setTipo("proprietario"); setBeneficiario(""); }} icone={Home} rotulo="Proprietários" />
            <Aba ativa={tipo === "diarista"} onClick={() => { setTipo("diarista"); setBeneficiario(""); }} icone={Sparkles} rotulo="Diaristas" />
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={busca} onChange={e => setBusca(e.target.value)}
              placeholder="Beneficiário, imóvel, código ou hóspede"
              className="input-base pl-9 py-2 text-sm w-full" />
          </div>
          <select value={situacao} onChange={e => setSituacao(e.target.value)} className="input-base py-2 text-sm w-auto">
            <option value="aberto">Em aberto</option>
            <option value="pago">Já pagos</option>
            <option value="">Todos</option>
          </select>
          {grupos.length > 1 && (
            <select value={beneficiario} onChange={e => setBeneficiario(e.target.value)} className="input-base py-2 text-sm w-auto">
              <option value="">Todos os beneficiários</option>
              {grupos.map(grupo => (
                <option key={grupo.beneficiarioId ?? "sem"} value={grupo.beneficiarioId ?? ""}>
                  {grupo.beneficiario} — {formatCurrency(grupo.emAberto)}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Fechamento por beneficiário */}
      {!beneficiario && grupos.length > 0 && situacao !== "pago" && (
        <div className="card mb-4">
          <p className="text-xs font-semibold text-slate-400 uppercase mb-2">Acerto por beneficiário</p>
          <div className="divide-y divide-slate-100">
            {grupos.map(grupo => (
              <button
                key={grupo.beneficiarioId ?? "sem"}
                onClick={() => setBeneficiario(grupo.beneficiarioId ?? "")}
                className="w-full py-2 flex items-center justify-between gap-3 text-left hover:bg-slate-50 rounded-lg px-1"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-slate-800 truncate">{grupo.beneficiario}</span>
                  <span className="block text-[11px] text-slate-400">{grupo.quantidade} lançamento(s)</span>
                </span>
                <span className="text-right flex-shrink-0">
                  <span className="block text-sm font-bold text-emerald-600">{formatCurrency(grupo.liberado)}</span>
                  {grupo.emAberto > grupo.liberado && (
                    <span className="block text-[11px] text-amber-600">
                      +{formatCurrency(grupo.emAberto - grupo.liberado)} aguardando
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Ação em lote */}
      {isAdmin && selecionadas.length > 0 && (
        <div className="card mb-4 border-blue-200 bg-blue-50/60">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm font-semibold text-slate-800">
              {selecionadas.length} lançamento(s) · {formatCurrency(totalSelecionado)}
            </p>
            <button onClick={() => setPagarAberto(true)} disabled={ocupado} className="btn-primary py-2 px-4 text-sm disabled:opacity-60">
              {adiantadas.length > 0 ? <Zap size={14} /> : <HandCoins size={14} />}
              Pagar {adiantadas.length > 0 && `(${adiantadas.length} adiantado${adiantadas.length > 1 ? "s" : ""})`}
            </button>
            <button onClick={() => setMarcadas([])} className="text-xs font-medium text-slate-500 hover:underline">
              Limpar seleção
            </button>
          </div>
        </div>
      )}

      {/* Lista */}
      {carregando ? (
        <div className="space-y-2">{[...Array(4)].map((_, i) => <div key={i} className="skeleton h-20 rounded-2xl" />)}</div>
      ) : visiveis.length === 0 ? (
        <div className="card text-center py-10 text-sm text-slate-400">
          {situacao === "aberto" ? "Nada em aberto por aqui." : "Nenhum lançamento nesse filtro."}
        </div>
      ) : (
        <div className="space-y-2">
          {visiveis.map((linha, indice) => (
            <motion.div
              key={linha.transactionId}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: Math.min(indice, 8) * 0.03 }}
              className={cn("card flex items-start gap-3", linha.pago && "bg-slate-50/60")}
            >
              {isAdmin && !linha.pago && (
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4 accent-blue-600"
                  checked={marcadas.includes(linha.transactionId)}
                  onChange={e => setMarcadas(antes => e.target.checked
                    ? [...antes, linha.transactionId]
                    : antes.filter(id => id !== linha.transactionId))}
                />
              )}
              <div className="flex-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900">{linha.beneficiario}</span>
                  <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold",
                    linha.pago ? "bg-slate-200 text-slate-600"
                      : linha.liberado ? "bg-emerald-100 text-emerald-700"
                      : "bg-amber-100 text-amber-700")}>
                    {linha.pago ? "Pago" : linha.liberado ? "Liberado" : "Aguardando o hóspede"}
                  </span>
                  {linha.tipo === "diarista" && <Sparkles size={12} className="text-cyan-500" />}
                </div>
                <p className="text-xs text-slate-500 mt-0.5 truncate">{linha.descricao}</p>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-400">
                  <span>{linha.imovel}</span>
                  {linha.reservaId && (
                    <Link href={`/reservations/${linha.reservaId}`} className="text-blue-600 hover:underline">
                      {linha.code} {linha.hospede && `· ${linha.hospede}`}
                    </Link>
                  )}
                  {linha.vencimento && <span>vence {formatDate(linha.vencimento)}</span>}
                  {linha.pagoEm && <span className="text-emerald-700">pago em {formatDate(linha.pagoEm)}</span>}
                  {linha.comprovante ? (
                    <a href={linha.comprovante} className="text-blue-600 hover:underline inline-flex items-center gap-1">
                      <Download size={11} /> Comprovante
                    </a>
                  ) : linha.pago && isAdmin ? (
                    <label className="text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer">
                      <Paperclip size={11} /> Anexar comprovante
                      <input type="file" className="hidden" accept=".jpg,.jpeg,.png,.webp,.pdf,.heic,.heif"
                        onChange={e => anexar(linha, e.target.files?.[0])} />
                    </label>
                  ) : null}
                </div>
                {linha.pendencia && !linha.pago && (
                  <p className="mt-1 text-[11px] text-amber-700 inline-flex items-center gap-1">
                    <AlertTriangle size={11} /> {linha.pendencia}
                  </p>
                )}
              </div>
              <p className="font-bold text-slate-800 whitespace-nowrap">{formatCurrency(linha.valor)}</p>
            </motion.div>
          ))}
        </div>
      )}

      {pagarAberto && (
        <ModalPagamento
          linhas={selecionadas}
          adiantadas={adiantadas}
          total={totalSelecionado}
          onFechar={() => setPagarAberto(false)}
          onFeito={async () => { setPagarAberto(false); await carregar(); }}
        />
      )}
    </div>
  );
}

function Ficha({ rotulo, valor, cor, dica }: { rotulo: string; valor: number; cor: string; dica: string }) {
  return (
    <div className="rounded-2xl bg-white border border-slate-100 px-3 py-2.5">
      <p className="text-[10px] uppercase tracking-wide text-slate-400">{rotulo}</p>
      <p className={cn("font-bold text-base", cor)}>{formatCurrency(valor)}</p>
      <p className="text-[10px] text-slate-400">{dica}</p>
    </div>
  );
}

function Aba({ ativa, onClick, icone: Icone, rotulo }: {
  ativa: boolean; onClick: () => void; icone: React.ElementType; rotulo: string;
}) {
  return (
    <button onClick={onClick}
      className={cn("flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition",
        ativa ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
      <Icone size={13} /> {rotulo}
    </button>
  );
}

function ModalPagamento({ linhas, adiantadas, total, onFechar, onFeito }: {
  linhas: Linha[]; adiantadas: Linha[]; total: number; onFechar: () => void; onFeito: () => Promise<void>;
}) {
  const [metodo, setMetodo] = useState(METODOS[0]);
  const [observacao, setObservacao] = useState("");
  const [data, setData] = useState(new Date().toISOString().slice(0, 10));
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [ciente, setCiente] = useState(false);

  const temAdiantamento = adiantadas.length > 0;
  const bloqueado = salvando || (temAdiantamento && !ciente);
  const nomes = [...new Set(linhas.map(linha => linha.beneficiario))].join(", ");

  async function enviar() {
    setSalvando(true);
    try {
      const res = await apiRequest("/api/repasses", {
        method: "POST",
        body: JSON.stringify({
          transactionIds: linhas.map(linha => linha.transactionId),
          method: metodo,
          notes: observacao || undefined,
          paidAt: new Date(data + "T12:00:00").toISOString(),
          ...(temAdiantamento ? { liberarSemRecebimento: true } : {}),
        }),
      });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);

      if (arquivo) {
        const token = typeof window === "undefined" ? null : localStorage.getItem("token");
        const falhas: string[] = [];
        for (const pago of dados.pagos as { transactionId: string; beneficiario: string }[]) {
          const form = new FormData();
          form.append("file", arquivo);
          const envio = await fetch(`/api/financial/${pago.transactionId}/receipt`, {
            method: "POST", body: form, cache: "no-store",
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          });
          if (!envio.ok) falhas.push(pago.beneficiario);
        }
        if (falhas.length) toast.error(`Pagamento registrado, mas o comprovante falhou em: ${[...new Set(falhas)].join(", ")}`);
      }

      toast.success(`Repasse registrado: ${formatCurrency(dados.total)}`);
      await onFeito();
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao registrar o pagamento");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onFechar}>
      <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} onClick={e => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl p-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Registrar repasse</h2>
            <p className="text-xs text-slate-500 mt-0.5">{linhas.length} lançamento(s) · {nomes}</p>
          </div>
          <button onClick={onFechar} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
        </div>

        <div className="rounded-xl bg-emerald-50 px-3 py-2 mb-4">
          <p className="text-[11px] uppercase tracking-wide text-emerald-700">Total a pagar</p>
          <p className="text-xl font-bold text-emerald-700">{formatCurrency(total)}</p>
        </div>

        {temAdiantamento && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 mb-4">
            <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
              <Zap size={13} /> {adiantadas.length} repasse(s) com o hóspede em aberto
            </p>
            <p className="text-[11px] text-amber-700 mt-1">
              Este dinheiro ainda não entrou. O lançamento vai ficar marcado como adiantamento, com o seu nome.
            </p>
            <label className="mt-2 flex items-start gap-2 text-[11px] text-amber-900 cursor-pointer">
              <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 accent-amber-600"
                checked={ciente} onChange={e => setCiente(e.target.checked)} />
              <span>Autorizo pagar antes do recebimento.</span>
            </label>
          </div>
        )}

        <div className="space-y-3">
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Forma</span>
            <select value={metodo} onChange={e => setMetodo(e.target.value)} className="input-base mt-1 py-2 text-sm">
              {METODOS.map(opcao => <option key={opcao} value={opcao}>{opcao}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Data do pagamento</span>
            <input type="date" value={data} max={new Date().toISOString().slice(0, 10)}
              onChange={e => setData(e.target.value)} className="input-base mt-1 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Observação (opcional)</span>
            <input value={observacao} onChange={e => setObservacao(e.target.value)} maxLength={500}
              placeholder="Ex.: acerto de novembro" className="input-base mt-1 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Comprovante (opcional)</span>
            <input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.heic,.heif"
              onChange={e => setArquivo(e.target.files?.[0] ?? null)}
              className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium" />
            <span className="text-[11px] text-slate-400">
              O mesmo arquivo é anexado a todos os lançamentos do lote. Guardado em pasta privada do servidor.
            </span>
          </label>
        </div>

        <div className="mt-5 flex gap-2">
          <button onClick={onFechar} className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-slate-100 text-slate-600">Cancelar</button>
          <button onClick={enviar} disabled={bloqueado} className="btn-primary flex-1 py-2.5 text-sm disabled:opacity-60">
            {salvando ? <Loader2 size={15} className="animate-spin" /> : temAdiantamento ? <Zap size={15} /> : <CheckCircle2 size={15} />}
            {temAdiantamento ? "Confirmar e adiantar" : "Confirmar pagamento"}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

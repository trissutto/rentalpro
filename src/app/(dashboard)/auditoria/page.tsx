"use client";

/**
 * Log de auditoria.
 *
 * Nenhuma alteração de preço, data, situação ou perfil de acesso ficava
 * registrada. Em divergência com hóspede ou proprietário não havia a que
 * recorrer, e uma troca de perfil de acesso — a que derrubou o acesso do
 * administrador em 01/12/2026 — não deixava rastro nenhum.
 *
 * A tela é de leitura e só isso: não há como editar nem apagar um registro
 * daqui, nem por administrador. Trilha que se apaga não é trilha.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ArrowRight, History, Loader2, Search, User } from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest } from "@/hooks/useAuth";
import { cn, formatDateTime } from "@/lib/utils";

interface Registro {
  id: string;
  entity: string;
  entityId: string;
  action: string;
  field: string | null;
  before: string | null;
  after: string | null;
  summary: string;
  userId: string | null;
  userName: string;
  createdAt: string;
}

interface Autor { id: string; nome: string; alteracoes: number }

const ACAO: Record<string, { rotulo: string; cor: string }> = {
  create: { rotulo: "criou", cor: "bg-emerald-100 text-emerald-700" },
  update: { rotulo: "alterou", cor: "bg-blue-100 text-blue-700" },
  delete: { rotulo: "removeu", cor: "bg-rose-100 text-rose-700" },
};

/** Para onde o registro aponta, quando dá para abrir. */
function destino(registro: Registro): string | null {
  if (registro.entity === "reservation") return `/reservations/${registro.entityId}`;
  if (registro.entity === "property") return `/properties`;
  if (registro.entity === "user") return `/users`;
  return null;
}

export default function AuditoriaPage() {
  const [registros, setRegistros] = useState<Registro[]>([]);
  const [autores, setAutores] = useState<Autor[]>([]);
  const [rotulos, setRotulos] = useState<Record<string, string>>({});
  const [carregando, setCarregando] = useState(true);
  const [buscandoMais, setBuscandoMais] = useState(false);
  const [proximo, setProximo] = useState<string | null>(null);

  const [entidade, setEntidade] = useState("");
  const [autor, setAutor] = useState("");
  const [busca, setBusca] = useState("");
  const [buscaAplicada, setBuscaAplicada] = useState("");
  const [de, setDe] = useState("");
  const [ate, setAte] = useState("");

  // A busca espera a digitação parar: o log é a maior tabela do sistema.
  useEffect(() => {
    const timer = setTimeout(() => setBuscaAplicada(busca.trim()), 400);
    return () => clearTimeout(timer);
  }, [busca]);

  const parametros = useCallback((cursor?: string) => {
    const params = new URLSearchParams({ limit: "60" });
    if (entidade) params.set("entity", entidade);
    if (autor) params.set("autor", autor);
    if (buscaAplicada) params.set("q", buscaAplicada);
    if (de) params.set("de", de);
    if (ate) params.set("ate", ate);
    if (cursor) params.set("cursor", cursor);
    return params.toString();
  }, [entidade, autor, buscaAplicada, de, ate]);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest(`/api/audit?${parametros()}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setRegistros(dados.registros ?? []);
      setAutores(dados.autores ?? []);
      setRotulos(dados.rotulos ?? {});
      setProximo(dados.proximo ?? null);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar a auditoria");
    } finally {
      setCarregando(false);
    }
  }, [parametros]);

  useEffect(() => { carregar(); }, [carregar]);

  async function verMais() {
    if (!proximo) return;
    setBuscandoMais(true);
    try {
      const res = await apiRequest(`/api/audit?${parametros(proximo)}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setRegistros(antes => [...antes, ...(dados.registros ?? [])]);
      setProximo(dados.proximo ?? null);
    } catch {
      toast.error("Não foi possível carregar mais");
    } finally {
      setBuscandoMais(false);
    }
  }

  const limpar = () => { setEntidade(""); setAutor(""); setBusca(""); setDe(""); setAte(""); };
  const temFiltro = !!(entidade || autor || busca || de || ate);

  return (
    <div className="max-w-4xl mx-auto pb-16">
      <div className="mb-5 pt-1">
        <h1 className="text-2xl font-bold text-slate-900">Auditoria</h1>
        <p className="text-sm text-slate-400">
          Toda alteração de reserva, imóvel, lançamento e perfil de acesso, com o antes, o depois e o autor.
        </p>
      </div>

      <div className="card mb-4 space-y-3">
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={busca} onChange={e => setBusca(e.target.value)}
              placeholder="O que mudou, quem mudou, código do registro"
              className="input-base pl-9 py-2 text-sm w-full" />
          </div>
          <select value={entidade} onChange={e => setEntidade(e.target.value)} className="input-base py-2 text-sm w-auto">
            <option value="">Tudo</option>
            {Object.entries(rotulos).map(([chave, nome]) => (
              <option key={chave} value={chave}>{nome}</option>
            ))}
          </select>
          {autores.length > 0 && (
            <select value={autor} onChange={e => setAutor(e.target.value)} className="input-base py-2 text-sm w-auto">
              <option value="">Qualquer autor</option>
              {autores.map(pessoa => (
                <option key={pessoa.id} value={pessoa.id}>{pessoa.nome} ({pessoa.alteracoes})</option>
              ))}
            </select>
          )}
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label>
            <span className="text-[11px] font-medium text-slate-500">De</span>
            <input type="date" value={de} onChange={e => setDe(e.target.value)} className="input-base mt-0.5 py-1.5 text-sm" />
          </label>
          <label>
            <span className="text-[11px] font-medium text-slate-500">Até</span>
            <input type="date" value={ate} onChange={e => setAte(e.target.value)} className="input-base mt-0.5 py-1.5 text-sm" />
          </label>
          {temFiltro && (
            <button onClick={limpar} className="py-1.5 px-3 rounded-xl text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200">
              Limpar filtros
            </button>
          )}
        </div>
      </div>

      {carregando ? (
        <div className="space-y-2">{[...Array(6)].map((_, i) => <div key={i} className="skeleton h-16 rounded-2xl" />)}</div>
      ) : registros.length === 0 ? (
        <div className="card text-center py-12">
          <History size={36} className="mx-auto text-slate-200 mb-3" />
          <p className="text-slate-400 font-medium">
            {temFiltro ? "Nada nesse filtro." : "Nenhuma alteração registrada ainda."}
          </p>
          {!temFiltro && (
            <p className="text-xs text-slate-400 mt-1">
              O registro começa a partir de agora: alterações feitas antes desta tela existir não ficaram guardadas.
            </p>
          )}
        </div>
      ) : (
        <>
          <div className="space-y-2">
            {registros.map((registro, i) => {
              const acao = ACAO[registro.action] ?? { rotulo: registro.action, cor: "bg-slate-100 text-slate-600" };
              const link = destino(registro);
              return (
                <motion.div key={registro.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(i, 10) * 0.02 }} className="card">
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", acao.cor)}>
                      {rotulos[registro.entity] ?? registro.entity} · {acao.rotulo}
                    </span>
                    <span className="text-[11px] text-slate-400 inline-flex items-center gap-1">
                      <User size={10} /> {registro.userName}
                    </span>
                    <span className="text-[11px] text-slate-400">{formatDateTime(registro.createdAt)}</span>
                    {link && (
                      <Link href={link} className="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-0.5 ml-auto">
                        abrir <ArrowRight size={10} />
                      </Link>
                    )}
                  </div>
                  <p className="text-sm text-slate-800">{registro.summary}</p>
                  {(registro.before !== null || registro.after !== null) && registro.field && (
                    <p className="mt-1 text-[11px] text-slate-400 font-mono break-all">
                      {registro.field}: {registro.before ?? "—"} → {registro.after ?? "—"}
                    </p>
                  )}
                </motion.div>
              );
            })}
          </div>

          {proximo && (
            <button onClick={verMais} disabled={buscandoMais}
              className="mt-4 w-full py-2.5 rounded-xl text-sm font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 disabled:opacity-60 inline-flex items-center justify-center gap-2">
              {buscandoMais && <Loader2 size={14} className="animate-spin" />}
              Carregar mais
            </button>
          )}
        </>
      )}
    </div>
  );
}

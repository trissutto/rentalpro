"use client";

/**
 * Despesas recorrentes.
 *
 * Condomínio, luz e internet eram digitados todo mês, um por um, para cada
 * imóvel — e o que se digita todo mês acaba esquecido num mês. Despesa
 * esquecida faz o resultado sair melhor do que foi, que é o pior tipo de erro
 * de relatório: ninguém procura o que parece bom.
 *
 * O lançamento é idempotente: o botão pode ser apertado duas vezes sem lançar
 * a conta de luz em dobro. É isso que permite disparar à mão depois de uma
 * falha da rotina.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { CalendarClock, Check, Loader2, Plus, Repeat, Trash2, X } from "lucide-react";
import toast from "react-hot-toast";
import { apiRequest } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDay } from "@/lib/utils";

interface Recorrente {
  id: string;
  descricao: string;
  categoria: string;
  valor: number | string;
  dia: number | string;
  propertyId: string | null;
  ativa: boolean;
}

interface Imovel { id: string; name: string; active: boolean }
interface Categoria { chave: string; rotulo: string }
interface Lancado { id: string; description: string; amount: number; dueDate: string; isPaid: boolean }

export default function RecorrentesPage() {
  const [despesas, setDespesas] = useState<Recorrente[]>([]);
  const [imoveis, setImoveis] = useState<Imovel[]>([]);
  const [categorias, setCategorias] = useState<Categoria[]>([]);
  const [lancados, setLancados] = useState<Lancado[]>([]);
  const [mes, setMes] = useState("");
  const [diaMaximo, setDiaMaximo] = useState(28);
  const [carregando, setCarregando] = useState(true);
  const [salvando, setSalvando] = useState("");
  const [mudou, setMudou] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest("/api/despesas-recorrentes");
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setDespesas(dados.despesas ?? []);
      setImoveis(dados.imoveis ?? []);
      setCategorias(dados.categorias ?? []);
      setLancados(dados.lancadosNoMes ?? []);
      setMes(dados.mes ?? "");
      setDiaMaximo(dados.diaMaximo ?? 28);
      setMudou(false);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar");
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => { carregar(); }, [carregar]);

  function alterar(indice: number, campo: keyof Recorrente, valor: unknown) {
    setDespesas(antes => antes.map((linha, i) => (i === indice ? { ...linha, [campo]: valor } : linha)));
    setMudou(true);
  }

  function acrescentar() {
    setDespesas(antes => [...antes, {
      id: `rec_${Math.random().toString(36).slice(2, 10)}`,
      descricao: "", categoria: categorias[0]?.chave ?? "OTHER", valor: "", dia: 10,
      propertyId: null, ativa: true,
    }]);
    setMudou(true);
  }

  async function salvar() {
    setSalvando("salvar");
    try {
      const res = await apiRequest("/api/despesas-recorrentes", {
        method: "PUT",
        body: JSON.stringify({
          despesas: despesas.map(linha => ({
            ...linha,
            valor: Number(String(linha.valor).replace(",", ".")),
            dia: Number(linha.dia),
          })),
        }),
      });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      toast.success(`${dados.despesas.length} despesa(s) · ${formatCurrency(dados.totalMensal)} por mês.`);
      await carregar();
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Não foi possível salvar");
    } finally {
      setSalvando("");
    }
  }

  async function lancarMes() {
    setSalvando("lancar");
    try {
      const res = await apiRequest("/api/despesas-recorrentes", { method: "POST", body: JSON.stringify({ mes }) });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      if (dados.lancadas.length) {
        toast.success(`${dados.lancadas.length} despesa(s) lançada(s) — ${formatCurrency(dados.total)}.`);
      } else {
        toast(`Nada novo: as ${dados.jaExistiam} despesa(s) do mês já estavam lançadas.`, { icon: "👍" });
      }
      if (dados.puladas?.length) {
        toast.error(dados.puladas.map((p: { descricao: string; motivo: string }) => `${p.descricao}: ${p.motivo}`).join(" · "),
          { duration: 9000 });
      }
      await carregar();
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Não foi possível lançar");
    } finally {
      setSalvando("");
    }
  }

  const total = despesas
    .filter(linha => linha.ativa)
    .reduce((soma, linha) => soma + (Number(String(linha.valor).replace(",", ".")) || 0), 0);

  return (
    <div className="max-w-3xl mx-auto pb-16">
      <div className="mb-5 pt-1">
        <h1 className="text-2xl font-bold text-slate-900">Despesas recorrentes</h1>
        <p className="text-sm text-slate-400">
          Condomínio, luz, internet e seguro, lançados de uma vez por mês.
        </p>
      </div>

      {carregando ? (
        <div className="skeleton h-48 rounded-2xl" />
      ) : (
        <>
          {/* Lançamento do mês */}
          <div className="card mb-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-800 inline-flex items-center gap-1.5">
                  <CalendarClock size={14} /> Mês {mes}
                </p>
                <p className="text-xs text-slate-400">
                  {lancados.length
                    ? `${lancados.length} despesa(s) recorrente(s) já lançada(s) neste mês.`
                    : "Nenhuma despesa recorrente lançada neste mês ainda."}
                </p>
              </div>
              <button onClick={lancarMes} disabled={!!salvando || !despesas.some(l => l.ativa)}
                className="btn-primary py-2 px-4 text-sm disabled:opacity-50">
                {salvando === "lancar" ? <Loader2 size={14} className="animate-spin" /> : <Repeat size={14} />}
                Lançar o mês
              </button>
            </div>
            {lancados.length > 0 && (
              <div className="mt-3 divide-y divide-slate-100">
                {lancados.map(linha => (
                  <p key={linha.id} className="py-1.5 flex items-center gap-2 text-xs">
                    <span className={cn("inline-block h-1.5 w-1.5 rounded-full",
                      linha.isPaid ? "bg-emerald-500" : "bg-amber-400")} />
                    <span className="flex-1 truncate text-slate-700">{linha.description}</span>
                    <span className="text-slate-400">vence {formatDay(linha.dueDate)}</span>
                    <span className="font-semibold text-slate-800">{formatCurrency(linha.amount)}</span>
                  </p>
                ))}
              </div>
            )}
            <p className="mt-2 text-[11px] text-slate-400">
              Pode apertar duas vezes sem medo: o que já está lançado não é lançado de novo.
            </p>
          </div>

          {/* Lista */}
          <div className="card space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold text-slate-400 uppercase">
                O que se repete todo mês
              </p>
              <p className="text-sm font-bold text-slate-800">{formatCurrency(total)}/mês</p>
            </div>

            {despesas.length === 0 ? (
              <p className="py-3 text-sm text-slate-400">Nada cadastrado ainda.</p>
            ) : (
              <div className="space-y-2">
                {despesas.map((linha, indice) => (
                  <motion.div key={linha.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
                    className={cn("rounded-2xl border px-3 py-2.5 space-y-2",
                      linha.ativa ? "border-slate-200" : "border-slate-100 bg-slate-50 opacity-70")}>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        value={linha.descricao}
                        onChange={e => alterar(indice, "descricao", e.target.value)}
                        placeholder="Condomínio da Casa dos Coqueiros"
                        maxLength={200}
                        className="input-base py-1.5 text-sm flex-1 min-w-[180px]"
                      />
                      <button
                        onClick={() => alterar(indice, "ativa", !linha.ativa)}
                        title={linha.ativa ? "Desligar: para de lançar" : "Ligar"}
                        className={cn("rounded-xl px-2.5 py-1.5 text-[11px] font-semibold",
                          linha.ativa ? "bg-emerald-100 text-emerald-700" : "bg-slate-200 text-slate-500")}
                      >
                        {linha.ativa ? "ativa" : "desligada"}
                      </button>
                      <button
                        onClick={() => { setDespesas(antes => antes.filter((_, i) => i !== indice)); setMudou(true); }}
                        title="Remover da lista"
                        className="text-slate-300 hover:text-rose-600"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <select value={linha.categoria} onChange={e => alterar(indice, "categoria", e.target.value)}
                        className="input-base py-1.5 text-xs w-auto">
                        {categorias.map(categoria => (
                          <option key={categoria.chave} value={categoria.chave}>{categoria.rotulo}</option>
                        ))}
                      </select>
                      <select value={linha.propertyId ?? ""} onChange={e => alterar(indice, "propertyId", e.target.value || null)}
                        className="input-base py-1.5 text-xs w-auto max-w-[200px]">
                        <option value="">Sem imóvel (da casa)</option>
                        {imoveis.map(imovel => (
                          <option key={imovel.id} value={imovel.id}>
                            {imovel.name}{imovel.active ? "" : " (arquivado)"}
                          </option>
                        ))}
                      </select>
                      <label className="inline-flex items-center gap-1 text-xs text-slate-500">
                        R$
                        <input type="number" min="0.01" step="0.01" value={linha.valor}
                          onChange={e => alterar(indice, "valor", e.target.value)}
                          placeholder="450.00" className="input-base py-1.5 text-xs w-24" />
                      </label>
                      <label className="inline-flex items-center gap-1 text-xs text-slate-500">
                        dia
                        <input type="number" min={1} max={diaMaximo} value={linha.dia}
                          onChange={e => alterar(indice, "dia", e.target.value)}
                          className="input-base py-1.5 text-xs w-16" />
                      </label>
                    </div>
                  </motion.div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button onClick={acrescentar}
                className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">
                <Plus size={13} /> Acrescentar
              </button>
              {mudou && (
                <>
                  <button onClick={salvar} disabled={!!salvando} className="btn-primary py-2 px-4 text-sm disabled:opacity-50">
                    {salvando === "salvar" ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    Salvar
                  </button>
                  <button onClick={carregar} className="text-xs text-slate-400 hover:text-slate-600 inline-flex items-center gap-1">
                    <X size={12} /> descartar
                  </button>
                </>
              )}
            </div>

            <p className="text-[11px] text-slate-400">
              O dia do vencimento vai até {diaMaximo} por causa de fevereiro: aceitar 31 obrigaria a decidir,
              todo mês, se &quot;dia 31&quot; em fevereiro é o dia 28 ou o dia 1º do mês seguinte — e qualquer
              escolha surpreende alguém.
            </p>
          </div>
        </>
      )}
    </div>
  );
}

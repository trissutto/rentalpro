"use client";

/**
 * Relatórios: ocupação e desempenho por colaborador.
 *
 * A ocupação era calculada e aparecia num gráfico, mas não havia versão para
 * imprimir ou mandar. E a exportação não existia no sistema: contador e
 * proprietário recebiam dado copiado à mão da tela.
 *
 * A ocupação sai em dois números de propósito — crua e sobre o que estava à
 * venda. Um imóvel fechado meio mês tem 50% de ocupação crua e pode ter 100%
 * do que foi oferecido; juntar os dois esconde o que importa.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { Download, FileSpreadsheet, Lock, Printer, TrendingUp, Unlock, Users } from "lucide-react";
import toast from "react-hot-toast";
import { apiRequest, useAuthStore } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDay } from "@/lib/utils";

interface LinhaOcupacao {
  propertyId: string; nome: string; cidade: string; ativo: boolean;
  diasNoPeriodo: number; diasBloqueados: number; diasOferecidos: number; diasOcupados: number;
  taxaCrua: number; taxaOferecida: number; reservas: number;
  receita: number; receitaPorDia: number; diariaMedia: number;
}

interface LinhaColaborador {
  colaboradorId: string; nome: string; locacoes: number; canceladas: number;
  aproveitamento: number; receita: number; ticketMedio: number; noites: number;
  estadiaMedia: number; comissaoPrevista: number; comissaoDevida: number;
  notaMedia: number | null; fatia: number;
}

function mesAtual() {
  const hoje = new Date();
  const primeiro = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth(), 1));
  const ultimo = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() + 1, 0));
  return { de: primeiro.toISOString().slice(0, 10), ate: ultimo.toISOString().slice(0, 10) };
}

const EXPORTAVEIS = [
  { tipo: "reservas", rotulo: "Reservas" },
  { tipo: "financeiro", rotulo: "Financeiro" },
  { tipo: "comissoes", rotulo: "Comissões" },
  { tipo: "repasses", rotulo: "Repasses" },
  { tipo: "hospedes", rotulo: "Hóspedes" },
  { tipo: "limpezas", rotulo: "Limpezas" },
  { tipo: "auditoria", rotulo: "Auditoria", soAdmin: true },
];

export default function RelatoriosPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === "ADMIN";
  const isOwner = user?.role === "OWNER";

  const inicial = mesAtual();
  const [aba, setAba] = useState<"ocupacao" | "colaboradores">("ocupacao");
  const [de, setDe] = useState(inicial.de);
  const [ate, setAte] = useState(inicial.ate);
  const [ocupacao, setOcupacao] = useState<{ linhas: LinhaOcupacao[]; total: LinhaOcupacao | null }>({ linhas: [], total: null });
  const [colaboradores, setColaboradores] = useState<LinhaColaborador[]>([]);
  const [semColaborador, setSemColaborador] = useState<{ quantidade: number; receita: number } | null>(null);
  const [nota, setNota] = useState("");
  const [gerado, setGerado] = useState<{ em: string; por: string } | null>(null);
  const [carregando, setCarregando] = useState(true);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest(`/api/relatorios?tipo=${aba}&de=${de}&ate=${ate}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setGerado({ em: dados.gerado, por: dados.por });
      if (aba === "ocupacao") {
        setOcupacao({ linhas: dados.linhas ?? [], total: dados.total ?? null });
      } else {
        setColaboradores(dados.linhas ?? []);
        setSemColaborador(dados.semColaborador ?? null);
        setNota(dados.nota ?? "");
      }
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar o relatório");
    } finally {
      setCarregando(false);
    }
  }, [aba, de, ate]);

  useEffect(() => { carregar(); }, [carregar]);

  function mudarMes(passos: number) {
    const base = new Date(de + "T12:00:00Z");
    base.setUTCMonth(base.getUTCMonth() + passos);
    const primeiro = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
    const ultimo = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0));
    setDe(primeiro.toISOString().slice(0, 10));
    setAte(ultimo.toISOString().slice(0, 10));
  }

  return (
    <div className="max-w-5xl mx-auto pb-16 print:max-w-none">
      <div className="flex flex-wrap items-start justify-between gap-3 mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Relatórios</h1>
          <p className="text-sm text-slate-400">
            {formatDay(de + "T00:00:00Z")} a {formatDay(ate + "T00:00:00Z")}
          </p>
        </div>
        <button onClick={() => window.print()}
          className="print:hidden inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">
          <Printer size={13} /> Imprimir
        </button>
      </div>

      <div className="card mb-4 space-y-3 print:hidden">
        <div className="flex gap-2">
          <button onClick={() => setAba("ocupacao")}
            className={cn("inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition",
              aba === "ocupacao" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
            <TrendingUp size={13} /> Ocupação
          </button>
          {!isOwner && (
            <button onClick={() => setAba("colaboradores")}
              className={cn("inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition",
                aba === "colaboradores" ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
              <Users size={13} /> Colaboradores
            </button>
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
          <button onClick={() => mudarMes(-1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">← mês</button>
          <button onClick={() => mudarMes(1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">mês →</button>
          <button onClick={() => { const m = mesAtual(); setDe(m.de); setAte(m.ate); }}
            className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white">este mês</button>
        </div>
      </div>

      {/* Exportação */}
      <div className="card mb-4 print:hidden">
        <p className="text-xs font-semibold text-slate-400 uppercase mb-2 inline-flex items-center gap-1.5">
          <FileSpreadsheet size={12} /> Exportar para planilha
        </p>
        <div className="flex flex-wrap gap-1.5">
          {EXPORTAVEIS.filter(item => (!item.soAdmin || isAdmin)
            && !(isOwner && ["comissoes", "hospedes", "limpezas", "auditoria"].includes(item.tipo))).map(item => (
            <a key={item.tipo}
              href={`/api/export?tipo=${item.tipo}&de=${de}&ate=${ate}`}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200">
              <Download size={12} /> {item.rotulo}
            </a>
          ))}
        </div>
        <p className="text-[11px] text-slate-400 mt-2">
          Arquivo CSV, com ponto e vírgula e acento certo — abre no Excel e no Google Sheets sem ajuste.
          O período acima vale para a exportação.
        </p>
      </div>

      {isAdmin && <Fechamento />}

      {carregando ? (
        <div className="skeleton h-48 rounded-2xl" />
      ) : aba === "ocupacao" ? (
        <div className="card">
          <p className="text-xs font-semibold text-slate-400 uppercase mb-2">Ocupação por imóvel</p>
          {ocupacao.linhas.length === 0 ? (
            <p className="py-3 text-sm text-slate-400">Nenhum imóvel no período.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-400">
                    <th className="pb-2 pr-3">Imóvel</th>
                    <th className="pb-2 px-2 text-right">Ocupados</th>
                    <th className="pb-2 px-2 text-right">Oferecidos</th>
                    <th className="pb-2 px-2 text-right">Taxa crua</th>
                    <th className="pb-2 px-2 text-right">Taxa do ofertado</th>
                    <th className="pb-2 px-2 text-right">Reservas</th>
                    <th className="pb-2 px-2 text-right">Diária média</th>
                    <th className="pb-2 pl-2 text-right">Receita</th>
                  </tr>
                </thead>
                <tbody>
                  {ocupacao.linhas.map(linha => (
                    <motion.tr key={linha.propertyId} initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                      className="border-t border-slate-100">
                      <td className="py-2 pr-3">
                        <span className="font-medium text-slate-800">{linha.nome}</span>
                        {!linha.ativo && <span className="ml-1 text-[10px] text-rose-600">arquivado</span>}
                        <span className="block text-[10px] text-slate-400">
                          {linha.cidade}
                          {linha.diasBloqueados > 0 && ` · ${linha.diasBloqueados} dia(s) bloqueado(s)`}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">{linha.diasOcupados}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{linha.diasOferecidos}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{linha.taxaCrua}%</td>
                      <td className={cn("py-2 px-2 text-right tabular-nums font-bold",
                        linha.taxaOferecida >= 70 ? "text-emerald-600" : linha.taxaOferecida >= 40 ? "text-slate-800" : "text-amber-600")}>
                        {linha.taxaOferecida}%
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">{linha.reservas}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(linha.diariaMedia)}</td>
                      <td className="py-2 pl-2 text-right tabular-nums font-bold text-slate-800">{formatCurrency(linha.receita)}</td>
                    </motion.tr>
                  ))}
                  {ocupacao.total && (
                    <tr className="border-t-2 border-slate-200 font-semibold">
                      <td className="py-2 pr-3 text-slate-600">Total</td>
                      <td className="py-2 px-2 text-right tabular-nums">{ocupacao.total.diasOcupados}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{ocupacao.total.diasOferecidos}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{ocupacao.total.taxaCrua}%</td>
                      <td className="py-2 px-2 text-right tabular-nums">{ocupacao.total.taxaOferecida}%</td>
                      <td className="py-2 px-2 text-right tabular-nums">{ocupacao.total.reservas}</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(ocupacao.total.diariaMedia)}</td>
                      <td className="py-2 pl-2 text-right tabular-nums">{formatCurrency(ocupacao.total.receita)}</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-[11px] text-slate-400">
            <strong>Taxa crua</strong>: dias ocupados sobre os dias do período. <strong>Taxa do ofertado</strong>:
            sobre os dias que estavam à venda, descontando bloqueio e reforma. A diária inclui o dia do check-out,
            como no que foi cobrado.
          </p>
        </div>
      ) : (
        <div className="card">
          <p className="text-xs font-semibold text-slate-400 uppercase mb-2">Desempenho por colaborador</p>
          {colaboradores.length === 0 ? (
            <p className="py-3 text-sm text-slate-400">Nenhum colaborador no período.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-400">
                    <th className="pb-2 pr-3">Colaborador</th>
                    <th className="pb-2 px-2 text-right">Locações</th>
                    <th className="pb-2 px-2 text-right">Aproveit.</th>
                    <th className="pb-2 px-2 text-right">Ticket médio</th>
                    <th className="pb-2 px-2 text-right">Estadia média</th>
                    <th className="pb-2 px-2 text-right">Nota</th>
                    <th className="pb-2 px-2 text-right">Comissão devida</th>
                    <th className="pb-2 pl-2 text-right">Receita</th>
                  </tr>
                </thead>
                <tbody>
                  {colaboradores.map(linha => (
                    <tr key={linha.colaboradorId} className="border-t border-slate-100">
                      <td className="py-2 pr-3">
                        <span className="font-medium text-slate-800">{linha.nome}</span>
                        <span className="block text-[10px] text-slate-400">
                          {linha.fatia}% da receita
                          {linha.canceladas > 0 && ` · ${linha.canceladas} cancelada(s)`}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums font-bold">{linha.locacoes}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{linha.aproveitamento}%</td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(linha.ticketMedio)}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-slate-500">{linha.estadiaMedia}</td>
                      <td className="py-2 px-2 text-right tabular-nums text-amber-600">
                        {linha.notaMedia === null ? "—" : linha.notaMedia.toFixed(1)}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">{formatCurrency(linha.comissaoDevida)}</td>
                      <td className="py-2 pl-2 text-right tabular-nums font-bold text-slate-800">{formatCurrency(linha.receita)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {semColaborador && semColaborador.quantidade > 0 && (
            <p className="mt-3 text-[11px] text-amber-700">
              {semColaborador.quantidade} reserva(s) do período sem colaborador, somando{" "}
              {formatCurrency(semColaborador.receita)} — não entram em nenhuma linha acima.
            </p>
          )}
          {nota && <p className="mt-2 text-[11px] text-slate-400">{nota}</p>}
        </div>
      )}

      {gerado && (
        <p className="mt-4 text-center text-[11px] text-slate-400">
          Gerado em {new Date(gerado.em).toLocaleString("pt-BR")} por {gerado.por} · Reservas Ita
        </p>
      )}
    </div>
  );
}

/**
 * Fechamento do financeiro.
 *
 * Nada impedia alterar um lançamento de um mês já conferido. Fica aqui, junto
 * dos relatórios, porque é a tela de onde sai o número que foi entregue.
 */
function Fechamento() {
  const [fechadoAte, setFechadoAte] = useState<string | null>(null);
  const [lancamentos, setLancamentos] = useState(0);
  const [sugestao, setSugestao] = useState("");
  const [escolhida, setEscolhida] = useState("");
  const [aberto, setAberto] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    try {
      const res = await apiRequest("/api/fechamento");
      const dados = await res.json();
      if (!res.ok) return;
      setFechadoAte(dados.fechadoAte ?? null);
      setLancamentos(dados.lancamentosFechados ?? 0);
      setSugestao(dados.sugestao ?? "");
      setEscolhida(dados.fechadoAte ?? dados.sugestao ?? "");
    } catch { /* a tela não depende disso para funcionar */ }
  }, []);

  useEffect(() => { carregar(); }, [carregar]);

  async function gravar(ate: string | null) {
    setSalvando(true);
    try {
      const res = await apiRequest("/api/fechamento", { method: "PUT", body: JSON.stringify({ ate }) });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      toast.success(dados.reaberto
        ? "Financeiro reaberto — a alteração fica registrada na auditoria."
        : `Financeiro fechado até ${ate}.`);
      setAberto(false);
      await carregar();
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Não foi possível alterar");
    } finally {
      setSalvando(false);
    }
  }

  if (!aberto) {
    return (
      <button onClick={() => setAberto(true)}
        className="print:hidden w-full mb-4 rounded-2xl border border-dashed border-slate-300 px-4 py-2.5 text-xs font-medium text-slate-600 hover:border-brand-400 hover:text-brand-600 inline-flex items-center justify-center gap-1.5">
        {fechadoAte ? <Lock size={13} /> : <Unlock size={13} />}
        {fechadoAte
          ? `Financeiro fechado até ${formatDay(fechadoAte + "T00:00:00Z")} (${lancamentos} lançamento(s))`
          : "Fechar um período do financeiro"}
      </button>
    );
  }

  return (
    <div className="card mb-4 print:hidden space-y-3">
      <div>
        <p className="text-sm font-semibold text-slate-800 inline-flex items-center gap-1.5">
          <Lock size={14} /> Fechamento do financeiro
        </p>
        <p className="text-xs text-slate-400">
          Depois de fechado, lançamento com data até o limite não se altera e repasse ou comissão não se baixa
          com data dentro do período. É o que impede o relatório de hoje discordar do que já foi entregue.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        <label>
          <span className="text-[11px] font-medium text-slate-500">Fechar até</span>
          <input type="date" value={escolhida} max={new Date().toISOString().slice(0, 10)}
            onChange={e => setEscolhida(e.target.value)} className="input-base mt-0.5 py-1.5 text-sm" />
        </label>
        {sugestao && (
          <button onClick={() => setEscolhida(sugestao)}
            className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-200">
            fim do mês passado
          </button>
        )}
        <button onClick={() => gravar(escolhida)} disabled={salvando || !escolhida}
          className="btn-primary py-2 px-4 text-sm disabled:opacity-50">
          <Lock size={13} /> Fechar
        </button>
        {fechadoAte && (
          <button onClick={() => gravar(null)} disabled={salvando}
            className="inline-flex items-center gap-1.5 rounded-xl bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50">
            <Unlock size={13} /> Reabrir tudo
          </button>
        )}
        <button onClick={() => setAberto(false)} className="text-xs text-slate-400 hover:text-slate-600">cancelar</button>
      </div>

      <p className="text-[11px] text-slate-400">
        Reabrir é possível e fica registrado na auditoria com o seu nome. Não há como reabrir um mês do meio:
        fechamento com buracos é pior que nenhum, porque alguém sempre acha que o mês estava fechado.
      </p>
    </div>
  );
}

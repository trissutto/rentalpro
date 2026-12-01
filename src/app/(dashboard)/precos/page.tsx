"use client";

/**
 * Preços dos imóveis, lado a lado.
 *
 * Para saber se um imóvel estava fora da curva era preciso abrir um por um e
 * comparar de cabeça preços que vêm de regras diferentes em cada casa.
 *
 * A grade mostra a diária de cada imóvel em cada dia, com a média do dia ao
 * lado: a discrepância aparece sem ninguém procurar. A segunda aba copia as
 * regras de uma casa para outra, que era o trabalho repetido três vezes.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Copy, Grid3x3, Loader2, Settings2 } from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest, useAuthStore } from "@/hooks/useAuth";
import { cn, formatCurrency } from "@/lib/utils";

interface DiaDaGrade {
  dia: string; preco: number; manual: boolean;
  situacao: "livre" | "reservado" | "bloqueado"; regra: string | null;
}

interface LinhaDaGrade {
  imovel: {
    id: string; name: string; city: string; active: boolean;
    basePrice: number; cleaningFee: number; capacity: number; bedrooms: number;
    idealGuests: number; maxGuests: number; extraGuestFee: number;
  };
  dias: DiaDaGrade[];
  menor: number; maior: number; media: number; periodo: number;
  porPessoa: number | null; ocupados: number;
}

interface MediaDoDia { dia: string; media: number; menor: number; maior: number }

/** Hoje e daqui a N dias, como "AAAA-MM-DD" no fuso de operação. */
function periodoInicial(dias = 13) {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" });
  const hoje = fmt.format(new Date());
  const fim = new Date(hoje + "T12:00:00Z");
  fim.setUTCDate(fim.getUTCDate() + dias);
  return { de: hoje, ate: fim.toISOString().slice(0, 10) };
}

const diaCurto = (dia: string) => {
  const quando = new Date(dia + "T12:00:00Z");
  return {
    numero: quando.toLocaleDateString("pt-BR", { timeZone: "UTC", day: "2-digit" }),
    semana: quando.toLocaleDateString("pt-BR", { timeZone: "UTC", weekday: "short" }).replace(".", ""),
    fds: [0, 6].includes(quando.getUTCDay()),
  };
};

export default function PrecosPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === "ADMIN";

  const inicial = useMemo(() => periodoInicial(), []);
  const [aba, setAba] = useState<"grade" | "copiar">("grade");
  const [de, setDe] = useState(inicial.de);
  const [ate, setAte] = useState(inicial.ate);
  const [linhas, setLinhas] = useState<LinhaDaGrade[]>([]);
  const [porDia, setPorDia] = useState<MediaDoDia[]>([]);
  const [carregando, setCarregando] = useState(true);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest(`/api/pricing/compare?de=${de}&ate=${ate}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setLinhas(dados.linhas ?? []);
      setPorDia(dados.porDia ?? []);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar os preços");
    } finally {
      setCarregando(false);
    }
  }, [de, ate]);

  useEffect(() => { carregar(); }, [carregar]);

  function avancar(passos: number) {
    const dias = Math.round((Date.parse(ate + "T12:00:00Z") - Date.parse(de + "T12:00:00Z")) / 86_400_000) + 1;
    const mover = (valor: string) => {
      const base = new Date(valor + "T12:00:00Z");
      base.setUTCDate(base.getUTCDate() + passos * dias);
      return base.toISOString().slice(0, 10);
    };
    setDe(mover(de));
    setAte(mover(ate));
  }

  /** A média geral do período, para marcar quem está fora da curva. */
  const mediaGeral = linhas.length
    ? linhas.reduce((soma, linha) => soma + linha.media, 0) / linhas.length
    : 0;

  return (
    <div className="max-w-6xl mx-auto pb-16">
      <div className="mb-5 pt-1">
        <h1 className="text-2xl font-bold text-slate-900">Preços</h1>
        <p className="text-sm text-slate-400">
          A diária de cada imóvel em cada dia, pela mesma conta que cotiza uma reserva.
        </p>
      </div>

      <div className="card mb-4 space-y-3">
        <div className="flex gap-2">
          <Aba ativa={aba === "grade"} onClick={() => setAba("grade")} icone={Grid3x3} rotulo="Comparar" />
          {isAdmin && <Aba ativa={aba === "copiar"} onClick={() => setAba("copiar")} icone={Copy} rotulo="Copiar regras" />}
        </div>

        {aba === "grade" && (
          <div className="flex flex-wrap items-end gap-2">
            <label>
              <span className="text-[11px] font-medium text-slate-500">De</span>
              <input type="date" value={de} onChange={e => setDe(e.target.value)} className="input-base mt-0.5 py-1.5 text-sm" />
            </label>
            <label>
              <span className="text-[11px] font-medium text-slate-500">Até</span>
              <input type="date" value={ate} onChange={e => setAte(e.target.value)} className="input-base mt-0.5 py-1.5 text-sm" />
            </label>
            <button onClick={() => avancar(-1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">← antes</button>
            <button onClick={() => avancar(1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">depois →</button>
            <button onClick={() => { const p = periodoInicial(); setDe(p.de); setAte(p.ate); }}
              className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white">hoje</button>
          </div>
        )}
      </div>

      {aba === "copiar" ? (
        <CopiarRegras imoveis={linhas.map(linha => linha.imovel)} onFeito={carregar} />
      ) : carregando ? (
        <div className="skeleton h-64 rounded-2xl" />
      ) : linhas.length === 0 ? (
        <div className="card text-center py-10 text-sm text-slate-400">Nenhum imóvel ativo.</div>
      ) : (
        <>
          {/* Grade */}
          <div className="card mb-4 overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 bg-white text-left font-semibold text-slate-500 pb-2 pr-3 min-w-[150px]">Imóvel</th>
                  {porDia.map(dia => {
                    const d = diaCurto(dia.dia);
                    return (
                      <th key={dia.dia} className={cn("pb-2 px-1 text-center font-semibold min-w-[62px]",
                        d.fds ? "text-brand-600" : "text-slate-400")}>
                        <span className="block text-[10px] uppercase">{d.semana}</span>
                        <span className="block text-sm">{d.numero}</span>
                      </th>
                    );
                  })}
                  <th className="pb-2 pl-2 text-right font-semibold text-slate-500 min-w-[80px]">Média</th>
                </tr>
              </thead>
              <tbody>
                {linhas.map(linha => {
                  const foraDaCurva = mediaGeral > 0 && Math.abs(linha.media - mediaGeral) / mediaGeral > 0.5;
                  return (
                    <tr key={linha.imovel.id} className="border-t border-slate-100">
                      <td className="sticky left-0 z-10 bg-white py-2 pr-3">
                        <Link href={`/properties/${linha.imovel.id}/pricing`} className="font-medium text-slate-800 hover:text-brand-600">
                          {linha.imovel.name}
                        </Link>
                        <span className="block text-[10px] text-slate-400">
                          base {formatCurrency(linha.imovel.basePrice)} · {linha.imovel.idealGuests}–{linha.imovel.maxGuests} pessoas
                        </span>
                      </td>
                      {linha.dias.map(dia => (
                        <td key={dia.dia}
                          title={[
                            dia.regra ?? "preço base",
                            dia.situacao !== "livre" ? dia.situacao : null,
                            dia.manual ? "preço posto à mão" : null,
                          ].filter(Boolean).join(" · ")}
                          className={cn("py-2 px-1 text-center tabular-nums",
                            dia.situacao === "reservado" ? "bg-slate-100 text-slate-400"
                              : dia.situacao === "bloqueado" ? "bg-rose-50 text-rose-400"
                              : dia.manual ? "bg-amber-50 text-amber-800 font-semibold"
                              : "text-slate-700")}>
                          {dia.preco.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}
                        </td>
                      ))}
                      <td className={cn("py-2 pl-2 text-right font-bold tabular-nums",
                        foraDaCurva ? "text-amber-600" : "text-slate-800")}>
                        {formatCurrency(linha.media)}
                        {foraDaCurva && <AlertTriangle size={11} className="inline ml-1 mb-0.5" />}
                      </td>
                    </tr>
                  );
                })}
                <tr className="border-t-2 border-slate-200">
                  <td className="sticky left-0 z-10 bg-white py-2 pr-3 text-[11px] font-semibold text-slate-500">
                    Média do dia
                  </td>
                  {porDia.map(dia => (
                    <td key={dia.dia} className="py-2 px-1 text-center text-[11px] font-semibold text-slate-500 tabular-nums">
                      {dia.media.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}
                    </td>
                  ))}
                  <td />
                </tr>
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap gap-3 text-[11px] text-slate-400 mb-4">
            <span className="inline-flex items-center gap-1"><i className="h-3 w-3 rounded bg-amber-100 border border-amber-300" /> preço posto à mão</span>
            <span className="inline-flex items-center gap-1"><i className="h-3 w-3 rounded bg-slate-100 border border-slate-300" /> reservado</span>
            <span className="inline-flex items-center gap-1"><i className="h-3 w-3 rounded bg-rose-50 border border-rose-300" /> bloqueado</span>
            <span className="inline-flex items-center gap-1"><AlertTriangle size={11} /> mais de 50% fora da média</span>
          </div>

          {/* Resumo por imóvel */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {linhas.map(linha => (
              <motion.div key={linha.imovel.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="card">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 truncate">{linha.imovel.name}</p>
                    <p className="text-[11px] text-slate-400">{linha.imovel.city}</p>
                  </div>
                  <Link href={`/properties/${linha.imovel.id}/pricing`}
                    className="text-[11px] text-brand-600 hover:underline inline-flex items-center gap-1 whitespace-nowrap">
                    <Settings2 size={11} /> Regras
                  </Link>
                </div>
                <div className="mt-2 grid grid-cols-4 gap-2 text-center">
                  <Mini rotulo="Menor" valor={formatCurrency(linha.menor)} />
                  <Mini rotulo="Maior" valor={formatCurrency(linha.maior)} />
                  <Mini rotulo="Período" valor={formatCurrency(linha.periodo)} />
                  <Mini rotulo="Por pessoa" valor={linha.porPessoa === null ? "—" : formatCurrency(linha.porPessoa)} />
                </div>
                {linha.imovel.cleaningFee > 0 && (
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    + {formatCurrency(linha.imovel.cleaningFee)} de limpeza por estadia
                    {linha.imovel.extraGuestFee > 0 && ` · + ${formatCurrency(linha.imovel.extraGuestFee)} por hóspede extra/dia`}
                  </p>
                )}
              </motion.div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function Aba({ ativa, onClick, icone: Icone, rotulo }: {
  ativa: boolean; onClick: () => void; icone: React.ElementType; rotulo: string;
}) {
  return (
    <button onClick={onClick}
      className={cn("inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition",
        ativa ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
      <Icone size={13} /> {rotulo}
    </button>
  );
}

function Mini({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="rounded-xl bg-slate-50 px-2 py-1.5">
      <p className="text-[9px] uppercase tracking-wide text-slate-400">{rotulo}</p>
      <p className="text-[11px] font-bold text-slate-800">{valor}</p>
    </div>
  );
}

function CopiarRegras({ imoveis, onFeito }: {
  imoveis: { id: string; name: string; basePrice: number }[];
  onFeito: () => Promise<void> | void;
}) {
  const [origemId, setOrigemId] = useState("");
  const [destinos, setDestinos] = useState<string[]>([]);
  const [incluirValorFixo, setIncluirValorFixo] = useState(false);
  const [substituir, setSubstituir] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const origem = imoveis.find(imovel => imovel.id === origemId) ?? null;

  async function copiar() {
    setSalvando(true);
    try {
      const res = await apiRequest("/api/pricing-rules/copy", {
        method: "POST",
        body: JSON.stringify({ origemId, destinoIds: destinos, incluirValorFixo, substituir }),
      });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      toast.success(`${dados.copiadas} regra(s) copiada(s) para ${dados.destinos.length} imóvel(is).`);
      if (dados.aviso) toast(dados.aviso, { icon: "⚠️", duration: 10000 });
      setDestinos([]);
      await onFeito();
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Não foi possível copiar");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="card space-y-4">
      <div>
        <p className="text-sm font-semibold text-slate-800">Copiar regras de preço</p>
        <p className="text-xs text-slate-400">
          Cada imóvel tinha as suas, redigitadas uma a uma. Isto copia fim de semana, temporada,
          feriado e pacote de uma casa para as outras.
        </p>
      </div>

      <label className="block">
        <span className="text-xs font-medium text-slate-600">Copiar de</span>
        <select value={origemId} onChange={e => { setOrigemId(e.target.value); setDestinos([]); }}
          className="input-base mt-1 py-2 text-sm">
          <option value="">Escolha o imóvel modelo</option>
          {imoveis.map(imovel => (
            <option key={imovel.id} value={imovel.id}>{imovel.name} (base {formatCurrency(imovel.basePrice)})</option>
          ))}
        </select>
      </label>

      {origemId && (
        <>
          <div>
            <span className="text-xs font-medium text-slate-600">Para</span>
            <div className="mt-1 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {imoveis.filter(imovel => imovel.id !== origemId).map(imovel => (
                <label key={imovel.id}
                  className={cn("flex items-center gap-2 rounded-xl border px-3 py-2 cursor-pointer text-sm",
                    destinos.includes(imovel.id) ? "border-brand-400 bg-brand-50" : "border-slate-200")}>
                  <input type="checkbox" className="h-3.5 w-3.5 accent-brand-600"
                    checked={destinos.includes(imovel.id)}
                    onChange={e => setDestinos(antes => e.target.checked
                      ? [...antes, imovel.id]
                      : antes.filter(id => id !== imovel.id))} />
                  <span className="min-w-0">
                    <span className="block truncate text-slate-800">{imovel.name}</span>
                    <span className="block text-[10px] text-slate-400">
                      base {formatCurrency(imovel.basePrice)}
                      {origem && imovel.basePrice !== origem.basePrice && " · base diferente da origem"}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
              <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 accent-brand-600"
                checked={incluirValorFixo} onChange={e => setIncluirValorFixo(e.target.checked)} />
              <span>
                Copiar também as regras de <strong>valor fixo em reais</strong>.
                <span className="block text-[11px] text-amber-700">
                  Elas carregam o valor da casa de origem. Copiar &quot;R$ 1.200 no réveillon&quot; para uma casa
                  de base menor põe um preço que ninguém decidiu — revise depois em cada destino.
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-600 cursor-pointer">
              <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 accent-rose-600"
                checked={substituir} onChange={e => setSubstituir(e.target.checked)} />
              <span>
                Apagar as regras que o destino já tem.
                <span className="block text-[11px] text-slate-400">
                  Preços postos à mão para datas específicas nunca são apagados.
                </span>
              </span>
            </label>
          </div>

          <button onClick={copiar} disabled={salvando || !destinos.length}
            className="btn-primary py-2 px-4 text-sm disabled:opacity-50">
            {salvando ? <Loader2 size={14} className="animate-spin" /> : <Copy size={14} />}
            Copiar para {destinos.length} imóvel(is)
          </button>
        </>
      )}
    </div>
  );
}

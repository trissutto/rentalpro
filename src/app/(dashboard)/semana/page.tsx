"use client";

/**
 * Agenda semanal da equipe de limpeza.
 *
 * Dava para ver limpeza por situação, não quem faz o quê na semana — e é essa
 * a pergunta de domingo à noite: a semana está coberta, e quem está com quanto.
 *
 * O que aparece primeiro é o que dá problema: faxina sem diarista designada.
 * A escolha é automática por região; se nenhuma atende a cidade do imóvel, a
 * reserva segue sem ninguém, e descobrir isso no dia do check-out significa
 * casa suja com hóspede chegando.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, CheckCircle2, Clock, Loader2, MessageCircle, Sparkles, UserX } from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest } from "@/hooks/useAuth";
import { cn, formatDay } from "@/lib/utils";

interface Diarista { id: string; name: string; phone: string; region: string | null }

interface Linha {
  id: string;
  dia: string;
  diaNaGrade: string;
  atrasadaDeAntes: boolean;
  status: string;
  prazo: string | null;
  observacoes: string | null;
  imovel: { id: string; name: string; city: string; cleaningCost: number };
  diarista: Diarista | null;
  reserva: { id: string; code: string; guestName: string; guestCount: number } | null;
}

interface CargaDiarista {
  diarista: Diarista;
  total: number;
  concluidas: number;
  abertas: number;
  porDia: Record<string, number>;
}

interface Semana {
  semana: { segunda: string; domingo: string; dias: string[] };
  hoje: string;
  linhas: Linha[];
  diaristas: CargaDiarista[];
  resumo: {
    total: number; concluidas: number; abertas: number;
    semDiarista: number; atrasadas: number; cidadesSemCobertura: string[];
  };
}

const SITUACAO: Record<string, { rotulo: string; cor: string }> = {
  PENDING: { rotulo: "A fazer", cor: "bg-amber-100 text-amber-700" },
  IN_PROGRESS: { rotulo: "Fazendo", cor: "bg-blue-100 text-blue-700" },
  DONE: { rotulo: "Pronta", cor: "bg-emerald-100 text-emerald-700" },
  LATE: { rotulo: "Atrasada", cor: "bg-rose-100 text-rose-700" },
  CANCELLED: { rotulo: "Cancelada", cor: "bg-slate-100 text-slate-500" },
};

const hora = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }) : null;

const nomeDoDia = (dia: string) => {
  const quando = new Date(dia + "T12:00:00Z");
  return {
    semana: quando.toLocaleDateString("pt-BR", { timeZone: "UTC", weekday: "short" }).replace(".", ""),
    numero: quando.toLocaleDateString("pt-BR", { timeZone: "UTC", day: "2-digit", month: "2-digit" }),
    fds: [0, 6].includes(quando.getUTCDay()),
  };
};

export default function SemanaPage() {
  const [de, setDe] = useState("");
  const [dados, setDados] = useState<Semana | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [designando, setDesignando] = useState("");
  const [diaristas, setDiaristas] = useState<Diarista[]>([]);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest(`/api/cleanings/semana${de ? `?de=${de}` : ""}`);
      const corpo = await res.json();
      if (!res.ok) throw new Error(corpo.error);
      setDados(corpo);
      if (!de) setDe(corpo.semana.segunda);
      setDiaristas((corpo.diaristas ?? []).map((carga: CargaDiarista) => carga.diarista));
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar a semana");
    } finally {
      setCarregando(false);
    }
  }, [de]);

  useEffect(() => { carregar(); }, [carregar]);

  function mudarSemana(passos: number) {
    const base = new Date((de || dados?.semana.segunda || "") + "T12:00:00Z");
    if (Number.isNaN(base.getTime())) return;
    base.setUTCDate(base.getUTCDate() + passos * 7);
    setDe(base.toISOString().slice(0, 10));
  }

  async function designar(faxinaId: string, cleanerId: string) {
    setDesignando(faxinaId);
    try {
      const res = await apiRequest(`/api/cleanings/${faxinaId}`, {
        method: "PATCH", body: JSON.stringify({ cleanerId }),
      });
      const corpo = await res.json();
      if (!res.ok) throw new Error(corpo.error);
      toast.success("Diarista designada.");
      await carregar();
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Não foi possível designar");
    } finally {
      setDesignando("");
    }
  }

  const r = dados?.resumo;

  return (
    <div className="max-w-6xl mx-auto pb-16">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Semana da equipe</h1>
          <p className="text-sm text-slate-400">
            {dados
              ? `${formatDay(dados.semana.segunda + "T00:00:00Z")} a ${formatDay(dados.semana.domingo + "T00:00:00Z")}`
              : "—"}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <button onClick={() => mudarSemana(-1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">← semana</button>
          <button onClick={() => mudarSemana(1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">semana →</button>
          {dados && (
            <button onClick={() => setDe(dados.hoje)} className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white">esta semana</button>
          )}
          <Link href="/cleaning" className="ml-1 text-[11px] text-brand-600 hover:underline whitespace-nowrap">
            por situação
          </Link>
        </div>
      </div>

      {carregando ? (
        <div className="space-y-3">{[...Array(3)].map((_, i) => <div key={i} className="skeleton h-28 rounded-2xl" />)}</div>
      ) : !dados ? (
        <div className="card text-center py-10 text-sm text-slate-400">Nada carregado.</div>
      ) : (
        <>
          {/* O que dá problema */}
          {r && (r.semDiarista > 0 || r.atrasadas > 0) && (
            <div className="card mb-4 border-amber-200 bg-amber-50">
              <p className="text-xs font-semibold text-amber-900 uppercase mb-1.5 inline-flex items-center gap-1.5">
                <AlertTriangle size={13} /> Olhe isto primeiro
              </p>
              <ul className="space-y-0.5 text-sm text-amber-900">
                {r.semDiarista > 0 && (
                  <li>
                    {r.semDiarista} faxina(s) sem diarista
                    {r.cidadesSemCobertura.length > 0 && (
                      <span className="text-amber-700">
                        {" "}— nenhuma ativa atende {r.cidadesSemCobertura.join(", ")}.{" "}
                        <Link href="/cleaners" className="underline">Cadastrar diarista</Link>
                      </span>
                    )}
                  </li>
                )}
                {r.atrasadas > 0 && <li>{r.atrasadas} faxina(s) atrasada(s)</li>}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
            <Ficha rotulo="Na semana" valor={r?.total ?? 0} cor="text-slate-800" />
            <Ficha rotulo="Prontas" valor={r?.concluidas ?? 0} cor="text-emerald-600" />
            <Ficha rotulo="Em aberto" valor={r?.abertas ?? 0} cor="text-amber-600" />
            <Ficha rotulo="Sem diarista" valor={r?.semDiarista ?? 0} cor="text-rose-600" />
          </div>

          {/* Carga por diarista */}
          {dados.diaristas.length > 0 && (
            <div className="card mb-4 overflow-x-auto">
              <p className="text-xs font-semibold text-slate-400 uppercase mb-2 inline-flex items-center gap-1.5">
                <Sparkles size={12} /> Quem está com quanto
              </p>
              <table className="w-full text-xs">
                <thead>
                  <tr>
                    <th className="pb-2 pr-3 text-left font-semibold text-slate-400 min-w-[130px]">Diarista</th>
                    {dados.semana.dias.map(dia => {
                      const d = nomeDoDia(dia);
                      return (
                        <th key={dia} className={cn("pb-2 px-1 text-center font-semibold min-w-[48px]",
                          dia === dados.hoje ? "text-brand-600" : d.fds ? "text-slate-500" : "text-slate-400")}>
                          <span className="block text-[10px] uppercase">{d.semana}</span>
                          <span className="block">{d.numero}</span>
                        </th>
                      );
                    })}
                    <th className="pb-2 pl-2 text-right font-semibold text-slate-400">Aberto</th>
                  </tr>
                </thead>
                <tbody>
                  {dados.diaristas.map(carga => (
                    <tr key={carga.diarista.id} className="border-t border-slate-100">
                      <td className="py-2 pr-3">
                        <span className="font-medium text-slate-800">{carga.diarista.name}</span>
                        <span className="block text-[10px] text-slate-400">{carga.diarista.region ?? "sem região"}</span>
                      </td>
                      {dados.semana.dias.map(dia => {
                        const quantas = carga.porDia[dia] ?? 0;
                        return (
                          <td key={dia} className="py-2 px-1 text-center">
                            {quantas === 0 ? (
                              <span className="text-slate-200">·</span>
                            ) : (
                              <span className={cn("inline-flex h-5 min-w-5 items-center justify-center rounded-lg px-1 text-[11px] font-bold",
                                quantas > 2 ? "bg-rose-100 text-rose-700" : "bg-slate-100 text-slate-700")}>
                                {quantas}
                              </span>
                            )}
                          </td>
                        );
                      })}
                      <td className={cn("py-2 pl-2 text-right font-bold tabular-nums",
                        carga.abertas > 0 ? "text-amber-600" : "text-slate-300")}>
                        {carga.abertas}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* Dia a dia */}
          <div className="space-y-3">
            {dados.semana.dias.map(dia => {
              const doDia = dados.linhas.filter(linha => linha.diaNaGrade === dia);
              const d = nomeDoDia(dia);
              if (!doDia.length) return null;
              return (
                <motion.div key={dia} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="card">
                  <p className={cn("text-xs font-semibold uppercase mb-2",
                    dia === dados.hoje ? "text-brand-600" : "text-slate-400")}>
                    {d.semana}, {d.numero}{dia === dados.hoje && " · hoje"}
                  </p>
                  <div className="divide-y divide-slate-100">
                    {doDia.map(linha => {
                      const situacao = SITUACAO[linha.status] ?? { rotulo: linha.status, cor: "bg-slate-100 text-slate-600" };
                      return (
                        <div key={linha.id} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5">
                          <div className="flex-1 min-w-[180px]">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900">{linha.imovel.name}</span>
                              <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", situacao.cor)}>
                                {situacao.rotulo}
                              </span>
                              {linha.atrasadaDeAntes && (
                                <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                                  de {formatDay(linha.dia + "T00:00:00Z")}
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3">
                              <span>{linha.imovel.city}</span>
                              {linha.prazo && <span className="inline-flex items-center gap-1"><Clock size={11} /> até {hora(linha.prazo)}</span>}
                              {linha.reserva && (
                                <Link href={`/reservations/${linha.reserva.id}`} className="text-blue-600 hover:underline">
                                  saída de {linha.reserva.guestName}
                                </Link>
                              )}
                            </p>
                          </div>

                          {linha.diarista ? (
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                              {linha.status === "DONE" ? <CheckCircle2 size={13} className="text-emerald-500" /> : <Sparkles size={13} className="text-cyan-500" />}
                              {linha.diarista.name}
                            </span>
                          ) : linha.status === "DONE" ? (
                            <span className="text-xs text-slate-400">feita sem registro de diarista</span>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <UserX size={13} className="text-rose-500" />
                              <select
                                defaultValue=""
                                disabled={designando === linha.id}
                                onChange={e => e.target.value && designar(linha.id, e.target.value)}
                                className="input-base py-1 text-xs w-auto"
                                aria-label="Designar diarista"
                              >
                                <option value="">Designar…</option>
                                {diaristas.map(pessoa => (
                                  <option key={pessoa.id} value={pessoa.id}>
                                    {pessoa.name}{pessoa.region ? ` (${pessoa.region})` : ""}
                                  </option>
                                ))}
                              </select>
                              {designando === linha.id && <Loader2 size={12} className="animate-spin text-slate-400" />}
                            </div>
                          )}

                          {linha.diarista?.phone && (
                            <a href={`https://wa.me/55${linha.diarista.phone.replace(/\D/g, "")}`}
                              target="_blank" rel="noreferrer"
                              className="rounded-xl bg-green-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-green-600 inline-flex items-center gap-1">
                              <MessageCircle size={11} /> Chamar
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </motion.div>
              );
            })}
            {dados.linhas.length === 0 && (
              <div className="card text-center py-10 text-sm text-slate-400">Nenhuma limpeza nesta semana.</div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Ficha({ rotulo, valor, cor }: { rotulo: string; valor: number; cor: string }) {
  return (
    <div className="rounded-2xl bg-white border border-slate-100 px-3 py-2.5">
      <p className="text-[10px] uppercase tracking-wide text-slate-400">{rotulo}</p>
      <p className={cn("font-bold text-xl tabular-nums", cor)}>{valor}</p>
    </div>
  );
}

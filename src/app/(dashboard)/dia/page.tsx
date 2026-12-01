"use client";

/**
 * O dia.
 *
 * Quem entra, quem sai, que faxina tem de ficar pronta e o que está bloqueado
 * estava espalhado entre o Painel, Reservas e Limpeza — três telas para montar
 * a mesma resposta de cada manhã.
 *
 * O que aparece primeiro é o que costuma dar problema: faxina sem diarista,
 * faxina atrasada e hóspede chegando com saldo em aberto.
 */

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle, CalendarDays, CheckCircle2, Clock, Lock, LogIn, LogOut,
  MapPin, Phone, Sparkles, Users,
} from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDate, formatDay } from "@/lib/utils";

interface ReservaDoDia {
  id: string; code: string; guestName: string; guestPhone: string | null; guestCount: number;
  checkIn: string; checkOut: string; nights: number; totalAmount: number;
  status: string; paymentStatus: string; checkInCompleted: boolean;
  pago?: number; falta?: number;
  property: { id: string; name: string; address: string; checkInTime: string | null; checkOutTime: string | null };
}

interface FaxinaDoDia {
  id: string; status: string; scheduledDate: string; deadline: string | null;
  startedAt: string | null; completedAt: string | null; notes: string | null;
  property: { id: string; name: string; address: string };
  cleaner: { id: string; name: string; phone: string } | null;
  reservation: { id: string; code: string; guestName: string } | null;
}

interface BloqueioDoDia {
  id: string; reason: string; type: string; startDate: string; endDate: string;
  property: { id: string; name: string };
}

interface Dia {
  dia: string;
  hoje: string;
  entradas: ReservaDoDia[];
  saidas: ReservaDoDia[];
  hospedados: ReservaDoDia[];
  faxinas: FaxinaDoDia[];
  bloqueios: BloqueioDoDia[];
  resumo: {
    entradas: number; saidas: number; hospedados: number;
    faxinas: number; faxinasAtrasadas: number; semFaxineira: number;
    aReceberNaEntrada: number; checkInPendente: number;
  };
}

const FAXINA: Record<string, { rotulo: string; cor: string }> = {
  PENDING: { rotulo: "A fazer", cor: "bg-amber-100 text-amber-700" },
  IN_PROGRESS: { rotulo: "Em andamento", cor: "bg-blue-100 text-blue-700" },
  DONE: { rotulo: "Pronta", cor: "bg-emerald-100 text-emerald-700" },
  LATE: { rotulo: "Atrasada", cor: "bg-rose-100 text-rose-700" },
  CANCELLED: { rotulo: "Cancelada", cor: "bg-slate-100 text-slate-500" },
};

const hora = (valor: string | null | undefined) =>
  valor ? new Date(valor).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" }) : null;

function diaMais(dia: string, passos: number) {
  const base = new Date(dia + "T12:00:00Z");
  base.setUTCDate(base.getUTCDate() + passos);
  return base.toISOString().slice(0, 10);
}

export default function DiaPage() {
  const [dia, setDia] = useState("");
  const [dados, setDados] = useState<Dia | null>(null);
  const [carregando, setCarregando] = useState(true);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest(`/api/dia${dia ? `?data=${dia}` : ""}`);
      const corpo = await res.json();
      if (!res.ok) throw new Error(corpo.error);
      setDados(corpo);
      if (!dia) setDia(corpo.dia);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar o dia");
    } finally {
      setCarregando(false);
    }
  }, [dia]);

  useEffect(() => { carregar(); }, [carregar]);

  const r = dados?.resumo;
  const ehHoje = dados && dados.dia === dados.hoje;

  const alertas = [
    r?.semFaxineira ? { texto: `${r.semFaxineira} faxina(s) sem diarista designada`, link: "/cleaning" } : null,
    r?.faxinasAtrasadas ? { texto: `${r.faxinasAtrasadas} faxina(s) atrasada(s)`, link: "/cleaning" } : null,
    r?.aReceberNaEntrada ? { texto: `${formatCurrency(r.aReceberNaEntrada)} a receber de quem chega hoje`, link: "/reservations" } : null,
    r?.checkInPendente ? { texto: `${r.checkInPendente} check-in online não concluído`, link: "/reservations" } : null,
  ].filter(Boolean) as { texto: string; link: string }[];

  return (
    <div className="max-w-4xl mx-auto pb-16">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">O dia</h1>
          <p className="text-sm text-slate-400">
            {ehHoje ? "Hoje" : dados ? formatDate(dados.dia + "T12:00:00") : "—"} · entradas, saídas e limpezas juntas
          </p>
        </div>
        <div className="flex items-end gap-2">
          <button onClick={() => setDia(d => diaMais(d, -1))} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">← ontem</button>
          <input type="date" value={dia} onChange={e => setDia(e.target.value)} className="input-base py-2 text-sm w-auto" />
          <button onClick={() => setDia(d => diaMais(d, 1))} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">amanhã →</button>
          {!ehHoje && dados && (
            <button onClick={() => setDia(dados.hoje)} className="rounded-xl bg-slate-900 px-3 py-2 text-xs font-semibold text-white">hoje</button>
          )}
        </div>
      </div>

      {carregando ? (
        <div className="space-y-3">{[...Array(4)].map((_, i) => <div key={i} className="skeleton h-24 rounded-2xl" />)}</div>
      ) : !dados ? (
        <div className="card text-center py-10 text-sm text-slate-400">Nada carregado.</div>
      ) : (
        <>
          {/* O que costuma dar problema */}
          {alertas.length > 0 && (
            <div className="card mb-4 border-amber-200 bg-amber-50">
              <p className="text-xs font-semibold text-amber-900 uppercase mb-1.5 inline-flex items-center gap-1.5">
                <AlertTriangle size={13} /> Olhe isto primeiro
              </p>
              <ul className="space-y-1">
                {alertas.map(alerta => (
                  <li key={alerta.texto}>
                    <Link href={alerta.link} className="text-sm text-amber-900 hover:underline">{alerta.texto}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
            <Ficha icone={LogIn} rotulo="Entradas" valor={r?.entradas ?? 0} cor="text-emerald-600" />
            <Ficha icone={LogOut} rotulo="Saídas" valor={r?.saidas ?? 0} cor="text-rose-600" />
            <Ficha icone={Users} rotulo="Hospedados" valor={r?.hospedados ?? 0} cor="text-blue-600" />
            <Ficha icone={Sparkles} rotulo="Limpezas" valor={r?.faxinas ?? 0} cor="text-cyan-600" />
          </div>

          <Secao titulo="Entradas" icone={LogIn} vazio="Ninguém chega neste dia.">
            {dados.entradas.map(reserva => (
              <Linha key={reserva.id} href={`/reservations/${reserva.id}`}>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{reserva.guestName}</span>
                    <span className="text-[11px] font-mono text-slate-400">{reserva.code}</span>
                    {!reserva.checkInCompleted && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                        check-in online pendente
                      </span>
                    )}
                    {(reserva.falta ?? 0) > 0 && (
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                        falta {formatCurrency(reserva.falta!)}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3">
                    <span>{reserva.property.name}</span>
                    <span className="inline-flex items-center gap-1"><Clock size={11} /> a partir das {reserva.property.checkInTime ?? "14:00"}</span>
                    <span className="inline-flex items-center gap-1"><Users size={11} /> {reserva.guestCount}</span>
                    <span>{reserva.nights} diária(s)</span>
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5 inline-flex items-center gap-1">
                    <MapPin size={10} /> {reserva.property.address}
                  </p>
                </div>
                {reserva.guestPhone && (
                  <a href={`https://wa.me/55${reserva.guestPhone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                    onClick={e => e.stopPropagation()}
                    className="flex-shrink-0 rounded-xl bg-green-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-green-600 inline-flex items-center gap-1">
                    <Phone size={11} /> WhatsApp
                  </a>
                )}
              </Linha>
            ))}
          </Secao>

          <Secao titulo="Saídas" icone={LogOut} vazio="Ninguém sai neste dia.">
            {dados.saidas.map(reserva => (
              <Linha key={reserva.id} href={`/reservations/${reserva.id}`}>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-900">{reserva.guestName}</span>
                    <span className="text-[11px] font-mono text-slate-400">{reserva.code}</span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3">
                    <span>{reserva.property.name}</span>
                    <span className="inline-flex items-center gap-1"><Clock size={11} /> até as {reserva.property.checkOutTime ?? "12:00"}</span>
                  </p>
                </div>
              </Linha>
            ))}
          </Secao>

          <Secao titulo="Limpezas" icone={Sparkles} vazio="Nenhuma limpeza para este dia.">
            {dados.faxinas.map(faxina => {
              const situacao = FAXINA[faxina.status] ?? { rotulo: faxina.status, cor: "bg-slate-100 text-slate-600" };
              const atrasada = faxina.scheduledDate.slice(0, 10) < dados.dia && faxina.status !== "DONE";
              return (
                <Linha key={faxina.id} href="/cleaning">
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-slate-900">{faxina.property.name}</span>
                      <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold", situacao.cor)}>
                        {situacao.rotulo}
                      </span>
                      {atrasada && (
                        <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-700">
                          de {formatDay(faxina.scheduledDate)}
                        </span>
                      )}
                      {!faxina.cleaner && faxina.status !== "DONE" && (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                          sem diarista
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3">
                      {faxina.cleaner && <span>{faxina.cleaner.name}</span>}
                      {faxina.deadline && <span className="inline-flex items-center gap-1"><Clock size={11} /> prazo {hora(faxina.deadline)}</span>}
                      {faxina.reservation && <span>saída de {faxina.reservation.guestName}</span>}
                    </p>
                    {faxina.notes && <p className="text-[11px] text-slate-400 mt-0.5">{faxina.notes}</p>}
                  </div>
                  {faxina.completedAt && <CheckCircle2 size={16} className="text-emerald-500 flex-shrink-0" />}
                </Linha>
              );
            })}
          </Secao>

          {dados.hospedados.length > 0 && (
            <Secao titulo="Na casa" icone={Users} vazio="">
              {dados.hospedados.map(reserva => (
                <Linha key={reserva.id} href={`/reservations/${reserva.id}`}>
                  <div className="flex-1 min-w-0">
                    <span className="font-semibold text-slate-900">{reserva.guestName}</span>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {reserva.property.name} · sai {formatDay(reserva.checkOut)}
                    </p>
                  </div>
                </Linha>
              ))}
            </Secao>
          )}

          {dados.bloqueios.length > 0 && (
            <Secao titulo="Bloqueados" icone={Lock} vazio="">
              {dados.bloqueios.map(bloqueio => (
                <Linha key={bloqueio.id} href="/calendar">
                  <div className="flex-1 min-w-0">
                    <span className="font-semibold text-slate-900">{bloqueio.property.name}</span>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {bloqueio.reason}
                      {bloqueio.type === "ICAL" && " · veio do anúncio"}
                      {" · "}{formatDay(bloqueio.startDate)}–{formatDay(bloqueio.endDate)}
                    </p>
                  </div>
                </Linha>
              ))}
            </Secao>
          )}

          <Link href="/calendar" className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-600 hover:underline">
            <CalendarDays size={13} /> Ver o mês inteiro no calendário
          </Link>
        </>
      )}
    </div>
  );
}

function Ficha({ icone: Icone, rotulo, valor, cor }: {
  icone: React.ElementType; rotulo: string; valor: number; cor: string;
}) {
  return (
    <div className="rounded-2xl bg-white border border-slate-100 px-3 py-2.5">
      <p className="text-[10px] uppercase tracking-wide text-slate-400 inline-flex items-center gap-1">
        <Icone size={11} /> {rotulo}
      </p>
      <p className={cn("font-bold text-xl tabular-nums", cor)}>{valor}</p>
    </div>
  );
}

function Secao({ titulo, icone: Icone, vazio, children }: {
  titulo: string; icone: React.ElementType; vazio: string; children: React.ReactNode;
}) {
  const lista = Array.isArray(children) ? children.filter(Boolean) : children ? [children] : [];
  if (!lista.length && !vazio) return null;
  return (
    <div className="card mb-4">
      <p className="text-xs font-semibold text-slate-400 uppercase mb-1 inline-flex items-center gap-1.5">
        <Icone size={12} /> {titulo}
      </p>
      {lista.length === 0
        ? <p className="py-2 text-sm text-slate-400">{vazio}</p>
        : <div className="divide-y divide-slate-100">{lista}</div>}
    </div>
  );
}

function Linha({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <div className="py-2.5">
      <Link href={href} className="flex items-start gap-3 group">
        {children}
      </Link>
    </div>
  );
}

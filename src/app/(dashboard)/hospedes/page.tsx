"use client";

/**
 * Hóspedes.
 *
 * Os dados ficavam guardados em cada reserva e no check-in online, e não havia
 * tela para procurar uma pessoa: quem ligasse dizendo "sou o Carlos, fiquei na
 * Casa dos Coqueiros em janeiro" obrigava alguém a varrer reservas.
 *
 * A aba "Podem voltar" responde o que ninguém lembra na hora certa: quem passou
 * este mesmo período no ano passado e ainda não voltou.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle, Ban, CalendarClock, CheckCircle2, Loader2, MessageCircle,
  Search, Send, Star, User, Users, X,
} from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest, useAuthStore } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDay } from "@/lib/utils";

interface ReservaDaFicha {
  id: string; code: string; checkIn: string; checkOut: string; nights: number;
  totalAmount: number; status: string; paymentStatus: string; reviewRating: number | null; imovel: string;
}

interface Ficha {
  chave: string; nome: string; telefone: string | null; telefoneFormatado: string | null;
  email: string | null; documento: string | null;
  restrito: boolean; motivoRestricao: string | null; observacoes: string | null;
  estadias: number; noites: number; totalGasto: number;
  primeira: string | null; ultima: string | null; cancelamentos: number;
  notaMedia: number | null; imoveis: string[]; reservas: ReservaDaFicha[];
}

interface Candidato {
  chave: string; nome: string; telefone: string | null; telefoneFormatado: string | null;
  anoPassado: { code: string; imovel: string; checkIn: string; noites: number; total: number };
  equivalente: string; dias: number; estadias: number; notaMedia: number | null;
}

type Aba = "todos" | "recorrentes" | "voltar" | "restritos";

export default function HospedesPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === "ADMIN";

  const [aba, setAba] = useState<Aba>("todos");
  const [busca, setBusca] = useState("");
  const [buscaAplicada, setBuscaAplicada] = useState("");
  const [hospedes, setHospedes] = useState<Ficha[]>([]);
  const [voltar, setVoltar] = useState<Candidato[]>([]);
  const [resumo, setResumo] = useState<{ hospedes: number; recorrentes: number; restritos: number; podemVoltar: number } | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [aberta, setAberta] = useState<Ficha | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setBuscaAplicada(busca.trim()), 400);
    return () => clearTimeout(timer);
  }, [busca]);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const params = new URLSearchParams();
      if (buscaAplicada) params.set("q", buscaAplicada);
      if (aba !== "todos") params.set("so", aba);
      const res = await apiRequest(`/api/guests?${params}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setHospedes(dados.hospedes ?? []);
      setVoltar(dados.voltar ?? []);
      setResumo(dados.resumo ?? null);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar os hóspedes");
    } finally {
      setCarregando(false);
    }
  }, [buscaAplicada, aba]);

  useEffect(() => { carregar(); }, [carregar]);

  const abas: { chave: Aba; rotulo: string; conta?: number }[] = [
    { chave: "todos", rotulo: "Todos", conta: resumo?.hospedes },
    { chave: "recorrentes", rotulo: "Voltaram", conta: resumo?.recorrentes },
    { chave: "voltar", rotulo: "Podem voltar", conta: resumo?.podemVoltar },
    { chave: "restritos", rotulo: "Restritos", conta: resumo?.restritos },
  ];

  return (
    <div className="max-w-4xl mx-auto pb-16">
      <div className="mb-5 pt-1">
        <h1 className="text-2xl font-bold text-slate-900">Hóspedes</h1>
        <p className="text-sm text-slate-400">
          O histórico sai das reservas; a ficha guarda o que foi decidido sobre a pessoa.
        </p>
      </div>

      <div className="card mb-4 space-y-3">
        <div className="flex gap-2 overflow-x-auto pb-1">
          {abas.map(({ chave, rotulo, conta }) => (
            <button key={chave} onClick={() => setAba(chave)}
              className={cn("whitespace-nowrap rounded-xl px-3 py-1.5 text-xs font-semibold transition",
                aba === chave ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
              {rotulo}{typeof conta === "number" ? ` (${conta})` : ""}
            </button>
          ))}
        </div>
        <div className="relative">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input value={busca} onChange={e => setBusca(e.target.value)}
            placeholder="Nome, telefone, e-mail, CPF ou código da reserva"
            className="input-base pl-9 py-2 text-sm w-full" />
        </div>
      </div>

      {/* Podem voltar */}
      {aba === "voltar" && !carregando && (
        <div className="card mb-4">
          <p className="text-xs font-semibold text-slate-400 uppercase mb-1 inline-flex items-center gap-1.5">
            <CalendarClock size={12} /> Mesmo período, ano passado
          </p>
          {voltar.length === 0 ? (
            <p className="py-3 text-sm text-slate-400">
              Ninguém com estadia equivalente nos próximos 90 dias.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {voltar.map(candidato => (
                <div key={candidato.chave} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <div className="flex-1 min-w-[180px]">
                    <p className="font-semibold text-slate-900">{candidato.nome}</p>
                    <p className="text-xs text-slate-500">
                      ficou em {candidato.anoPassado.imovel} a partir de {formatDay(candidato.anoPassado.checkIn + "T00:00:00Z")}
                      {" · "}{candidato.anoPassado.noites} diária(s) · {formatCurrency(candidato.anoPassado.total)}
                    </p>
                    <p className="text-[11px] text-brand-600 font-medium">
                      data equivalente: {formatDay(candidato.equivalente + "T00:00:00Z")}
                      {candidato.dias === 0 ? " (é hoje)" : ` (em ${candidato.dias} dias)`}
                    </p>
                  </div>
                  {candidato.estadias > 1 && (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                      {candidato.estadias} estadias
                    </span>
                  )}
                  {candidato.telefone && (
                    <a href={`https://wa.me/55${candidato.telefone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                      className="rounded-xl bg-green-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-green-600 inline-flex items-center gap-1">
                      <MessageCircle size={11} /> Chamar
                    </a>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Lista */}
      {carregando ? (
        <div className="space-y-2">{[...Array(5)].map((_, i) => <div key={i} className="skeleton h-20 rounded-2xl" />)}</div>
      ) : hospedes.length === 0 ? (
        <div className="card text-center py-12">
          <Users size={36} className="mx-auto text-slate-200 mb-3" />
          <p className="text-slate-400 font-medium">
            {buscaAplicada ? "Ninguém com esse dado." : aba === "restritos" ? "Nenhum hóspede restrito." : "Nenhum hóspede ainda."}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {hospedes.map((ficha, i) => (
            <motion.button
              key={ficha.chave}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: Math.min(i, 10) * 0.02 }}
              onClick={() => setAberta(ficha)}
              className={cn("card w-full text-left hover:border-brand-300 transition",
                ficha.restrito && "border-rose-300 bg-rose-50/40")}
            >
              <div className="flex items-start gap-3">
                <span className={cn("h-9 w-9 flex-shrink-0 rounded-xl flex items-center justify-center",
                  ficha.restrito ? "bg-rose-100 text-rose-600" : "bg-slate-100 text-slate-500")}>
                  {ficha.restrito ? <Ban size={15} /> : <User size={15} />}
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-slate-900">{ficha.nome}</p>
                    {ficha.restrito && (
                      <span className="rounded-full bg-rose-600 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                        restrito
                      </span>
                    )}
                    {ficha.estadias > 1 && (
                      <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                        {ficha.estadias} estadias
                      </span>
                    )}
                    {ficha.notaMedia !== null && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-amber-600">
                        <Star size={10} className="fill-amber-500 text-amber-500" /> {ficha.notaMedia.toFixed(1)}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3">
                    {ficha.telefoneFormatado && <span>{ficha.telefoneFormatado}</span>}
                    {ficha.email && <span className="truncate">{ficha.email}</span>}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    {ficha.noites} noite(s) · {formatCurrency(ficha.totalGasto)}
                    {ficha.ultima && ` · última entrada ${formatDay(ficha.ultima + "T00:00:00Z")}`}
                    {ficha.cancelamentos > 0 && ` · ${ficha.cancelamentos} cancelamento(s)`}
                  </p>
                  {ficha.restrito && ficha.motivoRestricao && (
                    <p className="mt-1 text-[11px] text-rose-700 inline-flex items-start gap-1">
                      <AlertTriangle size={11} className="mt-0.5 flex-shrink-0" /> {ficha.motivoRestricao}
                    </p>
                  )}
                </div>
              </div>
            </motion.button>
          ))}
        </div>
      )}

      {aberta && (
        <FichaAberta
          ficha={aberta}
          isAdmin={isAdmin}
          onFechar={() => setAberta(null)}
          onMudou={async () => { setAberta(null); await carregar(); }}
        />
      )}
    </div>
  );
}

function FichaAberta({ ficha, isAdmin, onFechar, onMudou }: {
  ficha: Ficha; isAdmin: boolean; onFechar: () => void; onMudou: () => Promise<void>;
}) {
  const [motivo, setMotivo] = useState(ficha.motivoRestricao ?? "");
  const [observacoes, setObservacoes] = useState(ficha.observacoes ?? "");
  const [mensagem, setMensagem] = useState("");
  const [salvando, setSalvando] = useState("");

  async function salvar(corpo: Record<string, unknown>, rotulo: string, sucesso: string) {
    setSalvando(rotulo);
    try {
      const res = await apiRequest(`/api/guests/${encodeURIComponent(ficha.chave)}`, {
        method: "PATCH", body: JSON.stringify(corpo),
      });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      toast.success(sucesso);
      await onMudou();
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Não foi possível salvar");
    } finally {
      setSalvando("");
    }
  }

  async function enviar() {
    if (!mensagem.trim()) return;
    setSalvando("mensagem");
    try {
      const res = await apiRequest("/api/guests/message", {
        method: "POST", body: JSON.stringify({ chave: ficha.chave, texto: mensagem }),
      });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      toast.success(dados.simulado
        ? "Mensagem montada, mas o WhatsApp não está configurado — nada foi enviado."
        : `Mensagem enviada para ${dados.para}.`);
      setMensagem("");
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Não foi possível enviar");
    } finally {
      setSalvando("");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onFechar}>
      <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} onClick={e => e.stopPropagation()}
        className="w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl p-5 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">{ficha.nome}</h2>
            <p className="text-xs text-slate-500">
              {ficha.telefoneFormatado ?? "sem telefone"}
              {ficha.email && ` · ${ficha.email}`}
              {ficha.documento && ` · ${ficha.documento}`}
            </p>
          </div>
          <button onClick={onFechar} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
        </div>

        <div className="grid grid-cols-3 gap-2 mb-4">
          <Numero rotulo="Estadias" valor={String(ficha.estadias)} />
          <Numero rotulo="Noites" valor={String(ficha.noites)} />
          <Numero rotulo="Total gasto" valor={formatCurrency(ficha.totalGasto)} />
        </div>

        {/* Restrição */}
        <div className={cn("rounded-2xl px-3 py-3 mb-4", ficha.restrito ? "bg-rose-50 border border-rose-200" : "bg-slate-50")}>
          <p className={cn("text-xs font-semibold uppercase", ficha.restrito ? "text-rose-800" : "text-slate-500")}>
            {ficha.restrito ? "Hóspede restrito" : "Restrição"}
          </p>
          {!isAdmin ? (
            <p className="text-sm text-slate-600 mt-1">
              {ficha.restrito ? ficha.motivoRestricao : "Sem restrição."}
              <span className="block text-[11px] text-slate-400 mt-0.5">Só o administrador marca ou libera.</span>
            </p>
          ) : ficha.restrito ? (
            <>
              <p className="text-sm text-rose-900 mt-1">{ficha.motivoRestricao}</p>
              <button onClick={() => salvar({ restrito: false }, "liberar", "Restrição retirada.")}
                disabled={!!salvando}
                className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-60">
                {salvando === "liberar" ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
                Liberar este hóspede
              </button>
            </>
          ) : (
            <>
              <input value={motivo} onChange={e => setMotivo(e.target.value)} maxLength={500}
                placeholder="O que aconteceu? (fica registrado)"
                className="input-base mt-1.5 py-2 text-sm" />
              <button onClick={() => salvar({ restrito: true, motivo }, "restringir", "Hóspede marcado como restrito.")}
                disabled={!!salvando || !motivo.trim()}
                className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50">
                {salvando === "restringir" ? <Loader2 size={12} className="animate-spin" /> : <Ban size={12} />}
                Marcar como restrito
              </button>
              <p className="text-[11px] text-slate-400 mt-1.5">
                A marca aparece ao lançar uma reserva para esta pessoa e impede o fechamento pelo site.
                Pelo painel, quem atende pode confirmar e receber de novo.
              </p>
            </>
          )}
        </div>

        {/* Observações */}
        {isAdmin && (
          <div className="mb-4">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Observações sobre o hóspede</span>
              <textarea value={observacoes} onChange={e => setObservacoes(e.target.value)} maxLength={2000} rows={3}
                placeholder="O que vale a próxima pessoa que atender saber"
                className="input-base mt-1 py-2 text-sm resize-y" />
            </label>
            <button onClick={() => salvar({ observacoes }, "obs", "Observações salvas.")}
              disabled={!!salvando || observacoes === (ficha.observacoes ?? "")}
              className="mt-2 btn-primary py-1.5 px-3 text-xs disabled:opacity-50">
              {salvando === "obs" ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
              Salvar observações
            </button>
          </div>
        )}
        {!isAdmin && ficha.observacoes && (
          <div className="rounded-2xl bg-slate-50 px-3 py-2 mb-4">
            <p className="text-xs font-semibold text-slate-500 uppercase">Observações</p>
            <p className="text-sm text-slate-700 whitespace-pre-wrap">{ficha.observacoes}</p>
          </div>
        )}

        {/* Mensagem manual */}
        <div className="mb-4">
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Mandar mensagem no WhatsApp</span>
            <textarea value={mensagem} onChange={e => setMensagem(e.target.value)} maxLength={3000} rows={3}
              placeholder={`Olá, ${ficha.nome.split(" ")[0]}! Aqui é da Reservas Ita…`}
              className="input-base mt-1 py-2 text-sm resize-y" />
          </label>
          <button onClick={enviar} disabled={!!salvando || !mensagem.trim() || !ficha.telefone}
            title={ficha.telefone ? undefined : "Este hóspede não tem telefone cadastrado"}
            className="mt-2 btn-primary py-1.5 px-3 text-xs disabled:opacity-50">
            {salvando === "mensagem" ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
            Enviar
          </button>
          <p className="text-[11px] text-slate-400 mt-1">O texto enviado fica registrado na auditoria.</p>
        </div>

        {/* Histórico */}
        <div>
          <p className="text-xs font-semibold text-slate-400 uppercase mb-1">Estadias</p>
          {ficha.reservas.length === 0 ? (
            <p className="py-2 text-sm text-slate-400">Nenhuma reserva.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {ficha.reservas.map(reserva => (
                <Link key={reserva.id} href={`/reservations/${reserva.id}`}
                  className="py-2 flex items-center gap-2 hover:bg-slate-50 rounded-lg px-1">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-slate-800 truncate">{reserva.imovel}</p>
                    <p className="text-[11px] text-slate-400">
                      {formatDay(reserva.checkIn)}–{formatDay(reserva.checkOut)} · {reserva.nights} diária(s) · {reserva.code}
                      {["CANCELLED", "CANCELED"].includes(reserva.status) && " · cancelada"}
                    </p>
                  </div>
                  {reserva.reviewRating ? (
                    <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-amber-600">
                      <Star size={10} className="fill-amber-500 text-amber-500" /> {reserva.reviewRating}
                    </span>
                  ) : null}
                  <span className="text-sm font-semibold text-slate-700">{formatCurrency(reserva.totalAmount)}</span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </motion.div>
    </div>
  );
}

function Numero({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="rounded-2xl bg-slate-50 px-3 py-2">
      <p className="text-[10px] uppercase tracking-wide text-slate-400">{rotulo}</p>
      <p className="font-bold text-sm text-slate-800">{valor}</p>
    </div>
  );
}

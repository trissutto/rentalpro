"use client";

/**
 * Extrato do proprietário, por período.
 *
 * Existia só o relatório mensal por e-mail: se o proprietário perguntasse
 * "quanto foi o meu mês?", não havia o que mostrar na hora.
 *
 * A tela não fecha a conta sozinha. Mostra o que aconteceu — reservas do
 * período, o que a casa retém, as despesas lançadas no imóvel — e, quando o
 * devido pelas reservas não bate com o repasse lançado no razão, mostra os dois
 * números e a diferença, em vez de escolher um.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { ArrowUpRight, CalendarDays, Download, Home, Printer, Receipt, AlertTriangle } from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest, useAuthStore } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDate, formatDay } from "@/lib/utils";

interface Proprietario { id: string; name: string; email: string; phone?: string | null }

interface ReservaExtrato {
  id: string; code: string; guestName: string; checkIn: string; checkOut: string; nights: number;
  totalAmount: number; cleaningFee: number; commission: number; ownerAmount: number;
  paymentStatus: string; source: string; hospedePagou: number; hospedeFalta: number;
  property: { id: string; name: string };
}

interface DespesaExtrato {
  id: string; category: string; description: string; amount: number;
  dueDate: string | null; isPaid: boolean; paidAt: string | null;
  property: { id: string; name: string } | null;
}

interface RepasseExtrato {
  id: string; description: string; amount: number; dueDate: string | null;
  isPaid: boolean; paidAt: string | null; receiptUrl: string | null;
  reservation: { id: string; code: string } | null;
  property: { id: string; name: string } | null;
}

interface Extrato {
  proprietario: Proprietario;
  periodo: { de: string; ate: string; criterio: string };
  imoveis: { id: string; name: string; city: string; active: boolean; commissionRate: number }[];
  reservas: ReservaExtrato[];
  despesas: DespesaExtrato[];
  repasses: RepasseExtrato[];
  totais: {
    reservas: number; bruto: number; limpeza: number; comissao: number;
    devidoAoProprietario: number; recebidoDosHospedes: number; despesas: number;
    repasseAberto: number; repassePago: number;
  };
  divergencia: number;
}

const CATEGORIA: Record<string, string> = {
  MAINTENANCE: "Manutenção",
  SUPPLIES: "Suprimentos",
  CLEANING_COST: "Limpeza",
  INSURANCE: "Seguro",
  UTILITIES: "Contas de consumo",
  CONDO: "Condomínio",
  OTHER: "Outros",
};

/** Primeiro e último dia do mês de uma data, como "AAAA-MM-DD". */
function mesDe(referencia: Date) {
  const inicio = new Date(referencia.getFullYear(), referencia.getMonth(), 1);
  const fim = new Date(referencia.getFullYear(), referencia.getMonth() + 1, 0);
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { de: iso(inicio), ate: iso(fim) };
}

export default function ExtratoPage() {
  const { user } = useAuthStore();
  const souProprietario = user?.role === "OWNER";

  const inicial = mesDe(new Date());
  const [de, setDe] = useState(inicial.de);
  const [ate, setAte] = useState(inicial.ate);
  const [proprietarioId, setProprietarioId] = useState("");
  const [proprietarios, setProprietarios] = useState<Proprietario[]>([]);
  const [extrato, setExtrato] = useState<Extrato | null>(null);
  const [carregando, setCarregando] = useState(false);

  useEffect(() => {
    if (souProprietario) return;
    apiRequest("/api/auth/users?role=OWNER")
      .then(res => res.json())
      .then(dados => {
        const lista = dados.users ?? [];
        setProprietarios(lista);
        if (lista.length && !proprietarioId) setProprietarioId(lista[0].id);
      })
      .catch(() => { /* a tela diz o que falta abaixo */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [souProprietario]);

  const carregar = useCallback(async () => {
    if (!souProprietario && !proprietarioId) return;
    setCarregando(true);
    try {
      const params = new URLSearchParams({ de, ate });
      if (!souProprietario) params.set("proprietario", proprietarioId);
      const res = await apiRequest(`/api/owners/statement?${params}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setExtrato(dados);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar o extrato");
    } finally {
      setCarregando(false);
    }
  }, [de, ate, proprietarioId, souProprietario]);

  useEffect(() => { carregar(); }, [carregar]);

  function mudarMes(passos: number) {
    const base = new Date(de + "T12:00:00");
    base.setMonth(base.getMonth() + passos);
    const novo = mesDe(base);
    setDe(novo.de);
    setAte(novo.ate);
  }

  const t = extrato?.totais;

  return (
    <div className="max-w-5xl mx-auto pb-16 print:max-w-none">
      <div className="flex items-start justify-between gap-3 mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Extrato do proprietário</h1>
          <p className="text-sm text-slate-400">{extrato?.periodo.criterio ?? "Reservas pelo check-out no período."}</p>
        </div>
        <div className="flex gap-2 print:hidden">
          <button onClick={() => window.print()} className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">
            <Printer size={13} /> Imprimir
          </button>
          {!souProprietario && (
            <Link href="/repasses" className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">
              <Receipt size={13} /> Repasses
            </Link>
          )}
        </div>
      </div>

      {/* Período e proprietário */}
      <div className="card mb-4 flex flex-wrap items-end gap-3 print:hidden">
        {!souProprietario && (
          <label className="flex-1 min-w-[200px]">
            <span className="text-xs font-medium text-slate-600">Proprietário</span>
            <select value={proprietarioId} onChange={e => setProprietarioId(e.target.value)} className="input-base mt-1 py-2 text-sm">
              {proprietarios.length === 0 && <option value="">Nenhum proprietário cadastrado</option>}
              {proprietarios.map(dono => <option key={dono.id} value={dono.id}>{dono.name}</option>)}
            </select>
          </label>
        )}
        <label>
          <span className="text-xs font-medium text-slate-600">De</span>
          <input type="date" value={de} onChange={e => setDe(e.target.value)} className="input-base mt-1 py-2 text-sm" />
        </label>
        <label>
          <span className="text-xs font-medium text-slate-600">Até</span>
          <input type="date" value={ate} onChange={e => setAte(e.target.value)} className="input-base mt-1 py-2 text-sm" />
        </label>
        <div className="flex gap-1">
          <button onClick={() => mudarMes(-1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">← mês</button>
          <button onClick={() => mudarMes(1)} className="rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200">mês →</button>
        </div>
      </div>

      {carregando ? (
        <div className="space-y-3">{[...Array(3)].map((_, i) => <div key={i} className="skeleton h-24 rounded-2xl" />)}</div>
      ) : !extrato ? (
        <div className="card text-center py-10 text-sm text-slate-400">
          {souProprietario ? "Nada no período." : "Escolha um proprietário."}
        </div>
      ) : (
        <>
          {/* Identificação */}
          <div className="card mb-4">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="text-lg font-bold text-slate-900">{extrato.proprietario.name}</p>
                <p className="text-xs text-slate-400">{extrato.proprietario.email}</p>
              </div>
              <p className="text-xs text-slate-500 inline-flex items-center gap-1">
                <CalendarDays size={12} />
                {formatDate(extrato.periodo.de)} a {formatDate(extrato.periodo.ate)}
              </p>
            </div>
            {extrato.imoveis.length > 0 && (
              <p className="mt-2 text-xs text-slate-500">
                <Home size={11} className="inline mb-0.5 mr-1" />
                {extrato.imoveis.map(imovel => imovel.name + (imovel.active ? "" : " (arquivado)")).join(" · ")}
              </p>
            )}
          </div>

          {/* Totais */}
          {t && (
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
              <Total rotulo="Reservas no período" valor={t.reservas} cru />
              <Total rotulo="Bruto das reservas" valor={t.bruto} />
              <Total rotulo="Retido pela casa" valor={t.comissao} dica="comissão da administradora" />
              <Total rotulo="Devido ao proprietário" valor={t.devidoAoProprietario} destaque />
              <Total rotulo="Recebido dos hóspedes" valor={t.recebidoDosHospedes}
                dica={t.recebidoDosHospedes < t.bruto ? "menos que o bruto" : "tudo recebido"} />
              <Total rotulo="Taxas de limpeza" valor={t.limpeza} dica="cobradas do hóspede" />
              <Total rotulo="Despesas do imóvel" valor={t.despesas} />
              <Total rotulo="Repasse em aberto" valor={t.repasseAberto} alerta={t.repasseAberto > 0} />
            </div>
          )}

          {/* Divergência: dois números que deviam bater */}
          {t && Math.abs(extrato.divergencia) > 0.01 && (
            <div className="card mb-4 border-amber-200 bg-amber-50">
              <p className="text-sm font-semibold text-amber-900 inline-flex items-center gap-1.5">
                <AlertTriangle size={14} /> Dois números que deviam bater não batem
              </p>
              <p className="text-xs text-amber-800 mt-1">
                As reservas do período somam <strong>{formatCurrency(t.devidoAoProprietario)}</strong> devidos ao
                proprietário, mas os repasses lançados no razão somam{" "}
                <strong>{formatCurrency(t.repasseAberto + t.repassePago)}</strong> — uma diferença de{" "}
                <strong>{formatCurrency(Math.abs(extrato.divergencia))}</strong>.
              </p>
              <p className="text-[11px] text-amber-700 mt-1">
                Costuma ser reserva alterada depois de lançada, ou repasse lançado fora do período do check-out.
                O extrato mostra os dois em vez de escolher um.
              </p>
            </div>
          )}

          {/* Reservas */}
          <Secao titulo="Reservas" vazio="Nenhuma reserva com check-out no período.">
            {extrato.reservas.map((reserva, i) => (
              <motion.div key={reserva.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(i, 8) * 0.02 }}
                className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="flex-1 min-w-[180px]">
                  <Link href={`/reservations/${reserva.id}`} className="text-sm font-medium text-slate-800 hover:text-blue-600">
                    {reserva.guestName}
                  </Link>
                  <p className="text-[11px] text-slate-400">
                    {reserva.code} · {reserva.property.name} · {formatDay(reserva.checkIn)}–{formatDay(reserva.checkOut)} · {reserva.nights} diária(s)
                  </p>
                </div>
                <Mini rotulo="Bruto" valor={reserva.totalAmount} />
                <Mini rotulo="Limpeza" valor={reserva.cleaningFee} />
                <Mini rotulo="Casa" valor={reserva.commission} />
                <Mini rotulo="Proprietário" valor={reserva.ownerAmount} forte />
                {reserva.hospedeFalta > 0 && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-700">
                    falta {formatCurrency(reserva.hospedeFalta)}
                  </span>
                )}
              </motion.div>
            ))}
          </Secao>

          {/* Repasses */}
          <Secao titulo="Repasses lançados" vazio="Nenhum repasse lançado no período.">
            {extrato.repasses.map(repasse => (
              <div key={repasse.id} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="flex-1 min-w-[180px]">
                  <p className="text-sm text-slate-800 truncate">{repasse.description}</p>
                  <p className="text-[11px] text-slate-400">
                    {repasse.property?.name}
                    {repasse.reservation && ` · ${repasse.reservation.code}`}
                    {repasse.dueDate && ` · vence ${formatDate(repasse.dueDate)}`}
                  </p>
                </div>
                <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold",
                  repasse.isPaid ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600")}>
                  {repasse.isPaid ? `pago em ${repasse.paidAt ? formatDate(repasse.paidAt) : "—"}` : "em aberto"}
                </span>
                {repasse.receiptUrl && (
                  <a href={repasse.receiptUrl} className="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-1">
                    <Download size={11} /> Comprovante
                  </a>
                )}
                <p className="text-sm font-bold text-slate-800">{formatCurrency(repasse.amount)}</p>
              </div>
            ))}
          </Secao>

          {/* Despesas */}
          <Secao titulo="Despesas do imóvel" vazio="Nenhuma despesa lançada no período.">
            {extrato.despesas.map(despesa => (
              <div key={despesa.id} className="py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <div className="flex-1 min-w-[180px]">
                  <p className="text-sm text-slate-800 truncate">{despesa.description}</p>
                  <p className="text-[11px] text-slate-400">
                    {CATEGORIA[despesa.category] ?? despesa.category}
                    {despesa.property && ` · ${despesa.property.name}`}
                    {despesa.dueDate && ` · vence ${formatDate(despesa.dueDate)}`}
                  </p>
                </div>
                <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-semibold",
                  despesa.isPaid ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700")}>
                  {despesa.isPaid ? "paga" : "em aberto"}
                </span>
                <p className="text-sm font-bold text-slate-800">{formatCurrency(despesa.amount)}</p>
              </div>
            ))}
          </Secao>

          {!souProprietario && (
            <Link href="/repasses" className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:underline print:hidden">
              Acertar os repasses deste proprietário <ArrowUpRight size={12} />
            </Link>
          )}
        </>
      )}
    </div>
  );
}

function Total({ rotulo, valor, dica, destaque, alerta, cru }: {
  rotulo: string; valor: number; dica?: string; destaque?: boolean; alerta?: boolean; cru?: boolean;
}) {
  return (
    <div className={cn("rounded-2xl border px-3 py-2.5",
      destaque ? "border-emerald-200 bg-emerald-50" : alerta ? "border-amber-200 bg-amber-50" : "border-slate-100 bg-white")}>
      <p className="text-[10px] uppercase tracking-wide text-slate-400">{rotulo}</p>
      <p className={cn("font-bold text-base",
        destaque ? "text-emerald-700" : alerta ? "text-amber-700" : "text-slate-800")}>
        {cru ? valor : formatCurrency(valor)}
      </p>
      {dica && <p className="text-[10px] text-slate-400">{dica}</p>}
    </div>
  );
}

function Mini({ rotulo, valor, forte }: { rotulo: string; valor: number; forte?: boolean }) {
  return (
    <span className="text-right">
      <span className="block text-[9px] uppercase tracking-wide text-slate-400">{rotulo}</span>
      <span className={cn("block text-xs", forte ? "font-bold text-slate-900" : "text-slate-600")}>
        {formatCurrency(valor)}
      </span>
    </span>
  );
}

function Secao({ titulo, vazio, children }: { titulo: string; vazio: string; children: React.ReactNode }) {
  const vazia = !children || (Array.isArray(children) && children.length === 0);
  return (
    <div className="card mb-4">
      <p className="text-xs font-semibold text-slate-400 uppercase mb-1">{titulo}</p>
      {vazia ? <p className="py-3 text-sm text-slate-400">{vazio}</p> : <div className="divide-y divide-slate-100">{children}</div>}
    </div>
  );
}

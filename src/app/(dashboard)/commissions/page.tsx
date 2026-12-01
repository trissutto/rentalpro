"use client";

/**
 * Comissões dos colaboradores.
 *
 * Responde, numa tela só: quem alugou, quanto é a comissão, se o hóspede já
 * pagou, se o colaborador já recebeu e onde está o comprovante do repasse.
 * A aba "Sem colaborador" existe para organizar o que ficou para trás.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  BadgeDollarSign, CalendarDays, CheckCircle2, Clock, FileWarning, Loader2,
  Paperclip, Search, UserCheck, Users, X, Download, AlertTriangle, FileText, Zap,
} from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest, useAuthStore } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDate, formatDay } from "@/lib/utils";

type Status = "NONE" | "FORECAST" | "PAYABLE" | "PAID" | "VOID";

interface CommissionItem {
  reservationId: string;
  code: string;
  guestName: string;
  property: { id: string; name: string };
  checkIn: string;
  checkOut: string;
  nights: number;
  reservationStatus: string;
  paymentStatus: string;
  totalAmount: number;
  cleaningFee: number;
  commissionBase: number;
  guestPaid: number;
  guestBalance: number;
  nextInstallment: { seq: number; label: string; amount: number; dueDate: string; overdue: boolean; daysUntilDue: number } | null;
  collaborator: { id: string; name: string } | null;
  rate: number;
  amount: number;
  status: Status;
  transactionId: string | null;
  commissionPaidAt: string | null;
  receiptUrl: string | null;
}

interface Bucket { count: number; amount: number }
interface Panel {
  items: CommissionItem[];
  summary: { forecast: Bucket; payable: Bucket; paid: Bucket; void: Bucket; missingReceipt: Bucket };
  collaborators: { id: string; name: string; reservations: number; volume: number; forecast: number; payable: number; paid: number }[];
  scope: { role: string; collaboratorId: string | null; unassigned: boolean };
}

interface TeamMember { id: string; name: string; role: string; commissionRate?: number }

const STATUS_STYLE: Record<Status, { label: string; className: string }> = {
  NONE: { label: "Sem colaborador", className: "bg-slate-100 text-slate-600" },
  FORECAST: { label: "Prevista", className: "bg-amber-100 text-amber-700" },
  PAYABLE: { label: "A pagar", className: "bg-blue-100 text-blue-700" },
  PAID: { label: "Paga", className: "bg-emerald-100 text-emerald-700" },
  VOID: { label: "Cancelada", className: "bg-slate-100 text-slate-400 line-through" },
};

const METHODS = ["PIX", "Transferência", "Dinheiro", "Desconto em acerto", "Outro"];

export default function CommissionsPage() {
  const { user } = useAuthStore();
  const isAdmin = user?.role === "ADMIN";

  const [panel, setPanel] = useState<Panel | null>(null);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<"assigned" | "unassigned">("assigned");
  const [collaboratorId, setCollaboratorId] = useState("all");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [payOpen, setPayOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (tab === "unassigned") params.set("unassigned", "1");
      else {
        params.set("collaboratorId", collaboratorId);
        if (status) params.set("status", status);
      }
      const res = await apiRequest(`/api/commissions?${params}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setPanel(data);
      setSelected([]);
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Erro ao carregar comissões");
    } finally {
      setLoading(false);
    }
  }, [tab, collaboratorId, status]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!isAdmin) return;
    apiRequest("/api/auth/users").then(r => r.json()).then(d => setTeam((d.users ?? []).filter((u: TeamMember) => u.role !== "OWNER"))).catch(() => {});
  }, [isAdmin]);

  const items = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return panel?.items ?? [];
    return (panel?.items ?? []).filter(item =>
      item.code.toLowerCase().includes(term) ||
      item.guestName.toLowerCase().includes(term) ||
      item.property.name.toLowerCase().includes(term) ||
      (item.collaborator?.name.toLowerCase().includes(term) ?? false));
  }, [panel, search]);

  // Marcadas: a pagar (baixa normal) e prevista (adiantamento). As duas vão
  // na mesma chamada — o servidor decide uma por uma o que é cada coisa.
  const payableSelected = useMemo(
    () => items.filter(item => selected.includes(item.reservationId) && ["PAYABLE", "FORECAST"].includes(item.status)),
    [items, selected]);
  const adiantaveis = payableSelected.filter(item => item.status === "FORECAST");
  const selectedTotal = payableSelected.reduce((sum, item) => sum + item.amount, 0);
  const semColaboradorSelecionadas = useMemo(
    () => items.filter(item => selected.includes(item.reservationId) && !item.collaborator),
    [items, selected]);

  async function assign(reservationId: string, nextCollaboratorId: string) {
    setBusy(true);
    try {
      const res = await apiRequest(`/api/reservations/${reservationId}`, {
        method: "PATCH", body: JSON.stringify({ collaboratorId: nextCollaboratorId || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success("Colaborador definido");
      await load();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Erro ao definir colaborador");
    } finally {
      setBusy(false);
    }
  }

  /**
   * Atribuição em lote (o mutirão da aba "Sem colaborador").
   *
   * A taxa é lida do cadastro no servidor e congelada em cada reserva, como
   * acontece quando a reserva nasce. Reserva cuja comissão já foi paga volta
   * recusada, com o motivo — não se troca o nome de quem recebeu dinheiro.
   */
  async function atribuirEmLote(nextCollaboratorId: string) {
    const ids = semColaboradorSelecionadas.map(item => item.reservationId);
    if (!ids.length) return;
    setBusy(true);
    try {
      const res = await apiRequest("/api/commissions/assign", {
        method: "POST", body: JSON.stringify({ reservationIds: ids, collaboratorId: nextCollaboratorId || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      if (data.aviso) toast(data.aviso, { icon: "⚠️", duration: 7000 });
      if (data.recusadas?.length) {
        toast.error(`Não deu em ${data.recusadas.length}: ${data.recusadas.map((r: { code: string; motivo: string }) => r.code + " (" + r.motivo + ")").join("; ")}`, { duration: 9000 });
      }
      if (data.aplicadas?.length) {
        toast.success(`${data.aplicadas.length} reserva(s) atribuída(s) — ${formatCurrency(data.total)} em comissão`);
      }
      setSelected([]);
      await load();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Erro ao atribuir em lote");
    } finally {
      setBusy(false);
    }
  }

  async function uploadReceipt(transactionId: string, file: File) {
    const form = new FormData();
    form.append("file", file);
    const token = typeof window === "undefined" ? null : localStorage.getItem("token");
    const res = await fetch(`/api/financial/${transactionId}/receipt`, {
      method: "POST", body: form, cache: "no-store",
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? "Falha ao arquivar o comprovante");
    return data.receiptUrl as string;
  }

  async function onReceiptPicked(item: CommissionItem, file: File | undefined) {
    if (!file || !item.transactionId) return;
    setBusy(true);
    try {
      await uploadReceipt(item.transactionId, file);
      toast.success("Comprovante arquivado");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Erro ao arquivar");
    } finally {
      setBusy(false);
    }
  }

  const summary = panel?.summary;

  return (
    <div className="max-w-5xl mx-auto pb-16">
      <div className="flex items-center justify-between mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Comissões</h1>
          <p className="text-sm text-slate-400">
            Quem alugou, quanto rende e se já recebeu
            {!isAdmin && <> — você está vendo apenas as suas</>}
          </p>
        </div>
        {isAdmin && payableSelected.length > 0 && (
          <button onClick={() => setPayOpen(true)} className="btn-primary py-2 px-4 text-sm">
            <BadgeDollarSign size={16} /> Pagar {payableSelected.length} ({formatCurrency(selectedTotal)})
          </button>
        )}
      </div>

      {/* Resumo */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <SummaryCard icon={Clock} tone="amber" label="Prevista" hint="hóspede ainda pagando"
          value={summary?.forecast.amount ?? 0} count={summary?.forecast.count ?? 0} />
        <SummaryCard icon={BadgeDollarSign} tone="blue" label="A pagar" hint="hóspede pagou 100%"
          value={summary?.payable.amount ?? 0} count={summary?.payable.count ?? 0} />
        <SummaryCard icon={CheckCircle2} tone="emerald" label="Paga" hint="colaborador recebeu"
          value={summary?.paid.amount ?? 0} count={summary?.paid.count ?? 0} />
        <SummaryCard icon={FileWarning} tone="rose" label="Sem comprovante" hint="paga e sem arquivo"
          value={summary?.missingReceipt.amount ?? 0} count={summary?.missingReceipt.count ?? 0} />
      </div>

      {/* Fechamento por colaborador */}
      {tab === "assigned" && (panel?.collaborators.length ?? 0) > 0 && (
        <div className="card mb-5">
          <div className="flex items-center gap-2 mb-3">
            <Users size={16} className="text-slate-400" />
            <h2 className="font-semibold text-slate-800 text-sm">Fechamento por colaborador</h2>
          </div>
          <div className="space-y-2">
            {panel!.collaborators.map(row => (
              <div key={row.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-slate-50 px-3 py-2">
                <button
                  onClick={() => setCollaboratorId(current => current === row.id ? "all" : row.id)}
                  className={cn("text-sm font-semibold text-left flex-1 min-w-[140px]",
                    collaboratorId === row.id ? "text-blue-600" : "text-slate-800 hover:text-blue-600")}
                >
                  {row.name}
                  <span className="ml-2 text-[11px] font-normal text-slate-400">
                    {row.reservations} reserva(s) · {formatCurrency(row.volume)} locado
                  </span>
                </button>
                <Figure label="Prevista" value={row.forecast} className="text-amber-600" />
                <Figure label="A pagar" value={row.payable} className="text-blue-600" />
                <Figure label="Paga" value={row.paid} className="text-emerald-600" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Filtros */}
      <div className="card mb-4 space-y-3">
        <div className="flex gap-2">
          <TabButton active={tab === "assigned"} onClick={() => setTab("assigned")} icon={UserCheck} label="Com colaborador" />
          <TabButton active={tab === "unassigned"} onClick={() => setTab("unassigned")} icon={AlertTriangle} label="Sem colaborador" />
        </div>
        <div className="flex flex-wrap gap-2">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Código, hóspede, imóvel ou colaborador"
              className="input-base pl-9 py-2 text-sm w-full" />
          </div>
          {tab === "assigned" && isAdmin && (
            <select value={collaboratorId} onChange={e => setCollaboratorId(e.target.value)} className="input-base py-2 text-sm w-auto">
              <option value="all">Todos os colaboradores</option>
              {team.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
          )}
          {tab === "assigned" && (
            <select value={status} onChange={e => setStatus(e.target.value)} className="input-base py-2 text-sm w-auto">
              <option value="">Todas as situações</option>
              <option value="FORECAST">Prevista</option>
              <option value="PAYABLE">A pagar</option>
              <option value="PAID">Paga</option>
              <option value="VOID">Cancelada</option>
            </select>
          )}
        </div>
      </div>

      {/* Ação em lote */}
      {isAdmin && selected.length > 0 && (
        <div className="card mb-4 border-blue-200 bg-blue-50/60">
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm font-semibold text-slate-800">
              {selected.length} reserva(s) marcada(s)
            </p>

            {semColaboradorSelecionadas.length > 0 && (
              <div className="flex items-center gap-2">
                <Users size={14} className="text-slate-500" />
                <select
                  defaultValue=""
                  disabled={busy}
                  onChange={e => e.target.value && atribuirEmLote(e.target.value)}
                  className="input-base py-1.5 text-xs w-auto"
                  aria-label="Atribuir colaborador às marcadas"
                >
                  <option value="">Atribuir {semColaboradorSelecionadas.length} a…</option>
                  {team.map(member => (
                    <option key={member.id} value={member.id}>
                      {member.name}{member.commissionRate ? ` (${member.commissionRate}%)` : " (sem taxa — sai R$ 0,00)"}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {payableSelected.length > 0 && (
              <button onClick={() => setPayOpen(true)} disabled={busy} className="btn-primary py-2 px-4 text-sm disabled:opacity-60">
                {adiantaveis.length > 0 ? <Zap size={14} /> : <CheckCircle2 size={14} />}
                Pagar {formatCurrency(selectedTotal)}
                {adiantaveis.length > 0 && ` (${adiantaveis.length} adiantada${adiantaveis.length > 1 ? "s" : ""})`}
              </button>
            )}

            <button onClick={() => setSelected([])} className="text-xs font-medium text-slate-500 hover:underline">
              Limpar seleção
            </button>
          </div>
        </div>
      )}

      {/* Lista */}
      {loading ? (
        <div className="space-y-3">{[...Array(4)].map((_, i) => <div key={i} className="skeleton h-28 rounded-2xl" />)}</div>
      ) : items.length === 0 ? (
        <div className="card text-center py-10 text-sm text-slate-400">
          {tab === "unassigned" ? "Toda reserva já tem colaborador responsável." : "Nenhuma comissão nesse filtro."}
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item, index) => (
            <motion.div key={item.reservationId} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}
              transition={{ delay: Math.min(index, 8) * 0.03 }} className="card">
              <div className="flex items-start gap-3">
                {isAdmin && (["PAYABLE", "FORECAST"].includes(item.status) || !item.collaborator) && (
                  <input type="checkbox" className="mt-1 h-4 w-4 accent-blue-600"
                    checked={selected.includes(item.reservationId)}
                    onChange={e => setSelected(prev => e.target.checked
                      ? [...prev, item.reservationId]
                      : prev.filter(id => id !== item.reservationId))} />
                )}
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/reservations/${item.reservationId}`} className="font-semibold text-slate-900 hover:text-blue-600">
                      {item.guestName}
                    </Link>
                    <span className="text-[11px] font-mono text-slate-400">{item.code}</span>
                    <span className={cn("text-[11px] font-semibold px-2 py-0.5 rounded-full", STATUS_STYLE[item.status].className)}>
                      {STATUS_STYLE[item.status].label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-3">
                    <span>{item.property.name}</span>
                    <span className="inline-flex items-center gap-1">
                      <CalendarDays size={11} /> {formatDay(item.checkIn)} – {formatDay(item.checkOut)}
                    </span>
                    {item.collaborator && <span className="inline-flex items-center gap-1 text-slate-600 font-medium">
                      <UserCheck size={11} /> {item.collaborator.name}
                    </span>}
                  </p>

                  <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                    <Cell label="Total da reserva" value={formatCurrency(item.totalAmount)} />
                    <Cell label="Hóspede pagou" value={formatCurrency(item.guestPaid)}
                      tone={item.guestBalance > 0 ? "warn" : "ok"}
                      hint={item.guestBalance > 0 ? `faltam ${formatCurrency(item.guestBalance)}` : "quitado"} />
                    <Cell label={`Base (− limpeza ${formatCurrency(item.cleaningFee)})`} value={formatCurrency(item.commissionBase)} />
                    <Cell label={`Comissão (${item.rate}%)`} value={formatCurrency(item.amount)} strong />
                  </div>

                  {item.nextInstallment && item.guestBalance > 0 && (
                    <p className={cn("mt-2 text-[11px]", item.nextInstallment.overdue ? "text-rose-600 font-medium" : "text-slate-500")}>
                      Próxima parcela: {item.nextInstallment.label} · {formatCurrency(item.nextInstallment.amount)} ·
                      {" "}{formatDate(item.nextInstallment.dueDate + "T12:00:00")}
                      {item.nextInstallment.overdue && " (em atraso)"}
                    </p>
                  )}

                  {/* Ações */}
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {tab === "unassigned" && isAdmin && (
                      <select defaultValue="" disabled={busy}
                        onChange={e => e.target.value && assign(item.reservationId, e.target.value)}
                        className="input-base py-1.5 text-xs w-auto">
                        <option value="">Definir quem alugou…</option>
                        {team.map(member => (
                          <option key={member.id} value={member.id}>
                            {member.name}{member.commissionRate ? ` (${member.commissionRate}%)` : " (sem taxa)"}
                          </option>
                        ))}
                      </select>
                    )}
                    {item.status === "PAID" && (
                      <span className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
                        <CheckCircle2 size={12} />
                        Recebeu em {item.commissionPaidAt ? formatDate(item.commissionPaidAt) : "—"}
                      </span>
                    )}
                    {item.receiptUrl ? (
                      <a href={item.receiptUrl} className="text-[11px] text-blue-600 hover:underline inline-flex items-center gap-1">
                        <Download size={12} /> Comprovante
                      </a>
                    ) : item.status === "PAID" && isAdmin && item.transactionId ? (
                      <label className="text-[11px] text-rose-600 hover:underline inline-flex items-center gap-1 cursor-pointer">
                        <Paperclip size={12} /> Anexar comprovante
                        <input type="file" className="hidden" accept=".jpg,.jpeg,.png,.webp,.pdf,.heic,.heif"
                          onChange={e => onReceiptPicked(item, e.target.files?.[0])} />
                      </label>
                    ) : null}
                    {item.status === "PAID" && (
                      <a href={`/api/commissions/receipt/${item.reservationId}`} target="_blank" rel="noreferrer"
                        className="text-[11px] text-slate-600 hover:underline inline-flex items-center gap-1">
                        <FileText size={12} /> Recibo em PDF
                      </a>
                    )}
                    {item.status === "FORECAST" && (
                      <span className="text-[11px] text-slate-400">
                        Fica a pagar quando o hóspede quitar — marque para adiantar
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {payOpen && (
        <PayModal
          items={payableSelected}
          adiantaveis={adiantaveis}
          total={selectedTotal}
          onClose={() => setPayOpen(false)}
          onDone={async () => { setPayOpen(false); setSelected([]); await load(); }}
        />
      )}
    </div>
  );
}

function SummaryCard({ icon: Icon, label, hint, value, count, tone }: {
  icon: React.ElementType; label: string; hint: string; value: number; count: number;
  tone: "amber" | "blue" | "emerald" | "rose";
}) {
  const tones = {
    amber: "bg-amber-50 text-amber-600", blue: "bg-blue-50 text-blue-600",
    emerald: "bg-emerald-50 text-emerald-600", rose: "bg-rose-50 text-rose-600",
  };
  return (
    <div className="card py-3">
      <div className="flex items-center gap-2">
        <span className={cn("h-7 w-7 rounded-lg flex items-center justify-center", tones[tone])}><Icon size={14} /></span>
        <span className="text-xs font-medium text-slate-500">{label}</span>
      </div>
      <p className="mt-2 text-lg font-bold text-slate-900">{formatCurrency(value)}</p>
      <p className="text-[11px] text-slate-400">{count} reserva(s) · {hint}</p>
    </div>
  );
}

function Figure({ label, value, className }: { label: string; value: number; className: string }) {
  return (
    <span className="text-[11px] text-slate-500">
      {label} <strong className={cn("font-semibold", className)}>{formatCurrency(value)}</strong>
    </span>
  );
}

function Cell({ label, value, hint, strong, tone }: {
  label: string; value: string; hint?: string; strong?: boolean; tone?: "ok" | "warn";
}) {
  return (
    <div className="rounded-xl bg-slate-50 px-2.5 py-2">
      <p className="text-[10px] uppercase tracking-wide text-slate-400 leading-tight">{label}</p>
      <p className={cn("text-sm", strong ? "font-bold text-slate-900" : "font-semibold text-slate-700",
        tone === "warn" && "text-amber-600", tone === "ok" && "text-emerald-600")}>{value}</p>
      {hint && <p className="text-[10px] text-slate-400">{hint}</p>}
    </div>
  );
}

function TabButton({ active, onClick, icon: Icon, label }: {
  active: boolean; onClick: () => void; icon: React.ElementType; label: string;
}) {
  return (
    <button onClick={onClick} className={cn("flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition",
      active ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}>
      <Icon size={13} /> {label}
    </button>
  );
}

function PayModal({ items, adiantaveis, total, onClose, onDone }: {
  items: CommissionItem[]; adiantaveis: CommissionItem[]; total: number; onClose: () => void; onDone: () => Promise<void>;
}) {
  const [method, setMethod] = useState(METHODS[0]);
  const [notes, setNotes] = useState("");
  const [paidAt, setPaidAt] = useState(new Date().toISOString().slice(0, 10));
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  // Adiantamento é exceção à regra do negócio: o administrador confirma que
  // sabe o que está fazendo, e isso fica escrito no lançamento.
  const [cienteAdiantamento, setCienteAdiantamento] = useState(false);
  const names = [...new Set(items.map(item => item.collaborator?.name).filter(Boolean))].join(", ");
  const temAdiantamento = adiantaveis.length > 0;
  const bloqueado = saving || (temAdiantamento && !cienteAdiantamento);

  async function submit() {
    setSaving(true);
    try {
      const res = await apiRequest("/api/commissions/pay", {
        method: "POST",
        body: JSON.stringify({
          reservationIds: items.map(item => item.reservationId),
          method, notes: notes || undefined, paidAt: new Date(paidAt + "T12:00:00").toISOString(),
          ...(temAdiantamento ? { adiantar: true } : {}),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      if (file) {
        const token = typeof window === "undefined" ? null : localStorage.getItem("token");
        const failures: string[] = [];
        for (const paid of data.paid as { transactionId: string; code: string }[]) {
          const form = new FormData();
          form.append("file", file);
          const upload = await fetch(`/api/financial/${paid.transactionId}/receipt`, {
            method: "POST", body: form, cache: "no-store",
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          });
          if (!upload.ok) failures.push(paid.code);
        }
        if (failures.length) toast.error(`Pagamento registrado, mas o comprovante falhou em: ${failures.join(", ")}`);
      }

      toast.success(data.adiantados
        ? `Comissão registrada: ${formatCurrency(data.total)} — ${data.adiantados} adiantada(s)`
        : `Comissão registrada: ${formatCurrency(data.total)}`);
      await onDone();
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Erro ao registrar pagamento");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onClose}>
      <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} onClick={e => e.stopPropagation()}
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl p-5 max-h-[90vh] overflow-y-auto">
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 className="text-lg font-bold text-slate-900">Registrar pagamento de comissão</h2>
            <p className="text-xs text-slate-500 mt-0.5">{items.length} comissão(ões) · {names || "colaborador"}</p>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600"><X size={18} /></button>
        </div>

        <div className="rounded-xl bg-emerald-50 px-3 py-2 mb-4">
          <p className="text-[11px] uppercase tracking-wide text-emerald-700">Total a repassar</p>
          <p className="text-xl font-bold text-emerald-700">{formatCurrency(total)}</p>
        </div>

        {temAdiantamento && (
          <div className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2.5 mb-4">
            <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
              <Zap size={13} /> {adiantaveis.length} comissão(ões) seria(m) adiantada(s)
            </p>
            <p className="text-[11px] text-amber-700 mt-1">
              A regra da casa é pagar a comissão depois de o hóspede quitar a reserva. Estas ainda não estão
              quitadas: {adiantaveis.map(item => item.code).join(", ")}. O lançamento vai ficar marcado como
              adiantamento, com o seu nome.
            </p>
            <label className="mt-2 flex items-start gap-2 text-[11px] text-amber-900 cursor-pointer">
              <input type="checkbox" className="mt-0.5 h-3.5 w-3.5 accent-amber-600"
                checked={cienteAdiantamento} onChange={e => setCienteAdiantamento(e.target.checked)} />
              <span>Autorizo o adiantamento destas comissões.</span>
            </label>
          </div>
        )}

        <div className="space-y-3">
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Forma</span>
            <select value={method} onChange={e => setMethod(e.target.value)} className="input-base mt-1 py-2 text-sm">
              {METHODS.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Data do pagamento</span>
            <input type="date" value={paidAt} max={new Date().toISOString().slice(0, 10)}
              onChange={e => setPaidAt(e.target.value)} className="input-base mt-1 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Observação (opcional)</span>
            <input value={notes} onChange={e => setNotes(e.target.value)} maxLength={500}
              placeholder="Ex.: acerto de novembro" className="input-base mt-1 py-2 text-sm" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-600">Comprovante (opcional)</span>
            <input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,.heic,.heif"
              onChange={e => setFile(e.target.files?.[0] ?? null)}
              className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-xs file:font-medium" />
            <span className="text-[11px] text-slate-400">
              Arquivado em pasta privada do servidor, junto ao lançamento. JPG, PNG, WebP, HEIC ou PDF até 5 MB.
            </span>
          </label>
        </div>

        <div className="mt-5 flex gap-2">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl text-sm font-medium bg-slate-100 text-slate-600">Cancelar</button>
          <button onClick={submit} disabled={bloqueado} className="btn-primary flex-1 py-2.5 text-sm disabled:opacity-60">
            {saving ? <Loader2 size={15} className="animate-spin" /> : temAdiantamento ? <Zap size={15} /> : <CheckCircle2 size={15} />}
            {temAdiantamento ? "Confirmar e adiantar" : "Confirmar pagamento"}
          </button>
        </div>
      </motion.div>
    </div>
  );
}

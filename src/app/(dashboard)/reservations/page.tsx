"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence } from "framer-motion";
import {
  Plus, Search, Filter, X, Calendar, User, DollarSign,
  MapPin, Moon, Phone, Mail, FileText, ChevronDown, Loader2,
  UserCheck, BadgeDollarSign, Wallet, HandCoins, Send, CheckCircle2, AlertCircle,
} from "lucide-react";
import Link from "next/link";
import { apiRequest } from "@/hooks/useAuth";
import { cn, formatCurrency, formatDate, formatDay, getStatusColor, getStatusLabel } from "@/lib/utils";
import toast from "react-hot-toast";
import { useAuthStore } from "@/hooks/useAuth";

interface Reservation {
  id: string;
  code: string;
  propertyId: string;
  guestName: string;
  guestEmail?: string;
  guestPhone?: string;
  guestCount: number;
  checkIn: string;
  checkOut: string;
  nights: number;
  totalAmount: number | string;
  status: string;
  source: string;
  notes?: string;
  property: { id: string; name: string; city: string };
  cleaning?: { id: string; status: string } | null;
  paymentStatus?: string;
  collaboratorId?: string | null;
  collaboratorRate?: number;
  collaboratorCommission?: number;
  collaborator?: { id: string; name: string } | null;
  finance?: ReservationFinance;
}

interface ReservationFinance {
  guestPaid: number;
  guestBalance: number;
  nextInstallment?: { seq: number; label: string; amount: number; dueDate: string; overdue: boolean } | null;
  ownerRepasse?: { amount: number; isPaid: boolean } | null;
  commission?: { status: string; amount: number; rate: number; paidAt: string | null; transactionId: string | null; receiptUrl: string | null };
}

interface TeamMember { id: string; name: string; role: string; commissionRate?: number }

/** Situação da comissão do colaborador, nas mesmas palavras do painel de comissões. */
const COMMISSION_BADGE: Record<string, { label: string; className: string }> = {
  FORECAST: { label: "Comissão prevista", className: "bg-amber-100 text-amber-700" },
  PAYABLE: { label: "Comissão a pagar", className: "bg-blue-100 text-blue-700" },
  PAID: { label: "Comissão paga", className: "bg-emerald-100 text-emerald-700" },
  VOID: { label: "Comissão cancelada", className: "bg-slate-100 text-slate-400" },
}

interface Property {
  id: string;
  name: string;
  city: string;
  basePrice: number | string;
  cleaningFee: number | string;
  commissionRate: number | string;
  idealGuests?: number;
  maxGuests?: number;
  extraGuestFee?: number;
}

const STATUS_OPTIONS = ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "PENDING", "CANCELLED"];

export default function ReservationsPage() {
  const { user } = useAuthStore();
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [properties, setProperties] = useState<Property[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [showModal, setShowModal] = useState(false);
  const [selectedRes, setSelectedRes] = useState<Reservation | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [team, setTeam] = useState<TeamMember[]>([]);
  const [savingCollaborator, setSavingCollaborator] = useState(false);
  const [collaboratorFilter, setCollaboratorFilter] = useState("");
  const [paymentFilter, setPaymentFilter] = useState("");
  // A busca vai ao servidor; esperar a digitação parar evita uma consulta por tecla.
  const [debouncedSearch, setDebouncedSearch] = useState("");

  /**
   * Nova reserva vinda do calendario.
   *
   * O calendario so mostrava: toda reserva comecava pelo botao Nova, e quem
   * via o dia livre tinha de reabrir outra tela e redigitar imovel e data. Com
   * ?novo=1 a tela abre o mesmo modal ja com o imovel e as datas preenchidos.
   *
   * Os parametros saem da URL depois de lidos, para F5 nao reabrir o modal e
   * para o botao de voltar nao cair num estado estranho.
   */
  const router = useRouter();
  const parametros = useSearchParams();
  const [inicialNova, setInicialNova] = useState<{ propertyId?: string; checkIn?: string; checkOut?: string } | null>(null);

  useEffect(() => {
    if (parametros.get("novo") !== "1") return;
    const data = (chave: string) => {
      const valor = parametros.get(chave) ?? "";
      return /^\d{4}-\d{2}-\d{2}$/.test(valor) ? valor : undefined;
    };
    setInicialNova({
      propertyId: parametros.get("imovel") ?? undefined,
      checkIn: data("checkin"),
      checkOut: data("checkout"),
    });
    setShowModal(true);
    router.replace("/reservations");
  }, [parametros, router]);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedSearch(search.trim()), 350);
    return () => clearTimeout(id);
  }, [search]);

  // Qualquer filtro novo recomeça da primeira página: ficar na página 3 de um
  // resultado que agora tem uma página só devolve lista vazia sem explicação.
  useEffect(() => { setPage(1); }, [debouncedSearch, statusFilter, collaboratorFilter, paymentFilter]);

  useEffect(() => {
    loadData();
  }, [statusFilter, page, debouncedSearch, collaboratorFilter, paymentFilter]);

  useEffect(() => {
    apiRequest("/api/properties").then((r) => r.json()).then((d) => setProperties(d.properties));
    if (user?.role === "ADMIN") {
      apiRequest("/api/auth/users")
        .then((r) => r.json())
        .then((d) => setTeam((d.users ?? []).filter((member: TeamMember) => member.role !== "OWNER")))
        .catch(() => {});
    }
  }, [user?.role]);

  // Quem alugou: a taxa vem do cadastro do colaborador e o servidor recalcula a comissão.
  async function setCollaborator(id: string, collaboratorId: string) {
    setSavingCollaborator(true);
    try {
      const res = await apiRequest("/api/reservations/" + id, {
        method: "PATCH",
        body: JSON.stringify({ collaboratorId: collaboratorId || null }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      const updated = data.reservation;
      const patch = {
        collaboratorId: updated.collaboratorId,
        collaboratorRate: updated.collaboratorRate,
        collaboratorCommission: updated.collaboratorCommission,
        collaborator: team.find((member) => member.id === updated.collaboratorId) ?? null,
      };
      setReservations((prev) => prev.map((r) => r.id === id ? { ...r, ...patch } : r));
      setSelectedRes((prev) => prev && prev.id === id ? { ...prev, ...patch } : prev);
      toast.success(collaboratorId ? "Colaborador definido" : "Colaborador removido");
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : "Erro ao definir colaborador");
    } finally {
      setSavingCollaborator(false);
    }
  }

  async function loadData() {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: "20" });
      if (statusFilter) params.set("status", statusFilter);
      if (debouncedSearch) params.set("q", debouncedSearch);
      if (collaboratorFilter) params.set("collaboratorId", collaboratorFilter);
      if (paymentFilter) params.set("paymentStatus", paymentFilter);
      const res = await apiRequest(`/api/reservations?${params}`);
      const data = await res.json();
      setReservations(data.reservations);
      setTotal(data.total);
    } catch {
      toast.error("Erro ao carregar reservas");
    } finally {
      setLoading(false);
    }
  }

  async function updateStatus(id: string, status: string) {
    try {
      const res = await apiRequest(`/api/reservations/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error();
      setReservations((prev) => prev.map((r) => r.id === id ? { ...r, status } : r));
      if (selectedRes?.id === id) setSelectedRes((prev) => prev ? { ...prev, status } : null);
      toast.success("Status atualizado!");
    } catch {
      toast.error("Erro ao atualizar status");
    }
  }

  // O servidor já devolve o resultado da busca e dos filtros.
  const filtered = reservations;

  const canEdit = user?.role !== "OWNER";

  return (
    <div className="max-w-2xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Reservas</h1>
          <p className="text-sm text-slate-400">{total} reserva(s) encontrada(s)</p>
        </div>
        {canEdit && (
          <button onClick={() => setShowModal(true)} className="btn-primary py-2 px-4 text-sm">
            <Plus size={16} /> Nova
          </button>
        )}
      </div>

      {/* Search & filter */}
      <div className="flex gap-2 mb-4">
        <div className="relative flex-1">
          <Search size={15} className="absolute left-3.5 top-3.5 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Código, hóspede, telefone, e-mail ou imóvel"
            className="input-base pl-10"
          />
        </div>
        <div className="relative">
          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="input-base appearance-none pr-8 min-w-[120px]"
          >
            <option value="">Todos</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>{getStatusLabel(s)}</option>
            ))}
          </select>
          <ChevronDown size={14} className="absolute right-3 top-3.5 text-slate-400 pointer-events-none" />
        </div>
      </div>

      {/* Filtros que a API já aceitava e a tela não oferecia */}
      <div className="flex flex-wrap gap-2 mb-4">
        <div className="relative">
          <select
            value={paymentFilter}
            onChange={(e) => setPaymentFilter(e.target.value)}
            className="input-base appearance-none pr-8 py-2 text-sm min-w-[150px]"
            aria-label="Situação do pagamento"
          >
            <option value="">Qualquer pagamento</option>
            <option value="PENDING">Sem pagamento</option>
            <option value="PARTIAL">Pago em parte</option>
            <option value="PAID">Quitado</option>
            <option value="REVIEW">A conferir</option>
            <option value="FAILED">Recusado</option>
          </select>
          <ChevronDown size={14} className="absolute right-3 top-3 text-slate-400 pointer-events-none" />
        </div>
        {user?.role === "ADMIN" && team.length > 0 && (
          <div className="relative">
            <select
              value={collaboratorFilter}
              onChange={(e) => setCollaboratorFilter(e.target.value)}
              className="input-base appearance-none pr-8 py-2 text-sm min-w-[170px]"
              aria-label="Colaborador responsável"
            >
              <option value="">Qualquer colaborador</option>
              <option value="none">Sem colaborador</option>
              {team.map((member) => (
                <option key={member.id} value={member.id}>{member.name}</option>
              ))}
            </select>
            <ChevronDown size={14} className="absolute right-3 top-3 text-slate-400 pointer-events-none" />
          </div>
        )}
        {(paymentFilter || collaboratorFilter || statusFilter || search) && (
          <button
            onClick={() => { setPaymentFilter(""); setCollaboratorFilter(""); setStatusFilter(""); setSearch(""); }}
            className="py-2 px-3 rounded-xl text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200"
          >
            Limpar filtros
          </button>
        )}
      </div>

      {/* List */}
      {loading ? (
        <div className="space-y-3">
          {[...Array(5)].map((_, i) => <div key={i} className="skeleton h-24 rounded-2xl" />)}
        </div>
      ) : filtered.length === 0 ? (
        <div className="card text-center py-12">
          <Calendar size={40} className="mx-auto text-slate-200 mb-3" />
          <p className="text-slate-400 font-medium">Nenhuma reserva encontrada</p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((res, i) => (
            <motion.div
              key={res.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: i * 0.03 }}
              className="card cursor-pointer hover:shadow-card-hover transition-shadow"
              onClick={() => setSelectedRes(res)}
            >
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-brand-50 flex items-center justify-center text-brand-700 font-bold text-sm flex-shrink-0">
                  {res.guestName.charAt(0)}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-slate-900 truncate">{res.guestName}</p>
                    <span className={cn("status-pill text-[10px] flex-shrink-0", getStatusColor(res.status))}>
                      {getStatusLabel(res.status)}
                    </span>
                  </div>
                  <p className="text-sm text-slate-500 mt-0.5 truncate">{res.property.name}</p>
                  <div className="flex items-center gap-3 mt-2 text-xs text-slate-400">
                    <span className="flex items-center gap-1">
                      <Calendar size={11} /> {formatDay(res.checkIn)} → {formatDay(res.checkOut)}
                    </span>
                    <span className="flex items-center gap-1">
                      <Moon size={11} /> {res.nights}d
                    </span>
                  </div>
                  {(res.finance || res.collaborator) && (
                    <div className="flex flex-wrap items-center gap-1.5 mt-2">
                      {res.collaborator ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                          <UserCheck size={10} /> {res.collaborator.name}
                        </span>
                      ) : canEdit && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-orange-50 px-2 py-0.5 text-[10px] font-medium text-orange-600">
                          <UserCheck size={10} /> Sem colaborador
                        </span>
                      )}
                      {res.finance && (
                        <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium",
                          res.finance.guestBalance <= 0 ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700")}>
                          <Wallet size={10} />
                          {res.finance.guestBalance <= 0
                            ? "Hóspede quitou"
                            : "Falta " + formatCurrency(res.finance.guestBalance)}
                        </span>
                      )}
                      {res.finance?.commission && COMMISSION_BADGE[res.finance.commission.status] && (
                        <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium",
                          COMMISSION_BADGE[res.finance.commission.status].className)}>
                          <BadgeDollarSign size={10} />
                          {COMMISSION_BADGE[res.finance.commission.status].label}
                          {res.finance.commission.amount > 0 && " · " + formatCurrency(res.finance.commission.amount)}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="font-bold text-slate-900">{formatCurrency(Number(res.totalAmount))}</p>
                  <p className="text-[10px] text-slate-400 mt-1 font-mono">{res.code}</p>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {/* Pagination */}
      {total > 20 && (
        <div className="flex items-center justify-center gap-3 mt-6">
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} className="btn-ghost">← Anterior</button>
          <span className="text-sm text-slate-500">Página {page}</span>
          <button onClick={() => setPage(p => p + 1)} disabled={page * 20 >= total} className="btn-ghost">Próxima →</button>
        </div>
      )}

      {/* Detail modal */}
      <AnimatePresence>
        {selectedRes && (
          <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) setSelectedRes(null); }}>
            <motion.div
              className="modal-content max-h-[90vh] overflow-y-auto"
              initial={{ y: "100%" }}
              animate={{ y: 0 }}
              exit={{ y: "100%" }}
              transition={{ type: "spring", damping: 30, stiffness: 300 }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between mb-5">
                <div>
                  <h3 className="text-lg font-bold text-slate-900">Reserva</h3>
                  <span className="text-xs font-mono text-slate-400">{selectedRes.code}</span>
                </div>
                <button onClick={() => setSelectedRes(null)} className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center">
                  <X size={16} />
                </button>
              </div>

              <div className="space-y-4">
                {/* Status badge */}
                <span className={cn("status-pill", getStatusColor(selectedRes.status))}>
                  {getStatusLabel(selectedRes.status)}
                </span>

                {/* Guest info */}
                <div className="p-4 bg-slate-50 rounded-2xl space-y-2">
                  <p className="text-xs font-semibold text-slate-400 uppercase">Hóspede</p>
                  <p className="font-bold text-slate-900">{selectedRes.guestName}</p>
                  {selectedRes.guestPhone && (
                    <a href={`https://wa.me/55${selectedRes.guestPhone.replace(/\D/g, "")}`} target="_blank" className="flex items-center gap-2 text-green-600 text-sm">
                      <Phone size={13} /> {selectedRes.guestPhone}
                    </a>
                  )}
                  {selectedRes.guestEmail && (
                    <p className="flex items-center gap-2 text-sm text-slate-500">
                      <Mail size={13} /> {selectedRes.guestEmail}
                    </p>
                  )}
                  <p className="text-sm text-slate-500">👥 {selectedRes.guestCount} hóspedes</p>
                </div>

                {/* Dates */}
                <div className="grid grid-cols-3 gap-2">
                  <div className="text-center p-3 bg-green-50 rounded-xl">
                    <p className="text-[10px] text-green-600 font-semibold">CHECK-IN</p>
                    <p className="font-bold text-green-700 text-sm mt-1">{formatDay(selectedRes.checkIn)}</p>
                  </div>
                  <div className="text-center p-3 bg-red-50 rounded-xl">
                    <p className="text-[10px] text-red-600 font-semibold">CHECK-OUT</p>
                    <p className="font-bold text-red-700 text-sm mt-1">{formatDay(selectedRes.checkOut)}</p>
                  </div>
                  <div className="text-center p-3 bg-slate-100 rounded-xl">
                    <p className="text-[10px] text-slate-500 font-semibold">DIÁRIAS</p>
                    <p className="font-bold text-slate-700 text-sm mt-1">{selectedRes.nights}</p>
                  </div>
                </div>

                {/* Financial */}
                <div className="p-4 bg-brand-50 rounded-2xl">
                  <p className="text-xs font-semibold text-brand-500 uppercase mb-2">Financeiro</p>
                  <p className="text-2xl font-bold text-brand-700">{formatCurrency(Number(selectedRes.totalAmount))}</p>
                  <p className="text-xs text-brand-400 mt-1">Fonte: {getStatusLabel(selectedRes.source)}</p>
                </div>

                {/* Quem alugou e situação do dinheiro */}
                {canEdit && (
                  <div className="p-4 bg-slate-50 rounded-2xl space-y-3">
                    <p className="text-xs font-semibold text-slate-400 uppercase">Colaborador que alugou</p>
                    {user?.role === "ADMIN" ? (
                      <select
                        className="input-base py-2 text-sm"
                        value={selectedRes.collaboratorId ?? ""}
                        disabled={savingCollaborator}
                        onChange={(e) => setCollaborator(selectedRes.id, e.target.value)}
                      >
                        <option value="">Sem colaborador</option>
                        {team.map((member) => (
                          <option key={member.id} value={member.id}>
                            {member.name}{member.commissionRate ? " (" + member.commissionRate + "%)" : " (sem taxa)"}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="text-sm font-medium text-slate-700">{selectedRes.collaborator?.name ?? "Não informado"}</p>
                    )}
                    {selectedRes.finance && (
                      <div className="grid grid-cols-2 gap-2 text-xs">
                        <div className="rounded-xl bg-white px-3 py-2">
                          <p className="text-[10px] uppercase text-slate-400">Hóspede pagou</p>
                          <p className="font-bold text-slate-800">{formatCurrency(selectedRes.finance.guestPaid)}</p>
                        </div>
                        <div className="rounded-xl bg-white px-3 py-2">
                          <p className="text-[10px] uppercase text-slate-400">Falta receber</p>
                          <p className={cn("font-bold", selectedRes.finance.guestBalance > 0 ? "text-amber-600" : "text-emerald-600")}>
                            {formatCurrency(selectedRes.finance.guestBalance)}
                          </p>
                        </div>
                        {selectedRes.finance.commission && selectedRes.finance.commission.status !== "NONE" && (
                          <div className="rounded-xl bg-white px-3 py-2">
                            <p className="text-[10px] uppercase text-slate-400">
                              Comissão ({selectedRes.finance.commission.rate}%)
                            </p>
                            <p className="font-bold text-slate-800">{formatCurrency(selectedRes.finance.commission.amount)}</p>
                            <p className="text-[10px] text-slate-400">
                              {COMMISSION_BADGE[selectedRes.finance.commission.status]?.label ?? "—"}
                              {selectedRes.finance.commission.paidAt && " em " + formatDate(selectedRes.finance.commission.paidAt)}
                            </p>
                          </div>
                        )}
                        {selectedRes.finance.ownerRepasse && (
                          <div className="rounded-xl bg-white px-3 py-2">
                            <p className="text-[10px] uppercase text-slate-400">Repasse proprietário</p>
                            <p className="font-bold text-slate-800">{formatCurrency(selectedRes.finance.ownerRepasse.amount)}</p>
                            <p className="text-[10px] text-slate-400">{selectedRes.finance.ownerRepasse.isPaid ? "Pago" : "Em aberto"}</p>
                          </div>
                        )}
                      </div>
                    )}
                    {user?.role === "ADMIN" && (
                      <Link href="/commissions" className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:underline">
                        <BadgeDollarSign size={12} /> Abrir painel de comissões
                      </Link>
                    )}
                  </div>
                )}

                {/* Receber sem sair da tela */}
                {canEdit && (
                  <BaixaPagamento
                    reserva={selectedRes}
                    onFeito={() => { loadData(); setSelectedRes(null); }}
                  />
                )}

                {/* Notes */}
                {selectedRes.notes && (
                  <div className="p-3 bg-amber-50 rounded-xl">
                    <p className="text-xs font-semibold text-amber-600 mb-1">OBSERVAÇÕES</p>
                    <p className="text-sm text-amber-800">{selectedRes.notes}</p>
                  </div>
                )}

                {/* Status update */}
                {canEdit && (
                  <div>
                    <p className="text-sm font-semibold text-slate-700 mb-2">Atualizar status</p>
                    <div className="flex flex-wrap gap-2">
                      {STATUS_OPTIONS.filter((s) => s !== selectedRes.status).map((s) => (
                        <button
                          key={s}
                          onClick={() => updateStatus(selectedRes.id, s)}
                          className={cn("py-2 px-3 rounded-xl text-xs font-medium transition-colors", getStatusColor(s))}
                        >
                          {getStatusLabel(s)}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* New reservation modal */}
      <AnimatePresence>
        {showModal && (
          <NewReservationModal
            properties={properties}
            team={team}
            inicial={inicialNova ?? undefined}
            onClose={() => { setShowModal(false); setInicialNova(null); }}
            onCreated={() => { setShowModal(false); setInicialNova(null); loadData(); }}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

const METODOS = ["PIX", "Dinheiro", "Transferência", "Cartão (maquininha)", "Depósito", "Outro"];

/**
 * Receber pagamento sem sair da lista de reservas.
 *
 * Antes era preciso ir até a tela de Parcelamentos a cada recebimento, o que
 * na prática fazia a baixa ficar para depois — e "para depois" é o que torna o
 * saldo da reserva diferente do que entrou de verdade.
 *
 * São três caminhos, e eles não se misturam de propósito:
 *
 * · parcela do plano — vai pela porta das parcelas, que atualiza o plano;
 * · saldo inteiro — quita o que falta;
 * · valor parcial — recebimento avulso, só sem plano de parcelamento, e com o
 *   valor digitado à mão. Precisa ser escolhido de propósito: valor errado numa
 *   baixa normal continua sendo recusado, em vez de virar meia baixa calada.
 */
function BaixaPagamento({ reserva, onFeito }: { reserva: Reservation; onFeito: () => void }) {
  const [metodo, setMetodo] = useState(METODOS[0]);
  const [modo, setModo] = useState<"saldo" | "parcial">("saldo");
  const [valor, setValor] = useState("");
  const [observacao, setObservacao] = useState("");
  const [salvando, setSalvando] = useState("");

  const financeiro = reserva.finance;
  const saldo = financeiro?.guestBalance ?? 0;
  const parcela = financeiro?.nextInstallment ?? null;
  const quitada = reserva.paymentStatus === "PAID";
  const emConferencia = reserva.paymentStatus === "REVIEW";

  async function chamar(rotulo: string, url: string, corpo: Record<string, unknown>, sucesso: string) {
    setSalvando(rotulo);
    try {
      const res = await apiRequest(url, { method: "POST", body: JSON.stringify(corpo) });
      const dados = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(dados.error || "Não foi possível concluir.");
      toast.success(dados.simulado ? "Mensagem montada, mas o WhatsApp não está configurado — nada foi enviado." : sucesso);
      if (!dados.simulado || !url.includes("cobranca")) onFeito();
    } catch (erro) {
      toast.error(erro instanceof Error ? erro.message : "Não foi possível concluir.");
    } finally {
      setSalvando("");
    }
  }

  if (quitada) {
    return (
      <div className="p-3 rounded-2xl bg-emerald-50 flex items-center gap-2">
        <CheckCircle2 size={16} className="text-emerald-600 flex-shrink-0" />
        <p className="text-sm font-medium text-emerald-700">Reserva quitada.</p>
      </div>
    );
  }

  if (emConferencia) {
    return (
      <div className="p-3 rounded-2xl bg-amber-50 flex items-start gap-2">
        <AlertCircle size={16} className="text-amber-600 flex-shrink-0 mt-0.5" />
        <div>
          <p className="text-sm font-medium text-amber-800">Pagamento em conferência.</p>
          <p className="text-xs text-amber-700">
            Entrou dinheiro fora das condições de confirmação automática. Resolva pela tela de Pagamentos antes de dar baixa.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 bg-white border border-slate-200 rounded-2xl space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-400 uppercase">Receber</p>
        <p className="text-sm font-bold text-amber-600">{formatCurrency(saldo)} em aberto</p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <select className="input-base py-2 text-sm" value={metodo} onChange={(e) => setMetodo(e.target.value)} aria-label="Forma de recebimento">
          {METODOS.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <input
          className="input-base py-2 text-sm"
          placeholder="Observação (opcional)"
          maxLength={200}
          value={observacao}
          onChange={(e) => setObservacao(e.target.value)}
        />
      </div>

      {parcela && (
        <button
          onClick={() => chamar("parcela", "/api/admin/installments/mark-paid",
            { code: reserva.code, seq: parcela.seq, method: metodo, notes: observacao || undefined },
            "Parcela baixada.")}
          disabled={!!salvando}
          className="w-full btn-primary py-2.5 text-sm disabled:opacity-60"
        >
          {salvando === "parcela" ? <Loader2 size={15} className="animate-spin" /> : <HandCoins size={15} />}
          Baixar {parcela.label} — {formatCurrency(parcela.amount)}
          {parcela.overdue && " (vencida)"}
        </button>
      )}

      {!parcela && (
        <>
          <div className="flex gap-2">
            {([["saldo", "Saldo inteiro"], ["parcial", "Valor parcial"]] as const).map(([chave, nome]) => (
              <button
                key={chave}
                onClick={() => setModo(chave)}
                className={cn("flex-1 py-1.5 rounded-xl text-xs font-medium transition",
                  modo === chave ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}
              >
                {nome}
              </button>
            ))}
          </div>

          {modo === "parcial" && (
            <input
              className="input-base py-2 text-sm"
              type="number"
              min="0.01"
              max={saldo}
              step="0.01"
              placeholder="Quanto o hóspede pagou agora"
              value={valor}
              onChange={(e) => setValor(e.target.value)}
            />
          )}

          <button
            onClick={() => chamar("baixa", `/api/reservations/${reserva.id}/confirm-payment`,
              modo === "parcial"
                ? { method: metodo, notes: observacao || undefined, amount: Number(valor), parcial: true }
                : { method: metodo, notes: observacao || undefined },
              modo === "parcial" ? "Recebimento parcial lançado." : "Pagamento quitado.")}
            disabled={!!salvando || (modo === "parcial" && !(Number(valor) > 0))}
            className="w-full btn-primary py-2.5 text-sm disabled:opacity-60"
          >
            {salvando === "baixa" ? <Loader2 size={15} className="animate-spin" /> : <HandCoins size={15} />}
            {modo === "parcial"
              ? `Lançar ${Number(valor) > 0 ? formatCurrency(Number(valor)) : "valor parcial"}`
              : `Quitar ${formatCurrency(saldo)}`}
          </button>
        </>
      )}

      <button
        onClick={() => chamar("link", "/api/cobranca",
          { reservaId: reserva.id, ...(parcela ? { seq: parcela.seq } : {}) },
          parcela ? "Cobrança da parcela enviada." : "Link de pagamento enviado.")}
        disabled={!!salvando || !reserva.guestPhone}
        className="w-full py-2 rounded-xl text-xs font-medium bg-slate-100 text-slate-600 hover:bg-slate-200 disabled:opacity-50 inline-flex items-center justify-center gap-1.5"
        title={reserva.guestPhone ? "Manda por WhatsApp" : "A reserva não tem telefone cadastrado"}
      >
        {salvando === "link" ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
        {parcela ? "Cobrar esta parcela no WhatsApp" : "Reenviar link de pagamento"}
      </button>
    </div>
  );
}

function NewReservationModal({ properties, team, inicial, onClose, onCreated }: {
  inicial?: { propertyId?: string; checkIn?: string; checkOut?: string };
  properties: Property[];
  team: TeamMember[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const [form, setForm] = useState({
    // Vindo do calendario, o imovel e as datas ja chegam escolhidos.
    propertyId: inicial?.propertyId ?? "", guestName: "", guestEmail: "", guestPhone: "", guestCount: 2,
    checkIn: inicial?.checkIn ?? "",
    // Uma diaria por padrao: o clique no calendario marca o dia da entrada, e
    // deixar a saida vazia faria a cotacao nao calcular.
    checkOut: inicial?.checkOut ?? (inicial?.checkIn ? diaSeguinte(inicial.checkIn) : ""),
    source: "DIRECT", notes: "",
    manualTotal: "", collaboratorId: "",
  });
  const [loading, setLoading] = useState(false);
  const [quote, setQuote] = useState<{ key: string; totalAmount: number; cleaningFee: number; commission: number; ownerAmount: number; diarias: number } | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const quoteKey = JSON.stringify([form.propertyId, form.checkIn, form.checkOut, form.guestCount, form.manualTotal]);
  const currentQuote = quote?.key === quoteKey ? quote : null;

  useEffect(() => {
    let cancelled = false;
    setQuote(null);
    setQuoteError("");
    if (!form.propertyId || !form.checkIn || !form.checkOut) { setQuoteLoading(false); return; }
    setQuoteLoading(true);
    const query = new URLSearchParams({ propertyId: form.propertyId, checkIn: form.checkIn, checkOut: form.checkOut, guestCount: String(form.guestCount) });
    if (form.manualTotal !== "") query.set("manualTotal", form.manualTotal);
    apiRequest("/api/reservations/quote?" + query).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Não foi possível calcular a cotação.");
      if (!cancelled) setQuote({ ...data.quote, key: quoteKey });
    }).catch(error => {
      if (!cancelled) setQuoteError(error instanceof Error ? error.message : "Não foi possível calcular a cotação.");
    }).finally(() => { if (!cancelled) setQuoteLoading(false); });
    return () => { cancelled = true; };
  }, [form.propertyId, form.checkIn, form.checkOut, form.guestCount, form.manualTotal, quoteKey]);

  function updateForm(field: string, value: string | number) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!currentQuote || quoteLoading) return;
    setLoading(true);
    try {
      const res = await apiRequest("/api/reservations", {
        method: "POST",
        body: JSON.stringify({ ...form, collaboratorId: form.collaboratorId || null,
          manualTotal: form.manualTotal === "" ? undefined : Number(form.manualTotal), expectedTotal: currentQuote.totalAmount }),
      });
      const data = await res.json();
      if (data.code === "PRICE_CHANGED" && data.quote) setQuote({ ...data.quote, key: quoteKey });
      if (!res.ok) throw new Error(data.error);
      toast.success("Reserva criada com sucesso!");
      onCreated();
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Erro ao criar reserva");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <motion.div
        className="modal-content max-h-[90vh] overflow-y-auto"
        initial={{ y: "100%" }}
        animate={{ y: 0 }}
        exit={{ y: "100%" }}
        transition={{ type: "spring", damping: 30, stiffness: 300 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <h3 className="text-lg font-bold text-slate-900">Nova Reserva</h3>
          <button onClick={onClose} className="w-8 h-8 rounded-xl bg-slate-100 flex items-center justify-center">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Imóvel *</label>
            <select className="input-base" value={form.propertyId} onChange={(e) => updateForm("propertyId", e.target.value)} required>
              <option value="">Selecionar imóvel...</option>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.name} — {p.city}</option>)}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Check-in *</label>
              <input type="date" className="input-base" value={form.checkIn} onChange={(e) => updateForm("checkIn", e.target.value)} required />
            </div>
            <div>
              <label className="block text-sm font-medium text-slate-700 mb-1.5">Check-out *</label>
              <input type="date" className="input-base" value={form.checkOut} onChange={(e) => updateForm("checkOut", e.target.value)} required />
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Nome do Hóspede *</label>
            <input type="text" className="input-base" placeholder="Nome completo" value={form.guestName} onChange={(e) => updateForm("guestName", e.target.value)} required />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Telefone</label>
            <input type="tel" className="input-base" placeholder="(11) 99999-9999" value={form.guestPhone} onChange={(e) => updateForm("guestPhone", e.target.value)} />
          </div>

          {/* Lista so chega para administrador: e quem define colaborador e taxa. */}
          {team.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Quem alugou (colaborador)</label>
            <select className="input-base" value={form.collaboratorId} onChange={(e) => updateForm("collaboratorId", e.target.value)}>
              <option value="">Sem colaborador</option>
              {team.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}{member.commissionRate ? " — " + member.commissionRate + "% de comissão" : " — sem taxa cadastrada"}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-slate-400">
              A comissão é calculada sobre o total menos a limpeza e fica a pagar quando o hóspede quitar a reserva.
            </p>
          </div>
          )}

          {/* Guest count selector */}
          {(() => {
            const prop = properties.find((p) => p.id === form.propertyId);
            const ideal = Number(prop?.idealGuests ?? 2);
            const maxG = Number(prop?.maxGuests ?? 10);
            const extraFee = Number(prop?.extraGuestFee ?? 0);
            const counts = Array.from({ length: maxG }, (_, i) => i + 1);
            return (
              <div>
                <label className="block text-sm font-medium text-slate-700 mb-1.5">
                  Hóspedes
                  {prop && extraFee > 0 && (
                    <span className="ml-2 text-xs text-slate-400 font-normal">
                      base para {ideal} · +R$ {extraFee.toFixed(0)}/hóspede/diária acima do ideal
                    </span>
                  )}
                </label>
                <div className="flex gap-1.5 flex-wrap">
                  {counts.map((n) => {
                    const isAboveIdeal = n > ideal;
                    const isSelected = form.guestCount === n;
                    return (
                      <button
                        key={n}
                        type="button"
                        onClick={() => updateForm("guestCount", n)}
                        title={isAboveIdeal && extraFee > 0 ? `+R$ ${(extraFee * (n - ideal)).toFixed(0)}/diária de excedente` : undefined}
                        className={cn(
                          "w-9 h-9 rounded-xl text-sm font-bold transition-all border-2",
                          isSelected
                            ? isAboveIdeal
                              ? "bg-red-500 border-red-500 text-white"
                              : "bg-brand-600 border-brand-600 text-white"
                            : isAboveIdeal
                            ? "border-red-200 text-red-500 hover:bg-red-50"
                            : "border-slate-200 text-slate-600 hover:border-brand-300 hover:bg-brand-50"
                        )}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
                {form.guestCount > ideal && extraFee > 0 && (
                  <p className="text-xs text-red-500 mt-1.5 font-medium">
                    ⚠ {form.guestCount - ideal} hóspede(s) acima do ideal —
                    excedente de R$ {(extraFee * (form.guestCount - ideal)).toFixed(2).replace(".", ",")} por diária
                  </p>
                )}
              </div>
            );
          })()}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">E-mail</label>
            <input type="email" className="input-base" placeholder="hóspede@email.com" value={form.guestEmail} onChange={(e) => updateForm("guestEmail", e.target.value)} />
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Canal</label>
            <select className="input-base" value={form.source} onChange={(e) => updateForm("source", e.target.value)}>
              <option value="DIRECT">Direto</option>
              <option value="AIRBNB">Airbnb</option>
              <option value="BOOKING">Booking</option>
              <option value="VRBO">VRBO</option>
              <option value="MANUAL">Manual</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Total negociado (opcional)</label>
            <input type="number" min="0.01" step="0.01" className="input-base" placeholder="Usar a tarifa calculada" value={form.manualTotal} onChange={(e) => updateForm("manualTotal", e.target.value)} />
            <p className="text-xs text-slate-500 mt-1">Preencha somente para aplicar um valor combinado. Limpeza, comissão e repasse são calculados pelo sistema.</p>
          </div>

          {quoteLoading && <p className="text-sm text-slate-500" role="status">Calculando cotação...</p>}
          {quoteError && <p className="text-sm text-red-600" role="alert">{quoteError}</p>}
          {currentQuote && (
            <div className="p-4 bg-brand-50 rounded-2xl border border-brand-100">
              <p className="text-xs font-semibold text-brand-600 mb-3">RESUMO FINANCEIRO · {currentQuote.diarias} diária(s)</p>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div>
                  <p className="text-slate-500 text-xs">Total</p>
                  <p className="font-bold text-slate-800">{formatCurrency(currentQuote.totalAmount)}</p>
                </div>
                <div>
                  <p className="text-slate-500 text-xs">Limpeza</p>
                  <p className="font-bold text-slate-800">{formatCurrency(currentQuote.cleaningFee)}</p>
                </div>
                <div>
                  <p className="text-slate-500 text-xs">Comissão</p>
                  <p className="font-bold text-slate-800">{formatCurrency(currentQuote.commission)}</p>
                </div>
                <div>
                  <p className="text-slate-500 text-xs">Repasse Dono</p>
                  <p className="font-bold text-green-600">{formatCurrency(currentQuote.ownerAmount)}</p>
                </div>
              </div>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1.5">Observações</label>
            <textarea className="input-base resize-none" rows={3} placeholder="Pedidos especiais, senhas, instruções..." value={form.notes} onChange={(e) => updateForm("notes", e.target.value)} />
          </div>

          <div className="flex gap-3 pt-2">
            <button type="button" onClick={onClose} className="btn-secondary flex-1">Cancelar</button>
            <button type="submit" disabled={loading || quoteLoading || !currentQuote} className="btn-primary flex-1">
              {loading ? <><Loader2 size={16} className="animate-spin" /> Criando...</> : "Criar Reserva"}
            </button>
          </div>
        </form>
      </motion.div>
    </div>
  );
}

/** O dia depois de "AAAA-MM-DD", em UTC para nao escorregar de fuso. */
function diaSeguinte(dia: string): string {
  const base = new Date(dia + "T12:00:00Z");
  base.setUTCDate(base.getUTCDate() + 1);
  return base.toISOString().slice(0, 10);
}

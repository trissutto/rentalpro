"use client";

/**
 * Avisos do sistema.
 *
 * O sistema já registrava avisos — pagamento fora das condições de confirmação
 * automática, recuperação de acesso de administrador — e nenhuma tela mostrava.
 * Esta é a tela que faltava.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, Bell, CheckCheck, KeyRound, Loader2, ShieldAlert } from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest } from "@/hooks/useAuth";
import { cn, formatDateTime } from "@/lib/utils";

interface Aviso {
  id: string;
  type: string;
  title: string;
  message: string;
  data?: string | null;
  readAt?: string | null;
  createdAt: string;
}

const TIPO: Record<string, { rotulo: string; icone: React.ElementType; cor: string }> = {
  PAYMENT_REVIEW: { rotulo: "Pagamento a conferir", icone: AlertTriangle, cor: "bg-amber-100 text-amber-700" },
  ADMIN_RECOVERY: { rotulo: "Acesso recuperado", icone: KeyRound, cor: "bg-rose-100 text-rose-700" },
};
const PADRAO = { rotulo: "Aviso", icone: ShieldAlert, cor: "bg-slate-100 text-slate-600" };

/** O campo `data` guarda JSON técnico; só a reserva interessa na tela. */
function reservaDoAviso(aviso: Aviso): string | null {
  if (!aviso.data) return null;
  try {
    const corpo = JSON.parse(aviso.data);
    return typeof corpo?.reservationId === "string" ? corpo.reservationId : null;
  } catch {
    return null;
  }
}

export default function AvisosPage() {
  const [avisos, setAvisos] = useState<Aviso[]>([]);
  const [naoLidos, setNaoLidos] = useState(0);
  const [carregando, setCarregando] = useState(true);
  const [soNaoLidos, setSoNaoLidos] = useState(false);
  const [salvando, setSalvando] = useState(false);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest(`/api/notifications${soNaoLidos ? "?naoLidos=1" : ""}`);
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setAvisos(dados.avisos ?? []);
      setNaoLidos(dados.naoLidos ?? 0);
    } catch {
      toast.error("Erro ao carregar os avisos");
    } finally {
      setCarregando(false);
    }
  }, [soNaoLidos]);

  useEffect(() => { carregar(); }, [carregar]);

  async function marcar(ids?: string[]) {
    setSalvando(true);
    try {
      const res = await apiRequest("/api/notifications", {
        method: "POST",
        body: JSON.stringify(ids ? { ids } : { todos: true }),
      });
      if (!res.ok) throw new Error();
      await carregar();
    } catch {
      toast.error("Não foi possível marcar como lido");
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="max-w-3xl mx-auto pb-12">
      <div className="flex items-start justify-between gap-3 mb-5 pt-1">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Avisos</h1>
          <p className="text-sm text-slate-400">
            {naoLidos > 0 ? `${naoLidos} aviso(s) sem ler` : "Nenhum aviso pendente"}
          </p>
        </div>
        {naoLidos > 0 && (
          <button onClick={() => marcar()} disabled={salvando} className="btn-primary py-2 px-4 text-sm disabled:opacity-60">
            {salvando ? <Loader2 size={15} className="animate-spin" /> : <CheckCheck size={15} />}
            Marcar todos
          </button>
        )}
      </div>

      <div className="flex gap-2 mb-4">
        {[["", "Todos"], ["1", "Sem ler"]].map(([valor, nome]) => (
          <button
            key={nome}
            onClick={() => setSoNaoLidos(valor === "1")}
            className={cn("rounded-xl px-3 py-1.5 text-xs font-medium transition",
              soNaoLidos === (valor === "1") ? "bg-slate-900 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200")}
          >
            {nome}
          </button>
        ))}
      </div>

      {carregando ? (
        <div className="space-y-3">{[...Array(3)].map((_, i) => <div key={i} className="skeleton h-20 rounded-2xl" />)}</div>
      ) : avisos.length === 0 ? (
        <div className="card text-center py-12">
          <Bell size={36} className="mx-auto text-slate-200 mb-3" />
          <p className="text-slate-400 font-medium">
            {soNaoLidos ? "Nada sem ler." : "Nenhum aviso registrado até agora."}
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {avisos.map((aviso, i) => {
            const tipo = TIPO[aviso.type] ?? PADRAO;
            const Icone = tipo.icone;
            const reservaId = reservaDoAviso(aviso);
            const lido = !!aviso.readAt;
            return (
              <motion.div
                key={aviso.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: Math.min(i, 8) * 0.03 }}
                className={cn("card flex items-start gap-3", lido && "opacity-60")}
              >
                <span className={cn("h-8 w-8 flex-shrink-0 rounded-xl flex items-center justify-center", tipo.cor)}>
                  <Icone size={15} />
                </span>
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-semibold text-slate-900">{aviso.title}</p>
                    <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">{tipo.rotulo}</span>
                    {!lido && <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-label="Sem ler" />}
                  </div>
                  <p className="text-sm text-slate-600 mt-0.5">{aviso.message}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
                    <span>{formatDateTime(aviso.createdAt)}</span>
                    {reservaId && (
                      <Link href={`/reservations/${reservaId}`} className="text-blue-600 hover:underline font-medium">
                        Abrir reserva
                      </Link>
                    )}
                    {!lido && (
                      <button onClick={() => marcar([aviso.id])} disabled={salvando} className="hover:underline">
                        Marcar como lido
                      </button>
                    )}
                  </div>
                </div>
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
}

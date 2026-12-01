"use client";

/**
 * Conciliação: o dinheiro que não fecha.
 *
 * Quando entrava valor a mais, a menos ou fora do padrão, o sistema recusava a
 * baixa automática — e com razão. O problema era não existir nenhuma tela para
 * resolver depois: a reserva ficava em "conferência" e ninguém tinha onde ver
 * nem o que fazer.
 *
 * Cada linha diz o MOTIVO e O QUE FAZER. A tela não resolve sozinha, de
 * propósito: divergência de dinheiro se resolve olhando o extrato, e o que o
 * sistema pode fazer é dizer exatamente o que olhar.
 */

import { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowRight, CheckCircle2, HelpCircle, Scale } from "lucide-react";
import Link from "next/link";
import toast from "react-hot-toast";
import { apiRequest } from "@/hooks/useAuth";
import { cn, formatCurrency } from "@/lib/utils";

type Tipo = "EM_CONFERENCIA" | "RECEBIDO_A_MAIS" | "PAGA_SEM_RECEBIMENTO" | "SEM_RESERVA";

interface Linha {
  tipo: Tipo;
  reservaId: string | null;
  code: string | null;
  hospede: string | null;
  telefone: string | null;
  imovel: string | null;
  total: number | null;
  recebido: number;
  diferenca: number;
  paymentStatus: string | null;
  status: string | null;
  motivo: string;
  oQueFazer: string;
  lancamentos: { id: string; categoria: string; descricao: string; valor: number; pago: boolean }[];
}

interface Resumo {
  total: number;
  emConferencia: { quantidade: number; valor: number };
  recebidoAMais: { quantidade: number; valor: number };
  pagaSemRecebimento: { quantidade: number; valor: number };
  semReserva: { quantidade: number; valor: number };
}

const TIPO: Record<Tipo, { rotulo: string; cor: string; borda: string }> = {
  EM_CONFERENCIA: { rotulo: "Em conferência", cor: "bg-amber-100 text-amber-800", borda: "border-amber-200" },
  RECEBIDO_A_MAIS: { rotulo: "Recebido a mais", cor: "bg-rose-100 text-rose-800", borda: "border-rose-200" },
  PAGA_SEM_RECEBIMENTO: { rotulo: "Paga sem recebimento", cor: "bg-orange-100 text-orange-800", borda: "border-orange-200" },
  SEM_RESERVA: { rotulo: "Sem reserva", cor: "bg-slate-200 text-slate-700", borda: "border-slate-200" },
};

export default function ConciliacaoPage() {
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [resumo, setResumo] = useState<Resumo | null>(null);
  const [filtro, setFiltro] = useState<Tipo | "">("");
  const [carregando, setCarregando] = useState(true);

  const carregar = useCallback(async () => {
    setCarregando(true);
    try {
      const res = await apiRequest("/api/conciliacao");
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error);
      setLinhas(dados.linhas ?? []);
      setResumo(dados.resumo ?? null);
    } catch (erro) {
      toast.error(erro instanceof Error && erro.message ? erro.message : "Erro ao carregar a conciliação");
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => { carregar(); }, [carregar]);

  const visiveis = filtro ? linhas.filter(linha => linha.tipo === filtro) : linhas;

  const fichas: { tipo: Tipo; rotulo: string; dado: { quantidade: number; valor: number } | undefined; cor: string }[] = [
    { tipo: "EM_CONFERENCIA", rotulo: "Em conferência", dado: resumo?.emConferencia, cor: "text-amber-600" },
    { tipo: "RECEBIDO_A_MAIS", rotulo: "Recebido a mais", dado: resumo?.recebidoAMais, cor: "text-rose-600" },
    { tipo: "PAGA_SEM_RECEBIMENTO", rotulo: "Paga sem receber", dado: resumo?.pagaSemRecebimento, cor: "text-orange-600" },
    { tipo: "SEM_RESERVA", rotulo: "Sem reserva", dado: resumo?.semReserva, cor: "text-slate-600" },
  ];

  return (
    <div className="max-w-4xl mx-auto pb-16">
      <div className="mb-5 pt-1">
        <h1 className="text-2xl font-bold text-slate-900">Conciliação</h1>
        <p className="text-sm text-slate-400">
          O dinheiro que não fecha, com o motivo e o que fazer em cada caso.
        </p>
      </div>

      {carregando ? (
        <div className="space-y-3">{[...Array(3)].map((_, i) => <div key={i} className="skeleton h-24 rounded-2xl" />)}</div>
      ) : linhas.length === 0 ? (
        <div className="card text-center py-14">
          <CheckCircle2 size={40} className="mx-auto text-emerald-200 mb-3" />
          <p className="font-semibold text-slate-700">Está tudo fechando.</p>
          <p className="text-sm text-slate-400 mt-1">
            Nenhuma reserva em conferência, nenhum valor sobrando e nenhum recebimento solto.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
            {fichas.map(({ tipo, rotulo, dado, cor }) => (
              <button
                key={tipo}
                onClick={() => setFiltro(filtro === tipo ? "" : tipo)}
                className={cn("rounded-2xl border px-3 py-2.5 text-left transition",
                  filtro === tipo ? "border-slate-900 bg-slate-50" : "border-slate-100 bg-white hover:border-slate-300")}
              >
                <p className="text-[10px] uppercase tracking-wide text-slate-400">{rotulo}</p>
                <p className={cn("font-bold text-base", cor)}>{dado?.quantidade ?? 0}</p>
                {!!dado?.valor && <p className="text-[10px] text-slate-400">{formatCurrency(dado.valor)}</p>}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {visiveis.map((linha, i) => {
              const tipo = TIPO[linha.tipo];
              return (
                <motion.div
                  key={(linha.reservaId ?? "solto") + "-" + i}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: Math.min(i, 8) * 0.02 }}
                  className={cn("card border", tipo.borda)}
                >
                  <div className="flex flex-wrap items-center gap-2 mb-1">
                    <span className={cn("rounded-full px-2 py-0.5 text-[10px] font-bold uppercase", tipo.cor)}>
                      {tipo.rotulo}
                    </span>
                    {linha.reservaId ? (
                      <Link href={`/reservations/${linha.reservaId}`} className="font-semibold text-slate-900 hover:underline">
                        {linha.hospede}
                      </Link>
                    ) : (
                      <span className="font-semibold text-slate-900">Recebimento solto</span>
                    )}
                    {linha.code && <span className="text-[11px] font-mono text-slate-400">{linha.code}</span>}
                    {linha.imovel && <span className="text-xs text-slate-500">{linha.imovel}</span>}
                    <span className={cn("ml-auto font-bold text-sm",
                      linha.diferenca > 0 ? "text-rose-600" : linha.diferenca < 0 ? "text-orange-600" : "text-slate-700")}>
                      {linha.diferenca > 0 ? "+" : ""}{formatCurrency(linha.diferenca)}
                    </span>
                  </div>

                  {linha.total !== null && (
                    <p className="text-xs text-slate-500">
                      total {formatCurrency(linha.total)} · recebido {formatCurrency(linha.recebido)}
                      {linha.paymentStatus && ` · pagamento ${linha.paymentStatus}`}
                    </p>
                  )}

                  <p className="mt-2 text-sm text-slate-800 inline-flex items-start gap-1.5">
                    <AlertTriangle size={13} className="mt-0.5 flex-shrink-0 text-amber-500" />
                    {linha.motivo}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 inline-flex items-start gap-1.5">
                    <HelpCircle size={12} className="mt-0.5 flex-shrink-0 text-slate-400" />
                    {linha.oQueFazer}
                  </p>

                  {linha.lancamentos.length > 0 && (
                    <div className="mt-2 rounded-xl bg-slate-50 px-3 py-2">
                      <p className="text-[10px] uppercase tracking-wide text-slate-400 mb-1">Lançamentos</p>
                      {linha.lancamentos.map(lancamento => (
                        <p key={lancamento.id} className="text-[11px] text-slate-600 flex items-center gap-2">
                          <span className={cn("inline-block h-1.5 w-1.5 rounded-full",
                            lancamento.pago ? "bg-emerald-500" : "bg-slate-300")} />
                          <span className="flex-1 truncate">{lancamento.descricao}</span>
                          <span className="font-mono">{formatCurrency(lancamento.valor)}</span>
                        </p>
                      ))}
                    </div>
                  )}

                  <div className="mt-2 flex flex-wrap gap-3">
                    {linha.reservaId && (
                      <Link href={`/reservations/${linha.reservaId}`}
                        className="text-[11px] font-semibold text-brand-600 hover:underline inline-flex items-center gap-1">
                        Abrir a reserva <ArrowRight size={11} />
                      </Link>
                    )}
                    <Link href="/financial"
                      className="text-[11px] font-semibold text-slate-500 hover:underline inline-flex items-center gap-1">
                      Ver no financeiro <ArrowRight size={11} />
                    </Link>
                    {linha.telefone && (
                      <a href={`https://wa.me/55${linha.telefone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer"
                        className="text-[11px] font-semibold text-green-600 hover:underline">
                        Falar com o hóspede
                      </a>
                    )}
                  </div>
                </motion.div>
              );
            })}
          </div>

          <p className="mt-4 text-[11px] text-slate-400 inline-flex items-start gap-1.5">
            <Scale size={12} className="mt-0.5 flex-shrink-0" />
            Estorno e devolução são feitos no gateway de pagamento, nunca por aqui: o sistema registra o que
            aconteceu, não movimenta dinheiro.
          </p>
        </>
      )}
    </div>
  );
}

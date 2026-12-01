"use client";

/**
 * Pesquisa de satisfação do hóspede.
 *
 * A mensagem de check-out já era enviada: é onde a pergunta cabe. Esta página
 * é o único lugar onde o link cai, e o link leva só o escopo `review:write` —
 * não dá para pagar nem fazer check-in por aqui.
 *
 * Três telas num arquivo: pedindo, agradecendo e explicando quando o link não
 * serve mais. Hóspede que já respondeu e clica de novo pode corrigir a nota.
 */

import { useCallback, useEffect, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import { Loader2, Star } from "lucide-react";

interface Reserva {
  code: string; hospede: string; imovel: string; cidade: string; checkIn: string; checkOut: string;
}

const NOTAS = [
  { valor: 1, rotulo: "Ruim" },
  { valor: 2, rotulo: "Fraco" },
  { valor: 3, rotulo: "Razoável" },
  { valor: 4, rotulo: "Bom" },
  { valor: 5, rotulo: "Ótimo" },
];

const dia = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { timeZone: "UTC", day: "2-digit", month: "long" });

export default function AvaliarPage() {
  const params = useParams<{ code: string }>();
  const query = useSearchParams();
  const token = query.get("access_token") ?? "";
  const code = String(params.code ?? "").toUpperCase();

  const [reserva, setReserva] = useState<Reserva | null>(null);
  const [nota, setNota] = useState(0);
  const [comentario, setComentario] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [pronto, setPronto] = useState(false);
  const [erro, setErro] = useState("");

  const url = useCallback(
    () => `/api/public/review/${encodeURIComponent(code)}?access_token=${encodeURIComponent(token)}`,
    [code, token],
  );

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(url(), { cache: "no-store" });
        const dados = await res.json();
        if (!res.ok) throw new Error(dados.error || "Este link não está mais válido.");
        setReserva(dados.reserva);
        if (dados.resposta) {
          setNota(dados.resposta.nota ?? 0);
          setComentario(dados.resposta.comentario ?? "");
        }
      } catch (e) {
        setErro(e instanceof Error ? e.message : "Este link não está mais válido.");
      } finally {
        setCarregando(false);
      }
    })();
  }, [url]);

  async function enviar() {
    if (!nota) return;
    setEnviando(true);
    setErro("");
    try {
      const res = await fetch(url(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nota, comentario: comentario.trim() || undefined }),
      });
      const dados = await res.json();
      if (!res.ok) throw new Error(dados.error || "Não foi possível registrar.");
      setPronto(true);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível registrar.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <main className="min-h-screen bg-slate-50 flex items-center justify-center p-5">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-sm border border-slate-100 p-6">
        {carregando ? (
          <div className="flex items-center justify-center py-10 text-slate-400">
            <Loader2 size={20} className="animate-spin" />
          </div>
        ) : pronto ? (
          <div className="text-center py-6">
            <div className="mx-auto mb-3 h-12 w-12 rounded-2xl bg-emerald-100 flex items-center justify-center">
              <Star size={22} className="fill-emerald-600 text-emerald-600" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">Obrigado!</h1>
            <p className="text-sm text-slate-500 mt-1">
              Sua avaliação foi registrada. Se quiser mudar algo, pode voltar por este mesmo link.
            </p>
          </div>
        ) : !reserva ? (
          <div className="text-center py-6">
            <h1 className="text-lg font-bold text-slate-900">Link indisponível</h1>
            <p className="text-sm text-slate-500 mt-1">{erro || "Este link não está mais válido."}</p>
            <p className="text-xs text-slate-400 mt-3">
              Se quiser falar com a gente, responda a mensagem no WhatsApp.
            </p>
          </div>
        ) : (
          <>
            <h1 className="text-xl font-bold text-slate-900">Como foi sua estadia?</h1>
            <p className="text-sm text-slate-500 mt-1">
              {reserva.hospede}, você ficou em <strong>{reserva.imovel}</strong>, em {reserva.cidade},
              de {dia(reserva.checkIn)} a {dia(reserva.checkOut)}.
            </p>

            <div className="mt-5 grid grid-cols-5 gap-1.5">
              {NOTAS.map(({ valor, rotulo }) => (
                <button
                  key={valor}
                  onClick={() => setNota(valor)}
                  aria-pressed={nota === valor}
                  aria-label={`${valor} — ${rotulo}`}
                  className={`rounded-2xl py-3 flex flex-col items-center gap-1 border transition ${
                    nota >= valor
                      ? "border-amber-300 bg-amber-50"
                      : "border-slate-200 bg-white hover:border-slate-300"
                  }`}
                >
                  <Star
                    size={20}
                    className={nota >= valor ? "fill-amber-500 text-amber-500" : "text-slate-300"}
                  />
                  <span className={`text-[10px] font-medium ${nota === valor ? "text-amber-700" : "text-slate-400"}`}>
                    {rotulo}
                  </span>
                </button>
              ))}
            </div>

            <label className="block mt-4">
              <span className="text-xs font-medium text-slate-600">Quer contar mais? (opcional)</span>
              <textarea
                value={comentario}
                onChange={e => setComentario(e.target.value)}
                maxLength={1500}
                rows={4}
                placeholder="O que foi bom, o que podia melhorar"
                className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-slate-400 resize-y"
              />
            </label>

            {erro && <p className="mt-2 text-sm text-rose-600">{erro}</p>}

            <button
              onClick={enviar}
              disabled={enviando || !nota}
              className="mt-4 w-full rounded-xl bg-slate-900 py-3 text-sm font-semibold text-white disabled:opacity-40 inline-flex items-center justify-center gap-2"
            >
              {enviando && <Loader2 size={15} className="animate-spin" />}
              {nota ? "Enviar avaliação" : "Escolha uma nota"}
            </button>

            <p className="mt-3 text-center text-[11px] text-slate-400">
              Reservas Ita · sua resposta vai só para a administração
            </p>
          </>
        )}
      </div>
    </main>
  );
}

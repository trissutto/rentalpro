/**
 * Régua automática de WhatsApp.
 *
 * Os textos saíram daqui para `lib/message-templates.ts` — eram uma segunda
 * cópia, separada da de `lib/whatsapp.ts`, e as duas iam divergindo. O envio
 * também era duplicado: esta rota tinha o seu próprio `fetch` para a API.
 *
 * Uma regra não mudou e não deve mudar: só se marca `waMsg*` quando a mensagem
 * saiu de verdade. Sem credencial configurada o envio é simulado, e marcar
 * nesse caso daria a mensagem como entregue para sempre, sem nunca ter saído.
 */
import { createGuestLink } from "@/lib/guest-access";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { checkCronSecret } from "@/lib/cron-auth";
import { enviarWhatsApp, formatCurrency, formatDate } from "@/lib/whatsapp";
import { loadTemplates, renderTemplate } from "@/lib/message-templates";

function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function addDays(d: Date, n: number) {
  const r = new Date(d);
  r.setDate(r.getDate() + n);
  return r;
}

export async function GET(req: NextRequest) {
  // Simple secret header auth for cron security
  const secret = req.headers.get("x-cron-secret") || new URL(req.url).searchParams.get("secret");
  const denied = checkCronSecret(secret);
  if (denied) return denied;

  const textos = await loadTemplates(key => prisma.setting.findUnique({ where: { key } }));
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000";

  /** Monta pelo modelo e manda. Envio simulado NÃO conta como enviado aqui. */
  async function mandar(modelo: string, phone: string, valores: Record<string, string | number | undefined | null>) {
    const resultado = await enviarWhatsApp(phone, renderTemplate(textos[modelo], valores));
    return resultado.ok && !resultado.simulado;
  }

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const twoDaysAhead = addDays(today, 2);

  const results = {
    bookingConfirmations: 0,
    checkInReminders: 0,
    checkoutMessages: 0,
    errors: [] as string[],
  };

  // 1. Pagamento confirmado — reservas pagas que ainda não foram avisadas
  const newReservations = await prisma.reservation.findMany({
    where: { status: "CONFIRMED", paymentStatus: "PAID", waMsgBooking: false, guestPhone: { not: null } },
    include: { property: { select: { name: true, checkInTime: true, checkOutTime: true } } },
  });

  for (const r of newReservations) {
    if (!r.guestPhone) continue;
    const ok = await mandar("pagamento_confirmado", r.guestPhone, {
      hospede: r.guestName,
      imovel: r.property.name,
      checkin: formatDate(r.checkIn),
      horaCheckin: r.property.checkInTime || "14:00",
      checkout: formatDate(r.checkOut),
      horaCheckout: r.property.checkOutTime || "12:00",
      noites: r.nights,
      total: formatCurrency(r.totalAmount),
      codigo: r.code,
      linkCheckin: createGuestLink(r, `/checkin/${r.code}`, baseUrl),
      linkContrato: createGuestLink(r, `/api/public/contract/${r.code}`, baseUrl),
    });
    if (ok) {
      await prisma.reservation.update({ where: { id: r.id }, data: { waMsgBooking: true } });
      results.bookingConfirmations++;
    } else {
      results.errors.push(`Booking msg failed for ${r.code}`);
    }
  }

  // 2. Lembrete de check-in — 2 dias antes
  const reminderReservations = await prisma.reservation.findMany({
    where: {
      status: { in: ["CONFIRMED", "CHECKED_IN"] },
      waMsgReminder: false,
      guestPhone: { not: null },
      checkIn: { gte: twoDaysAhead, lt: addDays(twoDaysAhead, 1) },
    },
    include: { property: { select: { name: true, address: true, checkInTime: true } } },
  });

  for (const r of reminderReservations) {
    if (!r.guestPhone) continue;
    const ok = await mandar("lembrete_checkin", r.guestPhone, {
      hospede: r.guestName,
      imovel: r.property.name,
      checkin: formatDate(r.checkIn),
      horaCheckin: r.property.checkInTime || "14:00",
      endereco: r.property.address,
      linkCheckin: createGuestLink(r, `/checkin/${r.code}`, baseUrl),
    });
    if (ok) {
      await prisma.reservation.update({ where: { id: r.id }, data: { waMsgReminder: true } });
      results.checkInReminders++;
    } else {
      results.errors.push(`Reminder msg failed for ${r.code}`);
    }
  }

  // 3. Mensagem de check-out — hoje é o dia da saída
  const checkoutReservations = await prisma.reservation.findMany({
    where: {
      status: { in: ["CONFIRMED", "CHECKED_IN"] },
      waMsgCheckout: false,
      guestPhone: { not: null },
      checkOut: { gte: today, lt: addDays(today, 1) },
    },
    include: { property: { select: { name: true, checkOutTime: true } } },
  });

  for (const r of checkoutReservations) {
    if (!r.guestPhone) continue;
    const ok = await mandar("checkout", r.guestPhone, {
      hospede: r.guestName,
      imovel: r.property.name,
      horaCheckout: r.property.checkOutTime || "12:00",
      // A pesquisa vai com escopo próprio e mais nenhum: um link que só pede
      // uma nota não precisa carregar permissão de pagamento nem de check-in.
      linkPesquisa: `👉 ${createGuestLink(r, `/avaliar/${r.code}`, baseUrl, ["review:write"])}`,
    });
    if (ok) {
      await prisma.reservation.update({ where: { id: r.id }, data: { waMsgCheckout: true } });
      results.checkoutMessages++;
    } else {
      results.errors.push(`Checkout msg failed for ${r.code}`);
    }
  }

  // 4. Parcelas: lembrete 3 dias antes (hóspede) e aviso de atraso (administração)
  const threeDaysAhead = addDays(today, 3);
  const adminPhone = process.env.ADMIN_WHATSAPP_PHONE || "";

  let installmentReminders = 0;
  let installmentOverdueAlerts = 0;

  try {
    const reservationsWithPlans = await prisma.reservation.findMany({
      where: {
        installmentData: { not: null },
        status: { notIn: ["CANCELLED", "CANCELED", "CHECKED_OUT", "PAYMENT_REVIEW"] },
        paymentStatus: { not: "REVIEW" },
      },
      select: { id: true, code: true, checkOut: true, guestName: true, guestPhone: true, installmentData: true },
    });

    for (const r of reservationsWithPlans) {
      if (!r.installmentData) continue;
      let plan: { items?: Record<string, unknown>[] };
      try { plan = JSON.parse(r.installmentData); } catch { continue; }
      let planChanged = false;

      for (const item of (plan.items ?? []) as Record<string, unknown>[]) {
        if (item.paid) continue;
        const bruto = String(item.dueDate ?? "");
        if (!bruto) continue;
        const dueDate = new Date(bruto.length === 10 ? bruto + "T12:00:00" : bruto);
        if (Number.isNaN(dueDate.getTime())) continue;

        // Lembrete 3 dias antes — vai para o hóspede
        if (!item.reminderSent && isSameDay(dueDate, threeDaysAhead) && r.guestPhone) {
          const ok = await mandar("cobranca_parcela", r.guestPhone, {
            hospede: r.guestName,
            codigo: r.code,
            parcela: String(item.label ?? ""),
            valor: formatCurrency(Number(item.amount) || 0),
            vencimento: formatDate(dueDate),
            linkPagamento: createGuestLink(r, `/pagar/${r.code}`, baseUrl),
          });
          if (ok) {
            item.reminderSent = true;
            planChanged = true;
            installmentReminders++;
          } else {
            results.errors.push(`Installment reminder failed: ${r.code} seq ${item.seq}`);
          }
        }

        // Aviso de atraso — vai para a administração
        if (dueDate < today && !item.overdueAlertSent && adminPhone) {
          const dias = Math.floor((today.getTime() - dueDate.getTime()) / 86_400_000);
          const ok = await mandar("alerta_parcela_vencida", adminPhone, {
            codigo: r.code,
            hospede: r.guestName,
            parcela: String(item.label ?? ""),
            valor: formatCurrency(Number(item.amount) || 0),
            vencimento: formatDate(dueDate),
            atraso: `${dias} dia${dias > 1 ? "s" : ""} atrás`,
            linkPainel: `${baseUrl}/payments`,
          });
          if (ok) {
            item.overdueAlertSent = true;
            planChanged = true;
            installmentOverdueAlerts++;
          }
        }
      }

      if (planChanged) {
        await prisma.$transaction(async tx => {
          await tx.$executeRawUnsafe("UPDATE reservations SET id = id WHERE id = ?", r.id);
          const current = await tx.reservation.findUnique({ where: { id: r.id }, select: { installmentData: true } });
          if (!current?.installmentData) return;
          const fresh = JSON.parse(current.installmentData);
          for (const item of fresh.items ?? []) {
            const sent = plan.items?.find((candidate: Record<string, unknown>) => candidate.seq === item.seq);
            if (sent?.reminderSent) item.reminderSent = true;
            if (sent?.overdueAlertSent) item.overdueAlertSent = true;
          }
          await tx.reservation.update({ where: { id: r.id }, data: { installmentData: JSON.stringify(fresh) } });
        });
      }
    }
  } catch (err) {
    console.error("Installment reminder error:", err);
    results.errors.push("Installment reminders failed: " + String(err));
  }

  console.log("WhatsApp cron completed:", { ...results, installmentReminders, installmentOverdueAlerts });
  return NextResponse.json({ ok: true, ...results, installmentReminders, installmentOverdueAlerts });
}

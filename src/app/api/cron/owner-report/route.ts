import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { sendMail } from "@/lib/email";
import { checkCronSecret } from "@/lib/cron-auth";
import { format, subMonths } from "date-fns";
import { ptBR } from "date-fns/locale";
import { GUEST_INCOME_CATEGORIES } from "@/lib/reservation-finance";

export async function GET(req: NextRequest) {
  try {
    // Verify cron secret
    const denied = checkCronSecret(req.headers.get("x-cron-secret"));
    if (denied) return denied;

    // Get month from query params or use previous month
    const { searchParams } = new URL(req.url);
    let monthParam = searchParams.get("month");
    if (monthParam && !/^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam)) {
      return NextResponse.json({ error: "Mês inválido. Use AAAA-MM." }, { status: 400 });
    }
    const settings = await prisma.setting.findMany({
      where: { key: { in: ["smtp_host", "smtp_port", "smtp_user", "smtp_pass", "smtp_from"] } },
    });
    const smtp = Object.fromEntries(settings.map(setting => [setting.key, setting.value]));
    const port = Number(smtp.smtp_port || "465");
    if (!smtp.smtp_host || !smtp.smtp_user || !smtp.smtp_pass || !Number.isInteger(port) || port < 1 || port > 65535) {
      return NextResponse.json({ error: "Configuração SMTP incompleta ou inválida", ownersSent: 0 }, { status: 503 });
    }

    let targetDate: Date;
    if (monthParam) {
      const [year, month] = monthParam.split("-");
      targetDate = new Date(parseInt(year), parseInt(month) - 1, 1);
    } else {
      targetDate = subMonths(new Date(), 1);
    }

    const monthStart = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth(),
      1
    );
    const monthEnd = new Date(
      targetDate.getFullYear(),
      targetDate.getMonth() + 1,
      0,
      23,
      59,
      59
    );

    const monthName = format(monthStart, "MMMM yyyy", { locale: ptBR });

    // Get all active OWNER users
    const owners = await prisma.user.findMany({
      where: {
        role: "OWNER",
        active: true,
      },
      select: {
        id: true,
        email: true,
        name: true,
      },
    });

    let ownersSent = 0;
    const errors: string[] = [];

    // Process each owner
    for (const owner of owners) {
      try {
        // Get owner's properties
        const properties = await prisma.property.findMany({
          where: {
            ownerId: owner.id,
            active: true,
          },
          select: {
            id: true,
            name: true,
          },
        });

        // Collect data for each property
        const propertyData: Array<{
          name: string;
          reservas: number;
          receitaBruta: number;
          repasses: number;
          despesas: number;
          saldoPeriodo: number;
        }> = [];

        for (const property of properties) {
          // Count reservations
          const reservasCount = await prisma.reservation.count({
            where: {
              propertyId: property.id,
              checkIn: { gte: monthStart },
              checkOut: { lte: monthEnd },
              status: { in: ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"] },
            },
          });

          // Get income transactions
          const incomeTransactions = await prisma.financialTransaction.aggregate({
            where: {
              propertyId: property.id,
              type: "INCOME",
              // Somava so RESERVATION_INCOME: reserva paga em parcelas
              // aparecia no extrato do proprietario como se nada tivesse
              // entrado, porque cada baixa de parcela e uma linha INSTALLMENT.
              category: { in: [...GUEST_INCOME_CATEGORIES] },
              createdAt: {
                gte: monthStart,
                lte: monthEnd,
              },
            },
            _sum: { amount: true },
          });

          // Get commission transactions
          const commissionTransactions = await prisma.financialTransaction.aggregate({
            where: {
              propertyId: property.id,
              type: "EXPENSE",
              category: "OWNER_REPASSE",
              createdAt: {
                gte: monthStart,
                lte: monthEnd,
              },
            },
            _sum: { amount: true },
          });

          // Get expense transactions
          const expenseTransactions = await prisma.financialTransaction.aggregate({
            where: {
              propertyId: property.id,
              type: "EXPENSE",
              category: { not: "OWNER_REPASSE" },
              createdAt: {
                gte: monthStart,
                lte: monthEnd,
              },
            },
            _sum: { amount: true },
          });

          const receitaBruta = incomeTransactions._sum.amount || 0;
          const repasses = commissionTransactions._sum.amount || 0;
          const despesas = expenseTransactions._sum.amount || 0;
          const saldoPeriodo = receitaBruta - repasses - despesas;

          propertyData.push({
            name: property.name,
            reservas: reservasCount,
            receitaBruta,
            repasses,
            despesas,
            saldoPeriodo,
          });
        }

        // Build HTML email
        const htmlContent = buildOwnerReportEmail(owner.name, monthName, propertyData);

        // Send email
        await sendMail({
          host: smtp.smtp_host,
          port,
          user: smtp.smtp_user,
          pass: smtp.smtp_pass,
          from: smtp.smtp_from || `Reservas Ita <${smtp.smtp_user}>`,
          to: owner.email,
          subject: `Relatório Mensal - ${monthName}`,
          html: htmlContent,
        });

        ownersSent++;
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        errors.push(`Erro processando ${owner.email}: ${errorMsg}`);
      }
    }

    return NextResponse.json({
      ok: errors.length === 0,
      ownersSent,
      errors,
    }, { status: errors.length ? 502 : 200 });
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error("Owner report cron error:", error);
    return NextResponse.json(
      { error: errorMsg },
      { status: 500 }
    );
  }
}

function buildOwnerReportEmail(
  ownerName: string,
  month: string,
  propertyData: Array<{
    name: string;
    reservas: number;
    receitaBruta: number;
    repasses: number;
    despesas: number;
    saldoPeriodo: number;
  }>
): string {
  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat("pt-BR", {
      style: "currency",
      currency: "BRL",
    }).format(value);
  };

  const totalReceita = propertyData.reduce((sum, p) => sum + p.receitaBruta, 0);
  const totalRepasses = propertyData.reduce((sum, p) => sum + p.repasses, 0);
  const totalDespesas = propertyData.reduce((sum, p) => sum + p.despesas, 0);
  const totalSaldoPeriodo = propertyData.reduce(
    (sum, p) => sum + p.saldoPeriodo,
    0
  );

  const propertyRows = propertyData
    .map(
      (p) => `
    <tr>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: left;">${p.name}</td>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: center;">${p.reservas}</td>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right;">${formatCurrency(p.receitaBruta)}</td>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right; color: #dc2626;">-${formatCurrency(p.repasses)}</td>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right; color: #dc2626;">-${formatCurrency(p.despesas)}</td>
      <td style="padding: 12px; border-bottom: 1px solid #e5e7eb; text-align: right; font-weight: bold; color: #16a34a;">${formatCurrency(p.saldoPeriodo)}</td>
    </tr>
  `
    )
    .join("");

  return `
<!DOCTYPE html>
<html>
  <head>
    <meta charset="UTF-8">
    <style>
      body {
        font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
        background-color: #f3f4f6;
        margin: 0;
        padding: 20px;
      }
      .container {
        max-width: 900px;
        margin: 0 auto;
        background-color: white;
        border-radius: 8px;
        box-shadow: 0 1px 3px rgba(0, 0, 0, 0.1);
        overflow: hidden;
      }
      .header {
        background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
        color: white;
        padding: 40px 20px;
        text-align: center;
      }
      .header h1 {
        margin: 0;
        font-size: 28px;
        font-weight: 600;
      }
      .content {
        padding: 40px 20px;
      }
      .greeting {
        font-size: 16px;
        color: #374151;
        margin-bottom: 30px;
      }
      .section-title {
        font-size: 18px;
        font-weight: 600;
        color: #1f2937;
        margin-bottom: 20px;
        border-bottom: 2px solid #e5e7eb;
        padding-bottom: 10px;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        margin-bottom: 30px;
      }
      table th {
        background-color: #f3f4f6;
        padding: 12px;
        text-align: left;
        font-weight: 600;
        color: #374151;
        border-bottom: 2px solid #d1d5db;
      }
      .summary {
        background-color: #f9fafb;
        padding: 20px;
        border-radius: 8px;
        margin-bottom: 30px;
      }
      .summary-row {
        display: flex;
        justify-content: space-between;
        padding: 8px 0;
        border-bottom: 1px solid #e5e7eb;
      }
      .summary-row:last-child {
        border-bottom: none;
      }
      .summary-label {
        font-weight: 600;
        color: #374151;
      }
      .summary-value {
        font-weight: 600;
        color: #1f2937;
      }
      .total-row {
        background-color: #10b981;
        color: white;
        padding: 12px;
        text-align: right;
        font-weight: 700;
      }
      .footer {
        background-color: #f3f4f6;
        padding: 20px;
        text-align: center;
        color: #6b7280;
        font-size: 14px;
      }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="header">
        <h1>Relatório Mensal - ${month}</h1>
      </div>

      <div class="content">
        <p class="greeting">Olá <strong>${ownerName}</strong>,</p>
        <p class="greeting">Segue seu relatório financeiro detalhado dos imóveis referente ao mês de ${month}.</p>

        <div class="section-title">Resumo por Imóvel</div>

        <table>
          <thead>
            <tr>
              <th>Imóvel</th>
              <th>Reservas</th>
              <th>Receita Bruta</th>
              <th>Repasses registrados</th>
              <th>Despesas</th>
              <th>Saldo do Período</th>
            </tr>
          </thead>
          <tbody>
            ${propertyRows}
          </tbody>
        </table>

        <div class="section-title">Totais</div>

        <div class="summary">
          <div class="summary-row">
            <span class="summary-label">Receita Bruta Total:</span>
            <span class="summary-value">${formatCurrency(totalReceita)}</span>
          </div>
          <div class="summary-row">
            <span class="summary-label">Repasses registrados Total:</span>
            <span class="summary-value" style="color: #dc2626;">-${formatCurrency(totalRepasses)}</span>
          </div>
          <div class="summary-row">
            <span class="summary-label">Despesas Totais:</span>
            <span class="summary-value" style="color: #dc2626;">-${formatCurrency(totalDespesas)}</span>
          </div>
          <div class="summary-row" style="border: none; margin-top: 10px; padding-top: 10px; padding-bottom: 0; border-top: 2px solid #d1d5db;">
            <span class="summary-label" style="font-size: 16px;">Saldo Total do Período:</span>
            <span class="summary-value" style="font-size: 16px; color: #16a34a;">${formatCurrency(totalSaldoPeriodo)}</span>
          </div>
        </div>

        <p style="color: #6b7280; font-size: 14px; line-height: 1.6;">
          Para mais detalhes sobre suas transações, acesse sua conta no sistema de gestão de aluguel.
          Se tiver dúvidas, entre em contato com nossa equipe.
        </p>
      </div>

      <div class="footer">
        <p>Reservas Ita - Sistema de Gestão de Aluguel de Temporada</p>
        <p style="margin: 0; font-size: 12px;">Este é um email automático, por favor não responda.</p>
      </div>
    </div>
  </body>
</html>
  `;
}

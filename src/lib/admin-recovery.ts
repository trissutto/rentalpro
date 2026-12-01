/**
 * Recuperação de acesso de administrador, na subida do sistema.
 *
 * Em 01/12/2026 um administrador trocou o próprio perfil para proprietário e
 * perdeu a tela de Usuários — a única que permitiria desfazer. Sem outro
 * administrador disponível, não havia caminho de volta.
 *
 * Como funciona: com `ADMIN_RECOVERY_EMAIL` configurada, a conta daquele
 * e-mail volta a ser administradora ativa quando o sistema sobe. É só ligar a
 * variável no painel da hospedagem, esperar reiniciar, entrar, e desligar.
 *
 * Por que não existe rota HTTP nem segredo para isto: quem consegue mexer nas
 * variáveis de ambiente já controla o deploy inteiro — pode publicar qualquer
 * código. Um segredo por cima disso não protegeria nada, e um endpoint aberto
 * na internet seria mais uma porta para atacar, derrubar ou vazar em log. A
 * própria variável é a autenticação, e ela só existe dentro do servidor.
 *
 * Toda recuperação que muda algo deixa uma notificação no painel, com o perfil
 * anterior. Enquanto a variável ficar ligada, cada reinício avisa no log.
 */
import type { PrismaClient } from "@prisma/client";

export async function recuperarAdmin(prisma: PrismaClient): Promise<void> {
  const alvo = process.env.ADMIN_RECOVERY_EMAIL?.trim().toLowerCase();
  if (!alvo) return;

  try {
    const user = await prisma.user.findUnique({
      where: { email: alvo },
      select: { id: true, name: true, role: true, active: true },
    });
    if (!user) {
      console.error("[recuperacao] ADMIN_RECOVERY_EMAIL não corresponde a nenhuma conta cadastrada");
      return;
    }

    if (user.role === "ADMIN" && user.active) {
      console.warn(
        "[recuperacao] ADMIN_RECOVERY_EMAIL continua ligada e a conta já está em ordem. " +
        "Remova a variável para fechar a recuperação."
      );
      return;
    }

    // Reativar faz parte: desativar a própria conta prende do mesmo jeito que
    // rebaixar o perfil, e esta é a saída para os dois casos.
    const anterior = { role: user.role, active: user.active };
    await prisma.$transaction(async tx => {
      await tx.user.update({ where: { id: user.id }, data: { role: "ADMIN", active: true } });
      await tx.notification.create({
        data: {
          type: "ADMIN_RECOVERY",
          title: "Acesso de administrador recuperado",
          message: `A conta de ${user.name} voltou a ser administradora na subida do sistema.`,
          data: JSON.stringify({ userId: user.id, anterior, em: new Date().toISOString() }),
        },
      });
    });
    console.warn(
      `[recuperacao] perfil de ${user.name} restaurado para ADMIN ` +
      `(antes: ${anterior.role}, ativo: ${anterior.active}). Remova ADMIN_RECOVERY_EMAIL.`
    );
  } catch (error) {
    // Recuperação com problema não pode impedir o sistema de subir.
    console.error("[recuperacao] falhou:", error instanceof Error ? error.message : error);
  }
}

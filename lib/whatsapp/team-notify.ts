import { company, contact } from "../../constants/company.ts";
import { isMailConfigured, sendEmail } from "../integrations/mail.ts";
import { logger } from "../logger.ts";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface EscalatedMessageNotice {
  conversationId: string;
  customerName: string;
  customerPhone: string;
  text: string;
}

/**
 * Avisa al equipo por email que un cliente escribió en una conversación ya
 * derivada. El bot no responde esas conversaciones, así que sin este aviso el
 * mensaje solo se ve entrando al panel. Best-effort: nunca lanza.
 */
export async function notifyTeamOfEscalatedMessage(notice: EscalatedMessageNotice): Promise<void> {
  try {
    const to = process.env.MAIL_TO || contact.email;
    if (!to || !(await isMailConfigured())) return;

    const name = escapeHtml(notice.customerName);
    const subject = `WhatsApp: ${notice.customerName} escribió en una conversación derivada`;
    const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto">
      <h2 style="margin:0 0 8px">Mensaje nuevo en una conversación derivada</h2>
      <p><b>${name}</b> (${escapeHtml(notice.customerPhone)}) escribió por WhatsApp y está esperando respuesta de una persona. El bot no contesta conversaciones derivadas.</p>
      <blockquote style="margin:12px 0;padding:10px 14px;border-left:3px solid #0046EA;background:#f4f7ff">${escapeHtml(notice.text || "(mensaje sin texto)")}</blockquote>
      <p><a href="${company.url}/admin/conversations">Abrir el panel de conversaciones</a></p>
    </div>`;

    await sendEmail(to, subject, html);
  } catch (error) {
    logger.error("whatsapp.teamNotify", error);
  }
}

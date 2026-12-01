import type { ParsedMessage } from "./parser.ts";
import type { AIResponse } from "./ai-agent.ts";
import { processWithAI } from "./ai-agent.ts";
import { sendTextMessage, markAsRead } from "./sender.ts";
import {
  WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED,
  WHATSAPP_REQUIRE_LEAD_CONFIRMATION,
} from "./config.ts";
import { getDb } from "../db.ts";
import { logger } from "../logger.ts";
import { processLead } from "../integrations/index.ts";
import type { Lead } from "../schema.ts";
import { contact } from "../../constants/company.ts";
import { notifyTeamOfEscalatedMessage } from "./team-notify.ts";
import { ESCALATED_DORMANT_AFTER_MS } from "./conversation-list.ts";
import { findAttributionForConversation, stripRefCode } from "./attribution-ref.ts";

const PENDING_LEAD_STATUS = "pending_lead_confirmation";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Pasado este tiempo, el pedido de SI/NO se da por abandonado. */
const PENDING_CONFIRMATION_TTL_MS = DAY_MS;
/** En una conversación derivada, el bot acusa recibo como mucho una vez por este lapso. */
const ESCALATED_ACK_INTERVAL_MS = DAY_MS;
/** Mensajes seguidos del cliente dentro de este lapso generan un solo aviso al equipo. */
const TEAM_NOTIFY_BURST_GAP_MS = 30 * 60 * 1000;

/** Cómo se nombra cada adjunto, en el panel y en la respuesta al cliente. */
const MEDIA_LABELS: Partial<Record<ParsedMessage["messageType"], { panel: string; reply: string }>> = {
  image: { panel: "[Imagen]", reply: "tu imagen" },
  document: { panel: "[Documento]", reply: "tu archivo" },
  audio: { panel: "[Audio]", reply: "tu audio" },
};

const ESCALATED_ACK_TEXT = `Recibimos tu mensaje. Tu consulta ya está con el equipo comercial, que te va a responder por este mismo chat. Horario de atención: ${contact.hours}.`;

interface ConversationTimeline {
  /** Último mensaje anterior al actual, en cualquier dirección. */
  previousAt: Date | null;
  previousInboundAt: Date | null;
  lastOutboundAt: Date | null;
}

function isOlderThan(date: Date | null, ms: number): boolean {
  return date === null || Date.now() - date.getTime() > ms;
}

/**
 * handleIncomingMessage — punto de entrada del router de WhatsApp.
 *
 * Flujo:
 *  1. Busca o crea la conversación en DB (WaConversation).
 *  2. Persiste el mensaje entrante (WaMessage, direction: "inbound").
 *  3. Si el mensaje ya fue procesado, corta para evitar duplicados.
 *  4. Si hay confirmación pendiente de lead, procesa SI/NO sin llamar IA.
 *  5. Carga contexto, llama IA, guarda y envía respuesta.
 *  6. Si corresponde derivar, pide consentimiento antes de crear lead.
 */
export async function handleIncomingMessage(message: ParsedMessage): Promise<void> {
  const db = getDb();

  // Mark the message as read (blue ticks) — fire and forget.
  markAsRead(message.messageId).catch(() => {});

  let conversation = await db.waConversation.findUnique({
    where: { waId: message.senderPhone },
  });

  if (!conversation) {
    conversation = await db.waConversation.create({
      data: {
        waId: message.senderPhone,
        profileName: message.senderName ?? null,
        status: "active",
      },
    });
    console.info("[wa:router] Conversación nueva creada", conversation.id);
  }

  const inboundMsg = await createInboundMessage(db, conversation.id, message);
  if (!inboundMsg) return;

  // El panel ordena y detecta novedades por la fecha de la conversación: sin
  // esto, un mensaje en una conversación derivada no la subía ni refrescaba la lista.
  await db.waConversation.update({ where: { id: conversation.id }, data: { updatedAt: new Date() } });

  const initialUserText = message.body || "";

  if (conversation.status === PENDING_LEAD_STATUS || conversation.status === "escalated") {
    const timeline = await loadTimeline(db, conversation.id, inboundMsg.id);

    if (conversation.status === PENDING_LEAD_STATUS) {
      // Una confirmación vieja o una respuesta que no es SI/NO no debe trabar
      // la conversación: se retoma el flujo normal con la IA.
      const expired = isOlderThan(timeline.previousAt, PENDING_CONFIRMATION_TTL_MS);
      const handled =
        !expired && (await handlePendingLeadConfirmation(db, conversation, message.senderPhone, initialUserText));
      if (handled) return;
      conversation = await db.waConversation.update({
        where: { id: conversation.id },
        data: { status: "active" },
      });
    } else {
      const dormant = timeline.previousAt !== null && isOlderThan(timeline.previousAt, ESCALATED_DORMANT_AFTER_MS);
      if (!dormant) {
        await handleEscalatedMessage(db, conversation, message, timeline);
        return;
      }
      // Sin actividad hace días: es una consulta nueva, el bot vuelve a atender
      // y puede generar un lead propio.
      conversation = await db.waConversation.update({
        where: { id: conversation.id },
        data: { status: "active", leadCreated: false },
      });
    }
  }

  let userText = initialUserText;

  // Handle voice notes / audio messages only when explicitly enabled.
  if (message.messageType === "audio" && message.mediaId) {
    if (!WHATSAPP_AUDIO_TRANSCRIPTION_ENABLED) {
      await escalateUnreadableMedia(db, conversation, message);
      return;
    }

    try {
      const { downloadMedia, transcribeAudio } = await import("./media.ts");
      console.info(`[wa:router] Descargando y transcribiendo audio con ID ${message.mediaId}...`);

      const audioBuffer = await downloadMedia(message.mediaId);
      const transcription = await transcribeAudio(audioBuffer);

      console.info(`[wa:router] Audio transcrito: "${transcription}"`);
      userText = transcription;

      await db.waMessage.update({
        where: { id: inboundMsg.id },
        data: { body: `[Audio transcrito] ${transcription}` },
      });
    } catch (err) {
      console.error("[wa:router] Falló la transcripción del audio", err);
      await createAndSendOutbound(
        db,
        conversation.id,
        message.senderPhone,
        "Disculpá, no pude procesar tu mensaje de voz. ¿Podrías escribirme tu consulta? ✍️",
      );
      return;
    }
  }

  // Foto o documento sin texto: el bot no puede abrirlo, lo atiende una persona.
  if (!userText && (message.messageType === "image" || message.messageType === "document")) {
    await escalateUnreadableMedia(db, conversation, message);
    return;
  }

  // Skip AI processing for unsupported message types.
  if (message.messageType !== "audio" && (message.messageType === "unsupported" || !userText)) {
    await createAndSendOutbound(
      db,
      conversation.id,
      message.senderPhone,
      "Por el momento solo puedo leer mensajes de texto. ¿Podés escribirme tu consulta? ✍️",
    );
    return;
  }

  const recentMessages = await db.waMessage.findMany({
    where: { conversationId: conversation.id },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  const history = recentMessages
    .reverse()
    .slice(0, -1)
    .map((msg) => ({
      role: msg.direction === "inbound" ? ("user" as const) : ("assistant" as const),
      content: msg.body ?? "",
    }));

  // "Ref: XXXXXX" identifica el anuncio de origen; no es parte de la consulta.
  const aiResult = await processWithAI(stripRefCode(userText) || userText, history);

  // La IA se cayó: derivamos a un humano y cortamos acá. `category` y
  // `leadData` no son una clasificación real, así que armar un lead con ellos
  // produce basura ("empresa: Sin especificar", necesidad = el texto del error)
  // y además marca leadCreated, bloqueando el lead legítimo más adelante.
  if (aiResult.failed) {
    await createAndSendOutbound(db, conversation.id, message.senderPhone, aiResult.reply);
    if (conversation.status !== "escalated") {
      await db.waConversation.update({
        where: { id: conversation.id },
        data: { status: "escalated" },
      });
    }
    return;
  }

  const shouldCreateLead =
    aiResult.shouldEscalate ||
    (["cotizacion", "revendedor"].includes(aiResult.category) && hasEnoughLeadData(aiResult));

  let finalReply = aiResult.reply;
  let outboundMetadata: Record<string, unknown> | undefined;
  let pendingLead: Lead | null = null;

  if (shouldCreateLead && !conversation.leadCreated && WHATSAPP_REQUIRE_LEAD_CONFIRMATION) {
    pendingLead = await buildAttributedLead(db, aiResult, message, conversation);
    outboundMetadata = { pendingLead };
    finalReply = appendLeadConsentPrompt(aiResult.reply);
  }

  await createAndSendOutbound(
    db,
    conversation.id,
    message.senderPhone,
    finalReply,
    aiResult.category,
    outboundMetadata,
  );

  if (shouldCreateLead && !conversation.leadCreated && !WHATSAPP_REQUIRE_LEAD_CONFIRMATION) {
    try {
      const lead = await buildAttributedLead(db, aiResult, message, conversation);
      // processLead no lanza: aísla el fallo de cada destino y lo reporta en
      // `persisted`. Si no quedó guardado en ninguno, NO marcamos leadCreated,
      // porque ese flag bloquea cualquier intento posterior en la conversación.
      const { persisted } = await processLead(lead);
      if (!persisted) {
        logger.error("wa.router.leadNotPersisted", `conversacion ${conversation.id}`);
      } else {
        await db.waConversation.update({
          where: { id: conversation.id },
          data: { leadCreated: true },
        });
        console.info("[wa:router] Lead creado para conversación", conversation.id);
      }
    } catch (err) {
      console.error("[wa:router] Error creando lead", err);
    }
  }

  const updates: Record<string, unknown> = {};
  if (aiResult.category && aiResult.category !== conversation.category) {
    updates.category = aiResult.category;
  }
  if (pendingLead) {
    updates.status = PENDING_LEAD_STATUS;
  } else if (aiResult.shouldEscalate && conversation.status !== "escalated") {
    updates.status = "escalated";
  }

  if (Object.keys(updates).length > 0) {
    await db.waConversation.update({
      where: { id: conversation.id },
      data: updates,
    });
  }
}

async function createInboundMessage(db: any, conversationId: string, message: ParsedMessage) {
  try {
    return await db.waMessage.create({
      data: {
        conversationId,
        waMessageId: message.messageId,
        direction: "inbound",
        type: message.messageType,
        body: message.body || MEDIA_LABELS[message.messageType]?.panel || null,
        metadata: message.replyId ? { replyId: message.replyId } : undefined,
      },
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      console.info("[wa:router] Mensaje duplicado ignorado", message.messageId);
      return null;
    }
    throw error;
  }
}

async function createAndSendOutbound(
  db: any,
  conversationId: string,
  to: string,
  body: string,
  category?: string,
  metadata?: Record<string, unknown>,
) {
  const outboundMsg = await db.waMessage.create({
    data: {
      conversationId,
      waMessageId: `bot_${conversationId}_${Date.now()}`,
      direction: "outbound",
      type: "text",
      body,
      category: category ?? null,
      metadata,
    },
  });

  try {
    const result = await sendTextMessage(to, body);
    if (!result.success) {
      console.error("[wa:router] Error enviando mensaje a WhatsApp", result.error);
      await db.waMessage.update({
        where: { id: outboundMsg.id },
        data: { metadata: { ...(metadata ?? {}), failed: true, error: result.error || "Error al enviar" } },
      });
    }
  } catch (err) {
    console.error("[wa:router] Error inesperado enviando mensaje a WhatsApp", err);
    await db.waMessage.update({
      where: { id: outboundMsg.id },
      data: { metadata: { ...(metadata ?? {}), failed: true, error: err instanceof Error ? err.message : String(err) } },
    });
  }

  return outboundMsg;
}

async function loadTimeline(db: any, conversationId: string, currentMessageId: string): Promise<ConversationTimeline> {
  const recent: Array<{ id: string; direction: string; createdAt: Date }> = await db.waMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: 20,
  });
  const earlier = recent.filter((msg) => msg.id !== currentMessageId);
  return {
    previousAt: earlier[0]?.createdAt ?? null,
    previousInboundAt: earlier.find((msg) => msg.direction === "inbound")?.createdAt ?? null,
    lastOutboundAt: earlier.find((msg) => msg.direction === "outbound")?.createdAt ?? null,
  };
}

/**
 * Mensaje entrante en una conversación ya derivada a una persona. El bot no
 * la atiende, pero el cliente no puede quedar hablando solo: se avisa al
 * equipo y, si nadie le escribió en el último día, se le acusa recibo.
 */
async function handleEscalatedMessage(
  db: any,
  conversation: { id: string; profileName?: string | null; category?: string | null },
  message: ParsedMessage,
  timeline: ConversationTimeline,
): Promise<void> {
  if (isOlderThan(timeline.previousInboundAt, TEAM_NOTIFY_BURST_GAP_MS)) {
    await notifyTeamOfEscalatedMessage({
      conversationId: conversation.id,
      customerName: conversation.profileName || message.senderName || message.senderPhone,
      customerPhone: message.senderPhone,
      text: message.body || "",
    });
  }

  if (isOlderThan(timeline.lastOutboundAt, ESCALATED_ACK_INTERVAL_MS)) {
    await createAndSendOutbound(
      db,
      conversation.id,
      message.senderPhone,
      ESCALATED_ACK_TEXT,
      conversation.category ?? undefined,
      { escalatedAck: true },
    );
  }
}

/**
 * El cliente mandó un adjunto que el bot no puede abrir. En vez de pedirle que
 * escriba y arriesgar que no vuelva, se deriva a una persona y se avisa al equipo.
 */
async function escalateUnreadableMedia(
  db: any,
  conversation: { id: string; status: string; profileName?: string | null; category?: string | null },
  message: ParsedMessage,
): Promise<void> {
  const label = MEDIA_LABELS[message.messageType];
  await createAndSendOutbound(
    db,
    conversation.id,
    message.senderPhone,
    `Recibí ${label?.reply ?? "tu mensaje"}, pero este asistente automático no puede abrirlo. Ya le avisé al equipo comercial para que siga la conversación con vos por este mismo chat. Si podés, dejá por escrito qué necesitás así el asesor ya lo tiene.`,
    conversation.category ?? undefined,
    { unreadableMedia: message.messageType },
  );
  if (conversation.status !== "escalated") {
    await db.waConversation.update({ where: { id: conversation.id }, data: { status: "escalated" } });
  }
  await notifyTeamOfEscalatedMessage({
    conversationId: conversation.id,
    customerName: conversation.profileName || message.senderName || message.senderPhone,
    customerPhone: message.senderPhone,
    text: `${label?.panel ?? "[Adjunto]"} El cliente envió un adjunto que el bot no puede abrir. El panel no muestra archivos: pedile que lo reenvíe o que detalle la consulta por texto.`,
  });
}

/** Devuelve false cuando el texto no es un SI/NO claro: el mensaje sigue el flujo normal. */
async function handlePendingLeadConfirmation(
  db: any,
  conversation: { id: string; waId: string; profileName?: string | null; category?: string | null },
  to: string,
  text: string,
): Promise<boolean> {
  const consent = parseLeadConsent(text);
  if (consent === null) return false;

  if (consent === "yes") {
    const lead = await getPendingLead(db, conversation.id);
    if (!lead) {
      await db.waConversation.update({ where: { id: conversation.id }, data: { status: "escalated" } });
      await createAndSendOutbound(
        db,
        conversation.id,
        to,
        "No encontré el resumen anterior, pero ya dejé la conversación derivada para que la revise un especialista.",
        conversation.category ?? undefined,
      );
      return true;
    }

    try {
      const { persisted } = await processLead(lead);
      if (!persisted) throw new Error("ningún destino durable conservó el lead");
      await db.waConversation.update({
        where: { id: conversation.id },
        data: { leadCreated: true, status: "escalated" },
      });
      await createAndSendOutbound(
        db,
        conversation.id,
        to,
        "Listo, derivé tu consulta al equipo comercial de Bartez. Un especialista va a continuar la atención por este mismo canal.",
        conversation.category ?? undefined,
      );
    } catch (err) {
      console.error("[wa:router] Error creando lead confirmado", err);
      await createAndSendOutbound(
        db,
        conversation.id,
        to,
        "Tuve un problema al derivar la consulta. Ya dejé registrada la conversación para revisión humana.",
        conversation.category ?? undefined,
        { failedLeadCreation: true },
      );
    }
    return true;
  }

  await db.waConversation.update({ where: { id: conversation.id }, data: { status: "active" } });
  await createAndSendOutbound(
    db,
    conversation.id,
    to,
    "Perfecto, no envío tus datos al equipo comercial. Si querés avanzar más adelante, escribime qué necesitás y lo retomamos.",
    conversation.category ?? undefined,
  );
  return true;
}

async function getPendingLead(db: any, conversationId: string): Promise<Lead | null> {
  const messages = await db.waMessage.findMany({
    where: { conversationId },
    orderBy: { createdAt: "desc" },
    take: 10,
  });

  for (const message of messages) {
    const metadata = message.metadata as { pendingLead?: Lead } | null;
    if (metadata?.pendingLead) return metadata.pendingLead;
  }

  return null;
}

const CONSENT_YES = new Set(["si", "sii", "sip", "confirmo", "dale", "ok", "okey", "okay", "bueno", "claro", "perfecto", "listo", "autorizo", "afirmativo", "correcto", "obvio"]);
const CONSENT_NO = new Set(["no", "nop", "cancelar", "cancela", "cancelo", "negativo"]);
const CONSENT_YES_PHRASES = ["de acuerdo", "por supuesto", "esta bien"];
const CONSENT_NO_PHRASES = ["prefiero no", "mejor no"];
const CONSENT_MAX_WORDS = 4;

/**
 * Solo cuenta como respuesta un mensaje corto que arranca con un SI/NO claro.
 * "No sé cuánto sale" o "si me pasás el precio antes" son consultas, no
 * respuestas al pedido de confirmación.
 */
export function parseLeadConsent(text: string): "yes" | "no" | null {
  const words = text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0 || words.length > CONSENT_MAX_WORDS) return null;

  const phrase = words.join(" ");
  if (CONSENT_NO_PHRASES.some((item) => phrase.startsWith(item))) return "no";
  if (CONSENT_YES_PHRASES.some((item) => phrase.startsWith(item))) return "yes";
  if (CONSENT_YES.has(words[0])) return "yes";
  if (CONSENT_NO.has(words[0])) return "no";
  return null;
}

function appendLeadConsentPrompt(reply: string): string {
  const cleanReply = reply.trim();
  return `${cleanReply}\n\nPara derivarlo al equipo comercial con tus datos de WhatsApp, confirmame con "SI". Si preferís no hacerlo, respondé "NO".`;
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === "P2002",
  );
}

function hasEnoughLeadData(aiResult: AIResponse): boolean {
  if (!aiResult.leadData) return false;
  return Boolean(aiResult.leadData.empresa && aiResult.leadData.necesidad);
}

async function buildAttributedLead(
  db: any,
  aiResult: AIResponse,
  message: ParsedMessage,
  conversation: { id: string; waId: string; profileName?: string | null },
): Promise<Lead> {
  const attribution = await findAttributionForConversation(db, conversation.id);
  return { ...buildLeadFromAI(aiResult, message, conversation), ...(attribution ? { attribution } : {}) };
}

function buildLeadFromAI(
  aiResult: AIResponse,
  message: ParsedMessage,
  conversation: { id: string; waId: string; profileName?: string | null },
): Lead {
  const data = aiResult.leadData ?? {};

  return {
    empresa: data.empresa || "Sin especificar",
    nombre: conversation.profileName || "WhatsApp",
    email: `${message.senderPhone}@whatsapp.placeholder`,
    telefono: message.senderPhone,
    tipoConsulta: mapCategoryToTipoConsulta(aiResult.category),
    mensaje: `[WhatsApp] Conversación #${conversation.id}\nNecesidad: ${data.necesidad || aiResult.reply}`,
    agendarReunion: false,
    origen: "whatsapp",
    necesidad: data.necesidad,
    urgencia: data.urgencia,
    canalPreferido: "whatsapp",
    resumenIA: aiResult.reply,
  };
}

function mapCategoryToTipoConsulta(
  category?: string,
): "cotizacion" | "asesoramiento" | "cuenta" {
  switch (category) {
    case "cotizacion":
      return "cotizacion";
    case "revendedor":
    case "cuenta":
      return "cuenta";
    default:
      return "asesoramiento";
  }
}

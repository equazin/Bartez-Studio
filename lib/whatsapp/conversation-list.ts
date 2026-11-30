const CONVERSATION_LIMIT = 100;
const BOT_MESSAGE_PREFIX = "bot_";

/**
 * Una conversación derivada sin movimiento por este lapso se da por cerrada:
 * el bot la retoma si el cliente vuelve a escribir y el panel deja de marcarla
 * como pendiente de respuesta.
 */
export const ESCALATED_DORMANT_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

interface AwaitingInput {
  status: string;
  lastInboundAt: Date | null;
  /** Última respuesta escrita por una persona (no por el bot). */
  lastHumanReplyAt: Date | null;
}

/**
 * Desde cuándo un cliente espera a una persona, o null si no espera.
 * Solo aplica a conversaciones derivadas: en las demás responde el bot. Los
 * mensajes del bot (acuse de recibo, aviso de derivación) no cuentan como
 * respuesta: el cliente sigue esperando a alguien del equipo. Pasada la
 * ventana de inactividad ya no se marca: no es una espera accionable.
 */
export function resolveAwaitingSince(
  { status, lastInboundAt, lastHumanReplyAt }: AwaitingInput,
  now: number = Date.now(),
): Date | null {
  if (status !== "escalated" || !lastInboundAt) return null;
  if (lastHumanReplyAt && lastHumanReplyAt >= lastInboundAt) return null;
  if (now - lastInboundAt.getTime() > ESCALATED_DORMANT_AFTER_MS) return null;
  return lastInboundAt;
}

/**
 * Lista de conversaciones para el panel, con el último mensaje como preview y
 * `awaitingReplySince`. Tres consultas en total, sin importar cuántas
 * conversaciones haya.
 */
export async function listAdminConversations(db: any) {
  const conversations: Array<{ id: string; status: string } & Record<string, unknown>> =
    await db.waConversation.findMany({
      orderBy: { updatedAt: "desc" },
      take: CONVERSATION_LIMIT,
      select: {
        id: true,
        waId: true,
        profileName: true,
        category: true,
        status: true,
        leadCreated: true,
        updatedAt: true,
        // Solo el preview: el detalle completo lo pide /api/admin/conversations/[id].
        messages: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            id: true,
            waMessageId: true,
            direction: true,
            type: true,
            body: true,
            category: true,
            createdAt: true,
          },
        },
      },
    });

  const escalatedIds = conversations.filter((item) => item.status === "escalated").map((item) => item.id);
  if (escalatedIds.length === 0) {
    return conversations.map((item) => ({ ...item, awaitingReplySince: null }));
  }

  const [inbound, humanReplies]: Array<Array<{ conversationId: string; _max: { createdAt: Date | null } }>> =
    await Promise.all([
      db.waMessage.groupBy({
        by: ["conversationId"],
        where: { conversationId: { in: escalatedIds }, direction: "inbound" },
        _max: { createdAt: true },
      }),
      db.waMessage.groupBy({
        by: ["conversationId"],
        where: {
          conversationId: { in: escalatedIds },
          direction: "outbound",
          NOT: { waMessageId: { startsWith: BOT_MESSAGE_PREFIX } },
        },
        _max: { createdAt: true },
      }),
    ]);

  const lastInbound = new Map(inbound.map((row) => [row.conversationId, row._max.createdAt]));
  const lastHuman = new Map(humanReplies.map((row) => [row.conversationId, row._max.createdAt]));

  return conversations.map((item) => ({
    ...item,
    awaitingReplySince: resolveAwaitingSince({
      status: item.status,
      lastInboundAt: lastInbound.get(item.id) ?? null,
      lastHumanReplyAt: lastHuman.get(item.id) ?? null,
    }),
  }));
}

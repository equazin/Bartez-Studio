import assert from "node:assert/strict";
import test from "node:test";
import { listAdminConversations, resolveAwaitingSince } from "../lib/whatsapp/conversation-list.ts";

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

test("resolveAwaitingSince: una conversación derivada sin respuesta humana espera desde el último mensaje del cliente", () => {
  const lastInboundAt = at(90);
  assert.equal(resolveAwaitingSince({ status: "escalated", lastInboundAt, lastHumanReplyAt: null }), lastInboundAt);
  assert.equal(resolveAwaitingSince({ status: "escalated", lastInboundAt, lastHumanReplyAt: at(200) }), lastInboundAt);
});

test("resolveAwaitingSince: deja de esperar cuando alguien del equipo contesta después", () => {
  assert.equal(resolveAwaitingSince({ status: "escalated", lastInboundAt: at(90), lastHumanReplyAt: at(10) }), null);
});

test("resolveAwaitingSince: pasados 7 días sin movimiento ya no se marca como pendiente", () => {
  const eightDays = 8 * 24 * 60;
  assert.equal(resolveAwaitingSince({ status: "escalated", lastInboundAt: at(eightDays), lastHumanReplyAt: null }), null);
  const sixDays = at(6 * 24 * 60);
  assert.equal(resolveAwaitingSince({ status: "escalated", lastInboundAt: sixDays, lastHumanReplyAt: null }), sixDays);
});

test("resolveAwaitingSince: solo aplica a conversaciones derivadas", () => {
  for (const status of ["active", "pending_lead_confirmation", "resolved"]) {
    assert.equal(resolveAwaitingSince({ status, lastInboundAt: at(90), lastHumanReplyAt: null }), null, status);
  }
  assert.equal(resolveAwaitingSince({ status: "escalated", lastInboundAt: null, lastHumanReplyAt: null }), null);
});

function fakeDb(conversations: Array<{ id: string; status: string }>, messages: Array<{ conversationId: string; direction: string; waMessageId: string; createdAt: Date }>) {
  return {
    waConversation: { findMany: async () => conversations },
    waMessage: {
      groupBy: async (args: { where: { conversationId: { in: string[] }; direction: string; NOT?: { waMessageId: { startsWith: string } } } }) => {
        const prefix = args.where.NOT?.waMessageId.startsWith;
        const rows = messages.filter(
          (m) =>
            args.where.conversationId.in.includes(m.conversationId) &&
            m.direction === args.where.direction &&
            !(prefix && m.waMessageId.startsWith(prefix)),
        );
        const max = new Map<string, Date>();
        for (const m of rows) {
          const current = max.get(m.conversationId);
          if (!current || m.createdAt > current) max.set(m.conversationId, m.createdAt);
        }
        return [...max].map(([conversationId, createdAt]) => ({ conversationId, _max: { createdAt } }));
      },
    },
  };
}

test("listAdminConversations: el acuse del bot no cuenta como respuesta, la del equipo sí", async () => {
  const waitingSince = at(180);
  const db = fakeDb(
    [
      { id: "espera", status: "escalated" },
      { id: "atendida", status: "escalated" },
      { id: "bot", status: "active" },
    ],
    [
      { conversationId: "espera", direction: "inbound", waMessageId: "wamid.1", createdAt: waitingSince },
      { conversationId: "espera", direction: "outbound", waMessageId: "bot_espera_1", createdAt: at(179) },
      { conversationId: "atendida", direction: "inbound", waMessageId: "wamid.2", createdAt: at(60) },
      { conversationId: "atendida", direction: "outbound", waMessageId: "admin_atendida_1", createdAt: at(30) },
      { conversationId: "bot", direction: "inbound", waMessageId: "wamid.3", createdAt: at(5) },
    ],
  );

  const result = await listAdminConversations(db);
  const byId = new Map(result.map((item) => [item.id, item.awaitingReplySince]));
  assert.equal(byId.get("espera"), waitingSince);
  assert.equal(byId.get("atendida"), null);
  assert.equal(byId.get("bot"), null);
});

test("listAdminConversations: sin conversaciones derivadas no consulta mensajes", async () => {
  let groupByCalls = 0;
  const db = {
    waConversation: { findMany: async () => [{ id: "a", status: "active" }] },
    waMessage: { groupBy: async () => { groupByCalls++; return []; } },
  };
  const result = await listAdminConversations(db);
  assert.equal(groupByCalls, 0);
  assert.equal(result[0].awaitingReplySince, null);
});

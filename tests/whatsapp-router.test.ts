import assert from "node:assert/strict";
import test from "node:test";
import { handleIncomingMessage } from "../lib/whatsapp/router.ts";

// ── In-Memory Prisma Mock ────────────────────────────────────

class PrismaMock {
  conversations: any[] = [];
  messages: any[] = [];
  findUniqueCalls: any[] = [];
  createConversationCalls: any[] = [];
  updateConversationCalls: any[] = [];
  createMessageCalls: any[] = [];
  findManyMessageCalls: any[] = [];

  reset() {
    this.conversations = [];
    this.messages = [];
    this.findUniqueCalls = [];
    this.createConversationCalls = [];
    this.updateConversationCalls = [];
    this.createMessageCalls = [];
    this.findManyMessageCalls = [];
    (globalThis as any).prisma = this;
  }

  waConversation = {
    findUnique: async (args: any) => {
      this.findUniqueCalls.push(args);
      return this.conversations.find((c) => c.waId === args.where.waId) || null;
    },
    create: async (args: any) => {
      this.createConversationCalls.push(args);
      const conv = {
        id: `conv_${Math.floor(Math.random() * 100000)}`,
        leadCreated: false,
        category: null,
        status: "active",
        ...args.data,
      };
      this.conversations.push(conv);
      return conv;
    },
    update: async (args: any) => {
      this.updateConversationCalls.push(args);
      const conv = this.conversations.find((c) => c.id === args.where.id);
      if (conv) {
        Object.assign(conv, args.data);
      }
      return conv;
    },
  };

  waMessage = {
    findMany: async (args: any) => {
      this.findManyMessageCalls.push(args);
      const filtered = this.messages.filter((m) => m.conversationId === args.where.conversationId);
      if (args.orderBy?.createdAt === "desc") {
        filtered.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }
      return filtered.slice(0, args.take);
    },
    create: async (args: any) => {
      this.createMessageCalls.push(args);
      const msg = {
        id: `msg_${Math.floor(Math.random() * 100000)}`,
        createdAt: new Date(),
        ...args.data,
      };
      this.messages.push(msg);
      return msg;
    },
    update: async (args: any) => {
      const msg = this.messages.find((m) => m.id === args.where.id);
      if (msg) Object.assign(msg, args.data);
      return msg ?? { id: args.where.id, ...args.data };
    },
  };
}

const prismaMock = new PrismaMock();

// Attach mock to globalThis
(globalThis as any).prisma = prismaMock;

// ── Test Cases ────────────────────────────────────────────────

test("handleIncomingMessage processes inbound text message, calls AI, saves outbound reply, and sends it", async () => {
  prismaMock.reset();

  // Env variables for Vercel AI SDK
  const oldGatewayKey = process.env.AI_GATEWAY_API_KEY;
  const oldOpenaiKey = process.env.OPENAI_API_KEY;
  const oldWaToken = process.env.WHATSAPP_API_TOKEN;
  const oldWaPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  process.env.AI_GATEWAY_API_KEY = "mock-key";
  process.env.ANTHROPIC_API_KEY = "mock-key";
  process.env.OPENAI_API_KEY = "mock-key";
  process.env.WHATSAPP_API_TOKEN = "mock-wa-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";

  const originalFetch = global.fetch;
  const fetchCalls: Array<{ url: string; options: any }> = [];

  // Mock global.fetch
  global.fetch = (async (url: string, options: any) => {
    fetchCalls.push({ url, options });

    if (url.includes("graph.facebook.com")) {
      // Mock WhatsApp API success response
      return new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.sent-xxx" }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // Mock AI completion response
    const aiResponsePayload = {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            reply: "Hola! Veo que querés cotizar. ¿De qué empresa nos contactás?",
            category: "cotizacion",
            shouldEscalate: false,
          }),
        },
      ],
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-haiku-4-5-20251001",
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 },
    };

    return new Response(JSON.stringify(aiResponsePayload), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as any;

  try {
    const incomingParsed = {
      senderPhone: "5493415104902",
      senderName: "Juan Pérez",
      messageId: "wamid.HBgLMTY1MDM4Nzk0MzkVAgA=",
      messageType: "text" as const,
      body: "Hola, quiero cotizar un servidor",
      timestamp: Date.now(),
    };

    await handleIncomingMessage(incomingParsed);

    // ── Assertions ──

    // 1. Conversation should be created
    assert.equal(prismaMock.conversations.length, 1);
    const conv = prismaMock.conversations[0];
    assert.equal(conv.waId, "5493415104902");
    assert.equal(conv.profileName, "Juan Pérez");

    // 2. Both inbound and outbound messages should be stored
    assert.equal(prismaMock.messages.length, 2);
    const inboundMsg = prismaMock.messages.find((m) => m.direction === "inbound");
    const outboundMsg = prismaMock.messages.find((m) => m.direction === "outbound");

    assert.ok(inboundMsg);
    assert.equal(inboundMsg.body, "Hola, quiero cotizar un servidor");
    assert.equal(inboundMsg.waMessageId, "wamid.HBgLMTY1MDM4Nzk0MzkVAgA=");

    assert.ok(outboundMsg);
    assert.equal(outboundMsg.body, "Hola! Veo que querés cotizar. ¿De qué empresa nos contactás?");
    assert.equal(outboundMsg.category, "cotizacion");

    // 3. Conversation category should be updated
    assert.equal(conv.category, "cotizacion");

    // 4. Check fetch requests
    const whatsappSends = fetchCalls.filter((c) => c.url.includes("graph.facebook.com"));
    // One for markAsRead and one for sendTextMessage
    assert.equal(whatsappSends.length, 2);

    const bodySend = JSON.parse(whatsappSends[1].options.body);
    assert.equal(bodySend.to, "5493415104902");
    assert.equal(bodySend.text.body, "Hola! Veo que querés cotizar. ¿De qué empresa nos contactás?");
  } finally {
    global.fetch = originalFetch;
    process.env.AI_GATEWAY_API_KEY = oldGatewayKey;
    process.env.OPENAI_API_KEY = oldOpenaiKey;
    process.env.WHATSAPP_API_TOKEN = oldWaToken;
    process.env.WHATSAPP_PHONE_NUMBER_ID = oldWaPhoneId;
  }
});

test("handleIncomingMessage asks for confirmation before creating a lead", async () => {
  prismaMock.reset();

  const oldGatewayKey = process.env.AI_GATEWAY_API_KEY;
  const oldOpenaiKey = process.env.OPENAI_API_KEY;
  const oldMondayToken = process.env.MONDAY_API_TOKEN;
  const oldWaToken = process.env.WHATSAPP_API_TOKEN;
  const oldWaPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const oldLeadConfirmation = process.env.WHATSAPP_REQUIRE_LEAD_CONFIRMATION;

  process.env.AI_GATEWAY_API_KEY = "mock-key";
  process.env.ANTHROPIC_API_KEY = "mock-key";
  process.env.OPENAI_API_KEY = "mock-key";
  process.env.MONDAY_API_TOKEN = "mock-token";
  process.env.WHATSAPP_API_TOKEN = "mock-wa-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";
  process.env.WHATSAPP_REQUIRE_LEAD_CONFIRMATION = "false";

  const originalFetch = global.fetch;
  const fetchCalls: Array<{ url: string; options: any }> = [];

  global.fetch = (async (url: string, options: any) => {
    fetchCalls.push({ url, options });

    if (url.includes("graph.facebook.com")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    if (url.includes("api.monday.com")) {
      // Mock Monday API lead creation
      return new Response(JSON.stringify({ data: { create_item: { id: "monday-item-123" } } }), { status: 200 });
    }

    // Mock AI response requiring escalation with sufficient lead data
    const aiResponsePayload = {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            reply: "Perfecto, un asesor se contactará para la cotización de los 10 servidores.",
            category: "cotizacion",
            shouldEscalate: true,
            leadData: {
              empresa: "Acme Corp",
              necesidad: "Cotizar 10 servidores Xeon",
            },
          }),
        },
      ],
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-haiku-4-5-20251001",
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 },
    };

    return new Response(JSON.stringify(aiResponsePayload), { status: 200 });
  }) as any;

  try {
    const incomingParsed = {
      senderPhone: "5493415559999",
      senderName: "Marcos Acme",
      messageId: "wamid.msg-to-escalate",
      messageType: "text" as const,
      body: "Necesito presupuesto urgente para Acme Corp de 10 servidores Xeon",
      timestamp: Date.now(),
    };

    await handleIncomingMessage(incomingParsed);

    const conv = prismaMock.conversations[0];
    assert.ok(conv);
    assert.equal(conv.status, "pending_lead_confirmation");
    assert.equal(conv.leadCreated, false);

    // The lead must not be sent to Monday until the user confirms explicitly.
    const mondayCalls = fetchCalls.filter((c) => c.url.includes("api.monday.com"));
    assert.equal(mondayCalls.length, 0);

    const outboundMsg = prismaMock.messages.find((m) => m.direction === "outbound");
    assert.ok(outboundMsg);
    assert.match(outboundMsg.body, /confirmame con "SI"/);
    assert.ok(outboundMsg.metadata?.pendingLead);
  } finally {
    global.fetch = originalFetch;
    process.env.AI_GATEWAY_API_KEY = oldGatewayKey;
    process.env.OPENAI_API_KEY = oldOpenaiKey;
    process.env.MONDAY_API_TOKEN = oldMondayToken;
    process.env.WHATSAPP_API_TOKEN = oldWaToken;
    process.env.WHATSAPP_PHONE_NUMBER_ID = oldWaPhoneId;
    process.env.WHATSAPP_REQUIRE_LEAD_CONFIRMATION = oldLeadConfirmation;
  }
});


test("handleIncomingMessage creates lead after explicit WhatsApp confirmation", async () => {
  prismaMock.reset();

  const oldGatewayKey = process.env.AI_GATEWAY_API_KEY;
  const oldOpenaiKey = process.env.OPENAI_API_KEY;
  const oldMondayToken = process.env.MONDAY_API_TOKEN;
  const oldWaToken = process.env.WHATSAPP_API_TOKEN;
  const oldWaPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  process.env.AI_GATEWAY_API_KEY = "mock-key";
  process.env.ANTHROPIC_API_KEY = "mock-key";
  process.env.OPENAI_API_KEY = "mock-key";
  process.env.MONDAY_API_TOKEN = "mock-token";
  process.env.WHATSAPP_API_TOKEN = "mock-wa-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";

  const originalFetch = global.fetch;
  const fetchCalls: Array<{ url: string; options: any }> = [];

  global.fetch = (async (url: string, options: any) => {
    fetchCalls.push({ url, options });

    if (url.includes("graph.facebook.com")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }

    if (url.includes("api.monday.com")) {
      return new Response(JSON.stringify({ data: { create_item: { id: "monday-item-confirmed" } } }), { status: 200 });
    }

    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  }) as any;

  try {
    prismaMock.conversations.push({
      id: "conv_pending_123",
      waId: "5493415559999",
      profileName: "Marcos Acme",
      status: "pending_lead_confirmation",
      category: "cotizacion",
      leadCreated: false,
    });

    prismaMock.messages.push({
      id: "msg_pending_lead",
      conversationId: "conv_pending_123",
      waMessageId: "bot_conv_pending_123_1",
      direction: "outbound",
      type: "text",
      body: "Confirmación pendiente",
      category: "cotizacion",
      metadata: {
        pendingLead: {
          empresa: "Acme Corp",
          nombre: "Marcos Acme",
          email: "5493415559999@whatsapp.placeholder",
          telefono: "5493415559999",
          tipoConsulta: "cotizacion",
          mensaje: "[WhatsApp] Conversación #conv_pending_123\nNecesidad: Cotizar 10 servidores Xeon",
          agendarReunion: false,
          origen: "whatsapp",
        },
      },
      createdAt: new Date(Date.now() - 1000),
    });

    await handleIncomingMessage({
      senderPhone: "5493415559999",
      senderName: "Marcos Acme",
      messageId: "wamid.confirm-lead",
      messageType: "text" as const,
      body: "SI, confirmo",
      timestamp: Date.now(),
    });

    const conv = prismaMock.conversations[0];
    assert.equal(conv.status, "escalated");
    assert.equal(conv.leadCreated, true);

    const mondayCalls = fetchCalls.filter((c) => c.url.includes("api.monday.com"));
    assert.equal(mondayCalls.length, 1);
  } finally {
    global.fetch = originalFetch;
    process.env.AI_GATEWAY_API_KEY = oldGatewayKey;
    process.env.OPENAI_API_KEY = oldOpenaiKey;
    process.env.MONDAY_API_TOKEN = oldMondayToken;
    process.env.WHATSAPP_API_TOKEN = oldWaToken;
    process.env.WHATSAPP_PHONE_NUMBER_ID = oldWaPhoneId;
  }
});

test("conversación derivada: la IA no interviene, pero el cliente recibe un acuse", async () => {
  prismaMock.reset();

  const oldGatewayKey = process.env.AI_GATEWAY_API_KEY;
  const oldOpenaiKey = process.env.OPENAI_API_KEY;
  process.env.AI_GATEWAY_API_KEY = "mock-key";
  process.env.ANTHROPIC_API_KEY = "mock-key";
  process.env.OPENAI_API_KEY = "mock-key";
  process.env.WHATSAPP_API_TOKEN = "mock-wa-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";

  const originalFetch = global.fetch;
  const fetchCalls: Array<{ url: string; options: any }> = [];

  global.fetch = (async (url: string, options: any) => {
    fetchCalls.push({ url, options });
    return new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.sent-escalated" }] }), {
      status: 200,
    });
  }) as any;

  try {
    // 1. Seed an escalated conversation in the mock DB
    prismaMock.conversations.push({
      id: "conv_escalated_123",
      waId: "5493415551111",
      profileName: "Escalated User",
      status: "escalated",
      leadCreated: true,
    });

    const incomingParsed = {
      senderPhone: "5493415551111",
      senderName: "Escalated User",
      messageId: "wamid.msg-during-escalation",
      messageType: "text" as const,
      body: "Hola, ¿hay alguien ahí?",
      timestamp: Date.now(),
    };

    await handleIncomingMessage(incomingParsed);

    // 2. Se guarda el entrante y un único acuse de recibo (nadie le escribió en 24 hs)
    assert.equal(prismaMock.messages.length, 2);
    const inboundMsg = prismaMock.messages[0];
    const ack = prismaMock.messages[1];
    assert.equal(ack.direction, "outbound");
    assert.ok(ack.body.includes("ya está con el equipo comercial"));
    assert.equal(prismaMock.conversations[0].status, "escalated");
    assert.equal(inboundMsg.direction, "inbound");
    assert.equal(inboundMsg.body, "Hola, ¿hay alguien ahí?");

    // 3. No outbound messages should have been sent to Meta API
    const whatsappSends = fetchCalls.filter((c) => c.url.includes("graph.facebook.com"));
    // Since it's escalated, we markAsRead (blue ticks) is acceptable/fired,
    // but no sendTextMessage (sending outbound message) should be called.
    // Let's verify markAsRead is called but no text send.
    // Let's check that we didn't send any reply.
    const outboundSends = whatsappSends.filter((c) => {
      if (!c.options.body) return false;
      const b = JSON.parse(c.options.body);
      return b.text !== undefined;
    });
    assert.equal(outboundSends.length, 1, "solo el acuse, sin respuesta de la IA");
    assert.ok(!fetchCalls.some((c) => c.url.includes("api.anthropic.com")), "no llama a la IA");

  } finally {
    global.fetch = originalFetch;
    process.env.AI_GATEWAY_API_KEY = oldGatewayKey;
    process.env.OPENAI_API_KEY = oldOpenaiKey;
  }
});

test("cuando la IA falla, deriva a humano sin fabricar un lead ni pedir confirmacion", async () => {
  prismaMock.reset();

  const oldGatewayKey = process.env.AI_GATEWAY_API_KEY;
  const oldWaToken = process.env.WHATSAPP_API_TOKEN;
  const oldWaPhoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  process.env.AI_GATEWAY_API_KEY = "mock-key";
  process.env.ANTHROPIC_API_KEY = "mock-key";
  process.env.WHATSAPP_API_TOKEN = "mock-wa-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";

  const originalFetch = global.fetch;
  try {
    global.fetch = (async (url: string, options: any) => {
      if (url.includes("graph.facebook.com")) {
        return new Response(
          JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.sent-xxx" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      // La llamada al modelo falla: es lo que dispara fallbackResponse().
      return new Response(JSON.stringify({ error: { message: "Unauthorized" } }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }) as any;

    await handleIncomingMessage({
      senderPhone: "5493415559999",
      senderName: "Matias",
      messageId: "wamid.ai-caida",
      messageType: "text" as const,
      body: "Hola, vengo de la web de Bartez y necesito asesoramiento.",
      timestamp: Date.now(),
    });

    const outbound = prismaMock.messages.filter((m) => m.direction === "outbound");
    assert.equal(outbound.length, 1, "debe responder una sola vez");
    assert.ok(
      (outbound[0].body ?? "").includes("problema técnico"),
      "responde el fallback tecnico",
    );

    // Nunca debe pedir el consentimiento ni dejar un lead pendiente en metadata:
    // los datos de la IA no existen, armar un lead con ellos produce basura.
    assert.ok(
      !outbound.some((m) => (m.body ?? "").includes("confirmame con")),
      "no pide confirmacion de lead",
    );
    assert.ok(
      !outbound.some((m) => m.metadata?.pendingLead),
      "no deja un pendingLead en metadata",
    );

    const conv = prismaMock.conversations[0];
    assert.equal(conv.status, "escalated", "deriva la conversacion a un humano");
    assert.notEqual(conv.leadCreated, true, "no marca leadCreated");
  } finally {
    global.fetch = originalFetch;
    process.env.AI_GATEWAY_API_KEY = oldGatewayKey;
    process.env.WHATSAPP_API_TOKEN = oldWaToken;
    process.env.WHATSAPP_PHONE_NUMBER_ID = oldWaPhoneId;
  }
});

// ── Helpers para los casos de derivación y confirmación ──────────

const HOUR = 60 * 60 * 1000;

function mockFetch(aiReply: Record<string, unknown>) {
  const calls: Array<{ url: string; body: any }> = [];
  const original = global.fetch;
  process.env.ANTHROPIC_API_KEY = "mock-key";
  process.env.WHATSAPP_API_TOKEN = "mock-wa-token";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "123456789";
  global.fetch = (async (url: string, options: any) => {
    calls.push({ url, body: options?.body ? JSON.parse(options.body) : null });
    if (url.includes("graph.facebook.com")) {
      return new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id: "wamid.x" }] }), { status: 200 });
    }
    return new Response(
      JSON.stringify({
        content: [{ type: "text", text: JSON.stringify(aiReply) }],
        id: "msg_test",
        type: "message",
        role: "assistant",
        model: "claude-haiku-4-5-20251001",
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as any;
  return {
    sentTexts: () =>
      calls.filter((c) => c.url.includes("graph.facebook.com") && c.body?.text).map((c) => c.body.text.body as string),
    aiCalls: () => calls.filter((c) => c.url.includes("api.anthropic.com")).length,
    restore: () => {
      global.fetch = original;
    },
  };
}

function seedConversation(
  status: string,
  messages: Array<{ direction: string; ageMs: number; metadata?: unknown }>,
  extra: Record<string, unknown> = {},
) {
  prismaMock.reset();
  prismaMock.conversations.push({
    id: "conv_x",
    waId: "5493410000000",
    profileName: "Cliente Test",
    status,
    category: "cotizacion",
    leadCreated: false,
    ...extra,
  });
  messages.forEach((m, i) =>
    prismaMock.messages.push({
      id: `seed_${i}`,
      conversationId: "conv_x",
      waMessageId: `seed_${i}`,
      direction: m.direction,
      type: "text",
      body: "mensaje previo",
      metadata: m.metadata,
      createdAt: new Date(Date.now() - m.ageMs),
    }),
  );
}

function inbound(body: string) {
  return {
    senderPhone: "5493410000000",
    senderName: "Cliente Test",
    messageId: `wamid.${Math.random()}`,
    messageType: "text" as const,
    body,
    timestamp: Date.now(),
  };
}

const AI_ASKS_DATA = { reply: "¡Hola! Contame qué necesitás cotizar.", category: "cotizacion", shouldEscalate: false };

test("conversación derivada: si alguien respondió hace poco, el bot no acusa recibo", async () => {
  seedConversation("escalated", [{ direction: "outbound", ageMs: 2 * HOUR }], { leadCreated: true });
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage(inbound("Les paso un dato más: son 12 equipos"));
    assert.deepEqual(net.sentTexts(), []);
    assert.equal(net.aiCalls(), 0);
  } finally {
    net.restore();
  }
});

test("conversación derivada: un solo acuse aunque el cliente mande varios mensajes", async () => {
  seedConversation("escalated", [{ direction: "outbound", ageMs: 30 * HOUR }], { leadCreated: true });
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage(inbound("Hola, ¿novedades?"));
    await handleIncomingMessage(inbound("¿Me pueden pasar precio?"));
    assert.equal(net.sentTexts().length, 1);
    assert.equal(net.aiCalls(), 0);
  } finally {
    net.restore();
  }
});

test("conversación derivada sin actividad por más de 7 días: el bot vuelve a atender", async () => {
  seedConversation("escalated", [{ direction: "outbound", ageMs: 9 * 24 * HOUR }], { leadCreated: true });
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage(inbound("Hola, necesito cotizar otra cosa"));
    assert.equal(net.aiCalls(), 1);
    assert.deepEqual(net.sentTexts(), [AI_ASKS_DATA.reply]);
    assert.equal(prismaMock.conversations[0].status, "active");
    assert.equal(prismaMock.conversations[0].leadCreated, false, "la consulta nueva puede generar su propio lead");
  } finally {
    net.restore();
  }
});

const PENDING_PROMPT = {
  direction: "outbound",
  metadata: {
    pendingLead: {
      empresa: "Acme",
      nombre: "Cliente Test",
      email: "x@whatsapp.placeholder",
      tipoConsulta: "cotizacion",
      mensaje: "m",
      agendarReunion: false,
      origen: "whatsapp",
    },
  },
};

test("confirmación pendiente: una consulta que no es SI/NO sigue con la IA en vez de insistir", async () => {
  seedConversation("pending_lead_confirmation", [{ ...PENDING_PROMPT, ageMs: 5 * 60 * 1000 }]);
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage(inbound("No sé todavía cuántas notebooks, ¿me orientás con los modelos?"));
    assert.equal(net.aiCalls(), 1);
    assert.deepEqual(net.sentTexts(), [AI_ASKS_DATA.reply]);
    assert.equal(prismaMock.conversations[0].status, "active");
  } finally {
    net.restore();
  }
});

test("confirmación pendiente vencida (más de 24 hs): un SI suelto ya no crea el lead viejo", async () => {
  seedConversation("pending_lead_confirmation", [{ ...PENDING_PROMPT, ageMs: 30 * HOUR }]);
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage(inbound("Si"));
    assert.equal(net.aiCalls(), 1);
    assert.equal(prismaMock.conversations[0].leadCreated, false);
    assert.equal(prismaMock.conversations[0].status, "active");
  } finally {
    net.restore();
  }
});

test("confirmación pendiente: NO cancela sin llamar a la IA", async () => {
  seedConversation("pending_lead_confirmation", [{ ...PENDING_PROMPT, ageMs: 60 * 1000 }]);
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage(inbound("No, gracias"));
    assert.equal(net.aiCalls(), 0);
    assert.equal(net.sentTexts().length, 1);
    assert.ok(net.sentTexts()[0].includes("no envío tus datos"));
    assert.equal(prismaMock.conversations[0].status, "active");
  } finally {
    net.restore();
  }
});

test("parseLeadConsent solo acepta respuestas cortas y claras", async () => {
  const { parseLeadConsent } = await import("../lib/whatsapp/router.ts");
  for (const yes of ["SI", "Sí, confirmo", "dale", "ok gracias", "De acuerdo", "bueno"]) {
    assert.equal(parseLeadConsent(yes), "yes", yes);
  }
  for (const no of ["no", "No, gracias", "prefiero no", "cancelar"]) {
    assert.equal(parseLeadConsent(no), "no", no);
  }
  for (const other of ["No sé cuánto sale cada equipo", "si me pasás el precio antes mejor", "¿tienen Lenovo?", "", "👍"]) {
    assert.equal(parseLeadConsent(other), null, other);
  }
});

test("la empresa de relleno que devuelve la IA no llega al lead", async () => {
  const { isPlaceholderValue } = await import("../lib/whatsapp/ai-agent.ts");
  for (const junk of ["No especificada", "<no informado>", "<no proporcionado>", "N/A", "Sin especificar", "no se menciona", "-", "", undefined]) {
    assert.equal(isPlaceholderValue(junk), true, String(junk));
  }
  for (const real of ["Transportadora del Interior S.A.", "Sin Fronteras SRL", "Notebooks Rosario", "EIC"]) {
    assert.equal(isPlaceholderValue(real), false, real);
  }

  seedConversation("active", []);
  const net = mockFetch({
    reply: "Tomé nota, te contacta un especialista.",
    category: "cotizacion",
    shouldEscalate: true,
    leadData: { empresa: "No especificada", necesidad: "6 PCs HP" },
  });
  try {
    await handleIncomingMessage(inbound("Necesito 6 PCs HP"));
    const pending = prismaMock.messages.find((m) => m.metadata?.pendingLead)?.metadata.pendingLead;
    assert.ok(pending, "pide confirmación con el lead armado");
    assert.equal(pending.empresa, "Sin especificar", "el CRM guarda este valor canónico como empresa vacía");
    assert.equal(pending.necesidad, "6 PCs HP");
  } finally {
    net.restore();
  }
});

test("un mensaje entrante actualiza la fecha de la conversación para que el panel la suba", async () => {
  seedConversation("escalated", [{ direction: "outbound", ageMs: 2 * HOUR }], { leadCreated: true, updatedAt: new Date(Date.now() - 5 * HOUR) });
  const net = mockFetch(AI_ASKS_DATA);
  try {
    const before = Date.now();
    await handleIncomingMessage(inbound("Hola, sigo esperando"));
    assert.ok(prismaMock.conversations[0].updatedAt.getTime() >= before);
  } finally {
    net.restore();
  }
});

test("foto sin texto: el bot no la puede abrir, deriva a una persona y lo dice", async () => {
  seedConversation("active", []);
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage({ ...inbound(""), messageType: "image" as const, mediaId: "img_1" });
    assert.equal(net.aiCalls(), 0);
    assert.equal(net.sentTexts().length, 1);
    assert.ok(net.sentTexts()[0].includes("no puede abrirlo"));
    assert.equal(prismaMock.conversations[0].status, "escalated");
    const stored = prismaMock.messages.find((m) => m.direction === "inbound");
    assert.equal(stored.body, "[Imagen]", "el panel muestra qué mandó el cliente");
  } finally {
    net.restore();
  }
});

test("foto con texto: la IA atiende la consulta escrita", async () => {
  seedConversation("active", []);
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage({ ...inbound("Necesito 5 de estas notebooks"), messageType: "image" as const, mediaId: "img_2" });
    assert.equal(net.aiCalls(), 1);
    assert.deepEqual(net.sentTexts(), [AI_ASKS_DATA.reply]);
    assert.equal(prismaMock.conversations[0].status, "active");
  } finally {
    net.restore();
  }
});

test("audio sin transcripción habilitada: deriva a una persona", async () => {
  seedConversation("active", []);
  const net = mockFetch(AI_ASKS_DATA);
  try {
    await handleIncomingMessage({ ...inbound(""), messageType: "audio" as const, mediaId: "aud_1" });
    assert.equal(net.aiCalls(), 0);
    assert.ok(net.sentTexts()[0].includes("tu audio"));
    assert.equal(prismaMock.conversations[0].status, "escalated");
  } finally {
    net.restore();
  }
});

test("el lead de WhatsApp lleva la atribución del anuncio y la IA no ve el código", async () => {
  seedConversation("active", []);
  const attribution = { gclid: "Cj0KCQ-test", utmCampaign: "servidores" };
  (prismaMock as any).domainEvent = {
    findFirst: async () => ({ payload: { code: "K7Q2MD", attribution } }),
  };
  (prismaMock.waMessage as any).findFirst = async (args: any) =>
    prismaMock.messages.find((m) => m.conversationId === args.where.conversationId && m.direction === "inbound" && (m.body ?? "").includes("Ref:")) ?? null;
  const aiBodies: string[] = [];
  const net = mockFetch({ reply: "Tomé nota.", category: "cotizacion", shouldEscalate: true, leadData: { empresa: "Acme SA", necesidad: "2 servidores" } });
  const wrapped = global.fetch;
  global.fetch = (async (url: string, options: any) => {
    if (url.includes("api.anthropic.com")) aiBodies.push(options.body);
    return wrapped(url, options);
  }) as any;
  try {
    await handleIncomingMessage(inbound("Necesito 2 servidores para Acme SA\nRef: K7Q2MD"));
    const pending = prismaMock.messages.find((m) => m.metadata?.pendingLead)?.metadata.pendingLead;
    assert.deepEqual(pending.attribution, attribution);
    assert.equal(aiBodies.length, 1);
    assert.ok(!aiBodies[0].includes("K7Q2MD"), "el código no viaja al modelo");
  } finally {
    net.restore();
    delete (prismaMock as any).domainEvent;
    delete (prismaMock.waMessage as any).findFirst;
  }
});

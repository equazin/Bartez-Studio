import assert from "node:assert/strict";
import test from "node:test";
import { withWhatsAppRef } from "../lib/attribution.ts";
import {
  ATTRIBUTION_REF_EVENT,
  extractRefCode,
  findAttributionForConversation,
  generateRefCode,
  saveAttributionRef,
  stripRefCode,
} from "../lib/whatsapp/attribution-ref.ts";

test("generateRefCode: 6 caracteres sin los que se confunden al tipear", () => {
  for (let i = 0; i < 200; i++) {
    const code = generateRefCode();
    assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
  }
});

test("extractRefCode y stripRefCode trabajan sobre el mensaje precargado", () => {
  const message = "Hola, vengo de la web de Bartez y quiero solicitar una cotización.\nRef: K7Q2MD";
  assert.equal(extractRefCode(message), "K7Q2MD");
  assert.equal(extractRefCode("ref: k7q2md"), "K7Q2MD");
  assert.equal(stripRefCode(message), "Hola, vengo de la web de Bartez y quiero solicitar una cotización.");
  assert.equal(extractRefCode("Necesito referencias de clientes"), null);
  assert.equal(extractRefCode(null), null);
  assert.equal(stripRefCode("Necesito 10 notebooks"), "Necesito 10 notebooks");
});

test("withWhatsAppRef agrega el código al texto del enlace una sola vez", () => {
  const url = "https://wa.me/5493416684350?text=Hola%2C%20quiero%20cotizar";
  const withRef = withWhatsAppRef(url, "K7Q2MD");
  assert.equal(new URL(withRef).searchParams.get("text"), "Hola, quiero cotizar\nRef: K7Q2MD");
  assert.equal(withWhatsAppRef(withRef, "K7Q2MD"), withRef);
  assert.equal(withWhatsAppRef(url, null), url);
  assert.equal(withWhatsAppRef("no es una url", "K7Q2MD"), "no es una url");
});

function fakeDb() {
  const events: Array<{ type: string; payload: { code: string; attribution: unknown } }> = [];
  const messages: Array<{ conversationId: string; direction: string; body: string; createdAt: Date }> = [];
  return {
    events,
    messages,
    domainEvent: {
      create: async ({ data }: { data: { type: string; payload: { code: string; attribution: unknown } } }) => {
        events.push(data);
        return data;
      },
      findFirst: async ({ where }: { where: { type: string; payload: { equals: string } } }) =>
        events.find((event) => event.type === where.type && event.payload.code === where.payload.equals) ?? null,
    },
    waMessage: {
      findFirst: async ({ where }: { where: { conversationId: string; direction: string } }) =>
        messages
          .filter((m) => m.conversationId === where.conversationId && m.direction === where.direction && m.body.includes("Ref:"))
          .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null,
    },
  };
}

test("la atribución guardada se recupera desde el código que trae la conversación", async () => {
  const db = fakeDb();
  const attribution = { gclid: "Cj0KCQ-test", utmSource: "google", utmCampaign: "workstations", landingUrl: "https://bartez.com.ar/soluciones/workstations-alta-gama/pix4d" };
  const code = await saveAttributionRef(db, attribution);
  assert.equal(db.events[0].type, ATTRIBUTION_REF_EVENT);

  db.messages.push({ conversationId: "c1", direction: "inbound", body: `Hola, quiero cotizar una workstation.\nRef: ${code}`, createdAt: new Date() });
  assert.deepEqual(await findAttributionForConversation(db, "c1"), attribution);
});

test("sin código, con código desconocido o con la base caída no hay atribución (y no falla)", async () => {
  const db = fakeDb();
  db.messages.push({ conversationId: "c1", direction: "inbound", body: "Hola\nRef: ZZZZZZ", createdAt: new Date() });
  assert.equal(await findAttributionForConversation(db, "c1"), undefined);
  assert.equal(await findAttributionForConversation(db, "sin-mensajes"), undefined);
  assert.equal(await findAttributionForConversation({}, "c1"), undefined);
});

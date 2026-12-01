import { randomInt } from "node:crypto";
import { attributionSchema, type Attribution } from "../schema.ts";

/**
 * Código de referencia para atribuir consultas de WhatsApp a su anuncio.
 *
 * Al saltar del sitio a WhatsApp se pierde el gclid/UTM del visitante. El sitio
 * guarda esa atribución bajo un código corto y lo agrega al mensaje precargado
 * ("Ref: K7Q2MD"). Cuando el bot arma el lead, busca el código en la
 * conversación y recupera la atribución.
 */
export const ATTRIBUTION_REF_EVENT = "wa.attribution_ref";

// Sin 0/O/1/I/L: el código viaja en un mensaje que una persona puede retipear.
const REF_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const REF_LENGTH = 6;
const REF_PATTERN = new RegExp(`\\bRef:\\s*([${REF_ALPHABET}]{${REF_LENGTH}})\\b`, "i");
const REF_LINE = new RegExp(`\\s*\\bRef:\\s*[${REF_ALPHABET}]{${REF_LENGTH}}\\b`, "gi");

export function generateRefCode(): string {
  return Array.from({ length: REF_LENGTH }, () => REF_ALPHABET[randomInt(REF_ALPHABET.length)]).join("");
}

export function extractRefCode(text: string | null | undefined): string | null {
  const match = (text ?? "").match(REF_PATTERN);
  return match ? match[1].toUpperCase() : null;
}

/** El código es un dato técnico: se le saca al texto antes de pasárselo a la IA. */
export function stripRefCode(text: string): string {
  return text.replace(REF_LINE, "").trim();
}

export async function saveAttributionRef(db: any, attribution: NonNullable<Attribution>): Promise<string> {
  const code = generateRefCode();
  await db.domainEvent.create({
    data: { type: ATTRIBUTION_REF_EVENT, payload: { code, attribution }, processedAt: new Date() },
  });
  return code;
}

/** Atribución asociada a la conversación, o undefined si el cliente no vino con código. */
export async function findAttributionForConversation(db: any, conversationId: string): Promise<Attribution> {
  try {
    const message = await db.waMessage.findFirst({
      where: { conversationId, direction: "inbound", body: { contains: "Ref:" } },
      orderBy: { createdAt: "desc" },
      select: { body: true },
    });
    const code = extractRefCode(message?.body);
    if (!code) return undefined;

    const event = await db.domainEvent.findFirst({
      where: { type: ATTRIBUTION_REF_EVENT, payload: { path: ["code"], equals: code } },
      select: { payload: true },
    });
    const parsed = attributionSchema.safeParse((event?.payload as { attribution?: unknown } | null)?.attribution);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // La atribución es un dato accesorio: nunca debe impedir que se cree el lead.
    return undefined;
  }
}

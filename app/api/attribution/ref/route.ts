import { NextResponse } from "next/server.js";
import { getDb } from "../../../../lib/db.ts";
import { logger } from "../../../../lib/logger.ts";
import { checkRateLimit } from "../../../../lib/rate-limit.ts";
import { attributionSchema } from "../../../../lib/schema.ts";
import { saveAttributionRef } from "../../../../lib/whatsapp/attribution-ref.ts";

export const runtime = "nodejs";

/**
 * Guarda la atribución publicitaria de un visitante y devuelve un código corto
 * para el mensaje precargado de WhatsApp. Solo se llama cuando el visitante
 * llegó con gclid/fbclid/UTM.
 */
export async function POST(req: Request) {
  const rateLimit = checkRateLimit(req, "attribution-ref", 5);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { ok: false, error: "Demasiados intentos." },
      { status: 429, headers: { "Retry-After": String(rateLimit.retryAfter) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "JSON inválido" }, { status: 400 });
  }

  const parsed = attributionSchema.safeParse((body as { attribution?: unknown } | null)?.attribution);
  const attribution = parsed.success ? parsed.data : undefined;
  const hasSignal = Boolean(
    attribution &&
      (attribution.gclid || attribution.fbclid || attribution.utmSource || attribution.utmMedium || attribution.utmCampaign),
  );
  if (!attribution || !hasSignal) {
    return NextResponse.json({ ok: false, error: "Sin datos de atribución" }, { status: 422 });
  }

  try {
    const code = await saveAttributionRef(getDb(), attribution);
    return NextResponse.json({ ok: true, code });
  } catch (error) {
    logger.error("attribution.ref.save", error);
    return NextResponse.json({ ok: false, error: "No se pudo guardar" }, { status: 503 });
  }
}

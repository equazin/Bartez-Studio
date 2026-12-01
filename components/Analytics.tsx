"use client";

import { useEffect, useSyncExternalStore } from "react";
import Script from "next/script";
import { getConsentSnapshot, subscribeConsent } from "../lib/consent";
import { withWhatsAppRef } from "../lib/attribution";

// Google Ads: ID de la cuenta (AW-XXXXXXXXX) y etiqueta de cada acción de conversión.
const ADS_ID = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
const ADS_LEAD_LABEL = process.env.NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL;
const ADS_WHATSAPP_LABEL = process.env.NEXT_PUBLIC_GOOGLE_ADS_WHATSAPP_LABEL;

/**
 * Analítica: GA4 + Meta Pixel + Microsoft Clarity (heatmaps).
 * Activadas por env públicas (si faltan, no renderizan nada):
 *  - NEXT_PUBLIC_GA4_ID
 *  - NEXT_PUBLIC_META_PIXEL_ID
 *  - NEXT_PUBLIC_CLARITY_ID
 *  - NEXT_PUBLIC_GOOGLE_ADS_ID (+ _LEAD_LABEL y _WHATSAPP_LABEL para las conversiones)
 */
export function Analytics() {
  const consent = useSyncExternalStore(subscribeConsent, getConsentSnapshot, () => null);
  const ga = process.env.NEXT_PUBLIC_GA4_ID;
  const pixel = process.env.NEXT_PUBLIC_META_PIXEL_ID;
  const clarity = process.env.NEXT_PUBLIC_CLARITY_ID;

  // Tracking declarativo: todo enlace a WhatsApp cuenta como contacto, y
  // cualquier otro elemento con [data-track] dispara su propio evento.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const waLink = target?.closest<HTMLAnchorElement>('a[href*="wa.me/"]');
      if (waLink) {
        // Antes de que el navegador siga el enlace: suma el código de atribución.
        waLink.href = withWhatsAppRef(waLink.href);
        trackWhatsAppClick(waLink.dataset.track || "enlace");
        return;
      }
      const el = target?.closest<HTMLElement>("[data-track]");
      if (el) track(el.dataset.track || "cta_click", { label: el.innerText?.slice(0, 40) });
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  if (consent !== "accept") return null;

  return (
    <>
      {(ga || ADS_ID) && (
        <>
          <Script src={`https://www.googletagmanager.com/gtag/js?id=${ga || ADS_ID}`} strategy="afterInteractive" />
          <Script id="ga4" strategy="afterInteractive">
            {`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}
            gtag('js',new Date());${ga ? `gtag('config','${ga}');` : ""}${ADS_ID ? `gtag('config','${ADS_ID}');` : ""}`}
          </Script>
        </>
      )}
      {pixel && (
        <Script id="meta-pixel" strategy="afterInteractive">
          {`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
          n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
          n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
          t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,
          'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${pixel}');fbq('track','PageView');`}
        </Script>
      )}
      {clarity && (
        <Script id="ms-clarity" strategy="afterInteractive">
          {`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
          t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
          y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);})(window,document,'clarity','script','${clarity}');`}
        </Script>
      )}
    </>
  );
}

/** Evento genérico → GA4 + Meta Pixel. */
export function track(event: string, params?: Record<string, unknown>) {
  if (typeof window === "undefined") return;
  // @ts-expect-error gtag inyectado por GA4
  if (window.gtag) window.gtag("event", event, params);
  // @ts-expect-error fbq inyectado por Meta Pixel
  if (window.fbq) window.fbq("trackCustom", event, params);
}

/** Conversión de Google Ads. No hace nada si la cuenta o la etiqueta no están configuradas. */
function adsConversion(label: string | undefined) {
  if (typeof window === "undefined" || !ADS_ID || !label) return;
  // @ts-expect-error gtag inyectado por la etiqueta de Google
  if (window.gtag) window.gtag("event", "conversion", { send_to: `${ADS_ID}/${label}` });
}

/** Clic en un enlace a WhatsApp: contacto iniciado (todavía no es un lead con datos). */
export function trackWhatsAppClick(placement: string) {
  track("whatsapp_click", { placement, page: typeof window === "undefined" ? "" : window.location.pathname });
  adsConversion(ADS_WHATSAPP_LABEL);
  // @ts-expect-error fbq estándar de Contact
  if (typeof window !== "undefined" && window.fbq) window.fbq("track", "Contact");
}

/** Conversión (lead). Mantiene compatibilidad con /gracias. */
export function trackConversion(event: string, params?: Record<string, unknown>) {
  track(event, params);
  adsConversion(ADS_LEAD_LABEL);
  // @ts-expect-error fbq estándar de Lead
  if (typeof window !== "undefined" && window.fbq) window.fbq("track", "Lead", params);
}

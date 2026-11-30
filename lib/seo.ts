import type { Metadata } from "next";
import { company, seo } from "../constants/company.ts";

const BRAND_FULL = ` | ${company.name}`;
const BRAND_SHORT = " | Bartez";
const MAX_TITLE_LENGTH = 60;
const TRAILING_BRAND = /\s*[-—|]\s*Bartez(?: Tecnología)?\s*$/;

/** Agrega la marca al título sin pasar el largo que Google muestra entero. */
export function brandedTitle(rawTitle: string): string {
  const title = rawTitle.replace(TRAILING_BRAND, "").trim();
  if ((title + BRAND_FULL).length <= MAX_TITLE_LENGTH) return title + BRAND_FULL;
  if ((title + BRAND_SHORT).length <= MAX_TITLE_LENGTH) return title + BRAND_SHORT;
  return title;
}

export interface PageSeoInput extends Omit<Metadata, "title" | "description" | "alternates" | "openGraph" | "twitter"> {
  title: string;
  description: string;
  openGraph?: {
    title?: string;
    description?: string;
    type?: "website" | "article";
    /** `null`: el segmento tiene su propio archivo opengraph-image y Next lo usa. */
    images?: string[] | null;
  };
}

/**
 * Metadata de una página pública. Next reemplaza `alternates` y `openGraph`
 * enteros cuando una página los define, así que heredarlos del layout raíz
 * dejaba páginas con canonical "/" o sin imagen para compartir. Acá se arman
 * completos siempre.
 */
export function pageMetadata(path: string, input: PageSeoInput): Metadata {
  const { title: rawTitle, description, openGraph, ...rest } = input;
  const title = brandedTitle(rawTitle);
  const ogTitle = openGraph?.title ? brandedTitle(openGraph.title) : title;
  const ogDescription = openGraph?.description ?? description;
  const ownImages = openGraph?.images;
  const images =
    ownImages === null
      ? {}
      : { images: ownImages?.length ? ownImages : [{ url: seo.ogImage, width: 1200, height: 630, alt: company.name }] };

  return {
    ...rest,
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: openGraph?.type ?? "website",
      locale: "es_AR",
      siteName: company.name,
      url: path,
      title: ogTitle,
      description: ogDescription,
      ...images,
    },
    twitter: {
      card: "summary_large_image",
      title: ogTitle,
      description: ogDescription,
      ...images,
    },
  };
}

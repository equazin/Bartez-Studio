import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { brandedTitle, pageMetadata } from "../lib/seo.ts";

test("brandedTitle agrega la marca completa cuando entra en 60 caracteres", () => {
  assert.equal(brandedTitle("Contacto"), "Contacto | Bartez Tecnología");
});

test("brandedTitle unifica separadores viejos en vez de duplicar la marca", () => {
  assert.equal(brandedTitle("Casos de éxito - Bartez Tecnología"), "Casos de éxito | Bartez Tecnología");
  assert.equal(brandedTitle("Cómo trabajamos — Bartez Tecnología"), "Cómo trabajamos | Bartez Tecnología");
  assert.equal(brandedTitle("Marcas | Bartez"), "Marcas | Bartez Tecnología");
});

test("brandedTitle acorta o quita la marca en títulos largos", () => {
  const medium = "Servicios profesionales y proyectos llave en mano";
  assert.equal(brandedTitle(medium), `${medium} | Bartez`);
  const long = "Videovigilancia IP para empresas: cómo elegir el sistema correcto";
  assert.equal(brandedTitle(long), long);
});

test("pageMetadata arma canonical, Open Graph e imagen propios de la página", () => {
  const meta = pageMetadata("/contacto", { title: "Contacto", description: "Hablemos." });
  assert.deepEqual(meta.alternates, { canonical: "/contacto" });
  const og = meta.openGraph as { url: string; title: string; images: Array<{ url: string }> };
  assert.equal(og.url, "/contacto");
  assert.equal(og.title, "Contacto | Bartez Tecnología");
  assert.equal(og.images[0].url, "/opengraph-image");
});

test("pageMetadata respeta la imagen propia cuando la página la define", () => {
  const meta = pageMetadata("/casos/1", {
    title: "Caso",
    description: "Detalle.",
    openGraph: { images: ["/photos/caso.jpg"] },
  });
  assert.deepEqual((meta.openGraph as { images: string[] }).images, ["/photos/caso.jpg"]);
});

test("pageMetadata no pisa la imagen del segmento cuando se pasa images: null", () => {
  const meta = pageMetadata("/soluciones/x", { title: "X", description: "Y.", openGraph: { images: null } });
  assert.ok(!("images" in (meta.openGraph as object)));
  assert.ok(!("images" in (meta.twitter as object)));
});

// Una página pública sin metadata propia hereda la del layout raíz y sale con
// el título de la home; con `metadata` armada a mano puede perder canonical o
// imagen. Toda página pública tiene que pasar por pageMetadata.
const APP_DIR = join(import.meta.dirname, "..", "app");
const EXEMPT = new Set(["page.tsx"]); // la home usa la metadata del layout raíz

function publicPages(dir: string, rel = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relPath = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      return entry.name === "admin" || entry.name === "api" ? [] : publicPages(join(dir, entry.name), relPath);
    }
    return entry.name === "page.tsx" ? [relPath] : [];
  });
}

test("todas las páginas públicas definen su metadata con pageMetadata", () => {
  const missing = publicPages(APP_DIR)
    .filter((page) => !EXEMPT.has(page))
    .filter((page) => {
      const layout = join(APP_DIR, dirname(page), "layout.tsx");
      const sources = [join(APP_DIR, page), ...(existsSync(layout) ? [layout] : [])];
      return !sources.some((file) => readFileSync(file, "utf8").includes("pageMetadata("));
    });
  assert.deepEqual(missing, []);
});

// useSearchParams en la página hace que Next la renderice solo en el navegador:
// el HTML inicial sale sin H1 ni texto para buscadores (pasó con /rfq).
test("ninguna página pública usa useSearchParams", () => {
  const offenders = publicPages(APP_DIR).filter((page) =>
    readFileSync(join(APP_DIR, page), "utf8").includes("useSearchParams("),
  );
  assert.deepEqual(offenders, []);
});

test("el layout raíz no define canonical (lo heredarían todas las páginas)", () => {
  assert.ok(!readFileSync(join(APP_DIR, "layout.tsx"), "utf8").includes("canonical"));
});

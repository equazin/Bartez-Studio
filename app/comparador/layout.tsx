import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata("/comparador", {
  title: "Comparador de Productos IT",
  description:
    "Compará servidores, notebooks, workstations y equipos de tecnología lado a lado. Evaluá especificaciones, precios y características para elegir la mejor opción.",
  openGraph: {
    title: "Comparador de Productos IT",
    description:
      "Herramienta para comparar equipamiento IT lado a lado antes de pedir cotización formal.",
  },
});

export default function ComparadorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}

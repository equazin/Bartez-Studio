import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata("/configurador", {
  title: "Configurador de Servidores y Equipos",
  description:
    "Configurá servidores, notebooks, workstations y equipos IT a medida. Seleccioná procesador, memoria, almacenamiento y más con el configurador de Bartez Tecnología.",
  openGraph: {
    title: "Configurador de Servidores y Equipos",
    description:
      "Definí el perfil de uso y recibí una recomendación técnica para llevar a cotización formal.",
  },
});

export default function ConfiguradorLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}

import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata("/rfq", {
  title: "Solicitud de Cotización (RFQ)",
  description:
    "Solicitá una cotización personalizada para proyectos de infraestructura IT, servidores, networking y más. Respuesta rápida del equipo comercial de Bartez Tecnología.",
});

export default function RfqLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}

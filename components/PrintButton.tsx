"use client";

import { Download } from "lucide-react";

export function PrintButton({ label = "Guardar como PDF" }: { label?: string }) {
  return (
    <button
      type="button"
      onClick={() => window.print()}
      className="inline-flex items-center gap-2 rounded-lg bg-brand shadow-[0_18px_32px_-18px_rgba(0,70,234,0.7)] hover:bg-brand-bright px-5 py-2.5 text-[13.5px] font-bold text-white transition hover:-translate-y-0.5 print:hidden"
    >
      <Download size={15} /> {label}
    </button>
  );
}

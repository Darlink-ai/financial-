/**
 * Mises en page disponibles pour les factures reconstituées.
 *
 * Isolé de `self-invoice.ts` (qui importe pdf-lib) pour pouvoir être
 * importé sans risque depuis les composants client.
 */

export type InvoiceTemplate = "classic" | "minimal" | "band" | "serif";

export const INVOICE_TEMPLATES: InvoiceTemplate[] = ["classic", "minimal", "band", "serif"];

export const TEMPLATE_LABELS: Record<InvoiceTemplate, string> = {
  classic: "Classique",
  minimal: "Épurée",
  band: "Bandeau",
  serif: "Serif",
};

export function isTemplate(v: string | null | undefined): v is InvoiceTemplate {
  return !!v && (INVOICE_TEMPLATES as string[]).includes(v);
}

/** Choix stable pour une facture donnée : même numéro → même mise en page. */
export function pickTemplate(seed: string): InvoiceTemplate {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return INVOICE_TEMPLATES[h % INVOICE_TEMPLATES.length];
}

export function nextTemplate(t: InvoiceTemplate | null | undefined): InvoiceTemplate {
  const cur = isTemplate(t) ? t : INVOICE_TEMPLATES[0];
  return INVOICE_TEMPLATES[(INVOICE_TEMPLATES.indexOf(cur) + 1) % INVOICE_TEMPLATES.length];
}

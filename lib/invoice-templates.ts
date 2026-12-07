/**
 * Catalogue des modèles de facture.
 *
 * 8 structures × 5 styles typographiques = 40 modèles, qui diffèrent à la
 * fois par la mise en page (position du logo, tableau, bandeau, cadre…) et
 * par l'écriture (Helvetica, Times, Courier) et la couleur d'accent.
 *
 * Isolé de `self-invoice.ts` (qui importe pdf-lib) pour être importable
 * depuis les composants client.
 */

export type LayoutId =
  | "classic"
  | "minimal"
  | "band"
  | "serif"
  | "boxed"
  | "split"
  | "ledger"
  | "card";

export type StyleId = "sans" | "steel" | "serif" | "mono" | "warm";

export const LAYOUT_IDS: LayoutId[] = [
  "classic",
  "minimal",
  "band",
  "serif",
  "boxed",
  "split",
  "ledger",
  "card",
];

export const STYLE_IDS: StyleId[] = ["sans", "steel", "serif", "mono", "warm"];

export const LAYOUT_LABELS: Record<LayoutId, string> = {
  classic: "Classique",
  minimal: "Épurée",
  band: "Bandeau",
  serif: "Centrée",
  boxed: "Encadrée",
  split: "Colonne",
  ledger: "Registre",
  card: "Carte",
};

export const STYLE_LABELS: Record<StyleId, string> = {
  sans: "Sans",
  steel: "Acier",
  serif: "Serif",
  mono: "Mono",
  warm: "Chaud",
};

export type TemplateId = string;
/** Alias utilisé par l'UI et la génération de PDF. */
export type InvoiceTemplate = TemplateId;

export type TemplateSpec = {
  id: TemplateId;
  layout: LayoutId;
  style: StyleId;
  label: string;
};

/** Les 40 modèles, dans un ordre stable. */
export const TEMPLATES: TemplateSpec[] = LAYOUT_IDS.flatMap((layout) =>
  STYLE_IDS.map((style) => ({
    id: `${layout}-${style}`,
    layout,
    style,
    label: `${LAYOUT_LABELS[layout]} · ${STYLE_LABELS[style]}`,
  })),
);

export const TEMPLATE_IDS = TEMPLATES.map((t) => t.id);

/** Anciens identifiants (avant les 40 modèles) → modèle équivalent. */
const LEGACY: Record<string, TemplateId> = {
  classic: "classic-sans",
  minimal: "minimal-sans",
  band: "band-sans",
  serif: "serif-serif",
};

export function isTemplate(v: string | null | undefined): v is TemplateId {
  if (!v) return false;
  return TEMPLATE_IDS.includes(v) || v in LEGACY;
}

/** Ramène un identifiant (même ancien) vers un modèle du catalogue. */
export function resolveTemplate(v: string | null | undefined): TemplateSpec | null {
  if (!v) return null;
  const id = v in LEGACY ? LEGACY[v] : v;
  return TEMPLATES.find((t) => t.id === id) ?? null;
}

export function templateLabel(v: string | null | undefined): string {
  const spec = resolveTemplate(v);
  if (!spec) return "—";
  const i = TEMPLATE_IDS.indexOf(spec.id);
  return `${spec.label} (${i + 1}/${TEMPLATES.length})`;
}

/** Choix stable pour un débiteur : même clé → même modèle. */
export function pickTemplate(seed: string): TemplateId {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return TEMPLATE_IDS[h % TEMPLATE_IDS.length];
}

/**
 * Les toutes premières factures tiraient leur design parmi 4 modèles, sans
 * le mémoriser. On peut le recalculer depuis leur numéro pour leur rester
 * fidèle quand on en crée une nouvelle du même débiteur.
 */
const LEGACY_PICK = ["classic", "minimal", "band", "serif"] as const;

export function inferLegacyTemplate(number: string | null | undefined): TemplateId | null {
  if (!number) return null;
  let h = 0;
  for (let i = 0; i < number.length; i++) h = (h * 31 + number.charCodeAt(i)) >>> 0;
  const old = LEGACY_PICK[h % LEGACY_PICK.length];
  return LEGACY[old] ?? null;
}

export function nextTemplate(v: string | null | undefined): TemplateId {
  const cur = resolveTemplate(v)?.id ?? TEMPLATE_IDS[0];
  const i = TEMPLATE_IDS.indexOf(cur);
  return TEMPLATE_IDS[(i + 1) % TEMPLATE_IDS.length];
}

/**
 * Génération du PDF « facture reconstituée » pour une ligne de relevé
 * marquée « À créer » (le fournisseur ne nous enverra jamais de facture).
 *
 * 8 structures × 5 styles typographiques = 40 modèles (voir
 * lib/invoice-templates.ts). Le contenu reste volontairement générique et
 * en anglais : une seule ligne, pas de TVA.
 */

import type { PDFFont, PDFPage } from "pdf-lib";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { Merchant } from "./merchants";
import {
  resolveTemplate,
  type LayoutId,
  type StyleId,
} from "./invoice-templates";

export type { TemplateId as InvoiceTemplate } from "./invoice-templates";
export {
  TEMPLATES,
  TEMPLATE_IDS,
  LAYOUT_IDS,
  STYLE_IDS,
  LAYOUT_LABELS,
  STYLE_LABELS,
  inferLegacyTemplate,
  isTemplate,
  nextTemplate,
  pickTemplate,
  resolveTemplate,
  templateLabel,
} from "./invoice-templates";

export type LogoImage = { data: Uint8Array; kind: "png" | "jpg" };

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const MARGIN = 52;

type RGB = ReturnType<typeof rgb>;

const INK = rgb(0.09, 0.1, 0.12);
const MUTED = rgb(0.42, 0.44, 0.48);
const LINE = rgb(0.82, 0.83, 0.85);
const WHITE = rgb(1, 1, 1);
const SOFT = rgb(0.84, 0.86, 0.89);

type FontFamily = "helvetica" | "times" | "courier";
type RuleKind = "thin" | "bold" | "dotted" | "none";

type StyleSpec = {
  family: FontFamily;
  accent: RGB;
  rule: RuleKind;
};

const STYLES: Record<StyleId, StyleSpec> = {
  sans: { family: "helvetica", accent: rgb(0.1, 0.11, 0.13), rule: "thin" },
  steel: { family: "helvetica", accent: rgb(0.17, 0.29, 0.43), rule: "bold" },
  serif: { family: "times", accent: rgb(0.24, 0.17, 0.11), rule: "thin" },
  mono: { family: "courier", accent: rgb(0.08, 0.08, 0.08), rule: "dotted" },
  warm: { family: "helvetica", accent: rgb(0.42, 0.33, 0.25), rule: "none" },
};

const FONT_IDS: Record<FontFamily, { regular: StandardFonts; bold: StandardFonts }> = {
  helvetica: { regular: StandardFonts.Helvetica, bold: StandardFonts.HelveticaBold },
  times: { regular: StandardFonts.TimesRoman, bold: StandardFonts.TimesRomanBold },
  courier: { regular: StandardFonts.Courier, bold: StandardFonts.CourierBold },
};

function isPng(b: Uint8Array): boolean {
  return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
}
function isJpg(b: Uint8Array): boolean {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

/**
 * Récupère le logo du marchand depuis son domaine. Renvoie null si rien
 * d'exploitable — dans ce cas la facture part sans logo.
 */
export async function fetchMerchantLogo(domain: string): Promise<LogoImage | null> {
  const token = process.env.LOGO_DEV_TOKEN;
  const urls = [
    ...(token
      ? [`https://img.logo.dev/${domain}?token=${token}&size=256&format=png`]
      : []),
    `https://www.google.com/s2/favicons?domain=${domain}&sz=256`,
  ];

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(6_000),
        cache: "no-store",
        headers: { "user-agent": "factura-self-invoice/1.0" },
      });
      if (!res.ok) continue;
      const buf = new Uint8Array(await res.arrayBuffer());
      if (buf.length < 64 || buf.length > 600_000) continue;
      if (isPng(buf)) return { data: buf, kind: "png" };
      if (isJpg(buf)) return { data: buf, kind: "jpg" };
    } catch (e) {
      console.warn("[self-invoice] logo fetch failed", url, (e as Error).message);
    }
  }
  return null;
}

export type SelfInvoiceData = {
  merchant: Merchant;
  logo: LogoImage | null;
  /** Ex : "INV-202608-014" */
  number: string;
  /** Date ISO de la ligne de relevé. */
  dateIso: string;
  amount: number;
  currency: string;
  description: string;
  template?: string;
};

const money = (n: number, currency: string) =>
  `${currency} ${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(n))}`;

const amountOnly = (n: number) =>
  new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(n));

function shortDate(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function fit(text: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && font.widthOfTextAtSize(`${out}…`, size) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

function rightAt(text: string, font: PDFFont, size: number, right: number): number {
  return right - font.widthOfTextAtSize(text, size);
}

const BILL_TO_LINES = [
  "FameLink SA",
  "Les Mengartes 37",
  "2800 Delémont",
  "Switzerland",
];

type LogoDraw = {
  width: number;
  height: number;
  draw: (o: { x: number; y: number; width: number; height: number }) => void;
};

type Ctx = {
  page: PDFPage;
  regular: PDFFont;
  bold: PDFFont;
  data: SelfInvoiceData;
  logo: LogoDraw | null;
  style: StyleSpec;
};

function logoSize(ctx: Ctx, maxW: number, maxH: number): { width: number; height: number } {
  if (!ctx.logo) return { width: 0, height: 0 };
  const scale = Math.min(maxW / ctx.logo.width, maxH / ctx.logo.height, 1);
  return { width: ctx.logo.width * scale, height: ctx.logo.height * scale };
}

/** Trace un filet selon le style (fin, épais, pointillé, ou rien). */
function hrule(
  ctx: Ctx,
  y: number,
  x1 = MARGIN,
  x2 = PAGE_W - MARGIN,
  force?: RuleKind,
) {
  const kind = force ?? ctx.style.rule;
  if (kind === "none") return;
  ctx.page.drawLine({
    start: { x: x1, y },
    end: { x: x2, y },
    thickness: kind === "bold" ? 1.5 : 0.7,
    color: kind === "bold" ? ctx.style.accent : LINE,
    dashArray: kind === "dotted" ? [1.2, 2.2] : undefined,
  });
}

function vrule(ctx: Ctx, x: number, y1: number, y2: number) {
  const kind = ctx.style.rule;
  if (kind === "none") return;
  ctx.page.drawLine({
    start: { x, y: y1 },
    end: { x, y: y2 },
    thickness: kind === "bold" ? 1.1 : 0.6,
    color: LINE,
    dashArray: kind === "dotted" ? [1.2, 2.2] : undefined,
  });
}

function drawBillTo(ctx: Ctx, x: number, y: number, light = false) {
  const { page, regular, bold } = ctx;
  page.drawText("BILL TO", {
    x,
    y,
    size: 7.5,
    font: regular,
    color: light ? SOFT : MUTED,
  });
  BILL_TO_LINES.forEach((text, i) => {
    const size = i === 0 ? 11 : 9;
    const font = i === 0 ? bold : regular;
    const color = i === 0 ? (light ? WHITE : INK) : light ? SOFT : MUTED;
    page.drawText(text, { x, y: y - 18 - i * 13, size, font, color });
  });
}

function drawFooter(ctx: Ctx, yBase = 78, xBase = MARGIN) {
  const lines = [
    "Reconstructed supporting document — not issued by the supplier.",
    `Reference: bank statement line #${ctx.data.number.split("-").pop()} · ${ctx.data.currency} account`,
    "Generated by Factura for internal accounting purposes.",
  ];
  lines.forEach((line, i) => {
    ctx.page.drawText(line, {
      x: xBase,
      y: yBase - i * 11,
      size: 7,
      font: ctx.regular,
      color: MUTED,
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Classique
// ─────────────────────────────────────────────────────────────────────────────
function drawClassic(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const right = PAGE_W - MARGIN;

  let logoBottom = PAGE_H - MARGIN;
  if (ctx.logo) {
    const s = logoSize(ctx, 128, 46);
    ctx.logo.draw({ x: right - s.width, y: PAGE_H - MARGIN - s.height, ...s });
    logoBottom = PAGE_H - MARGIN - s.height;
  }

  page.drawText(fit(data.merchant.name, bold, 17, ctx.logo ? 300 : 430), {
    x: MARGIN,
    y: PAGE_H - MARGIN - 14,
    size: 17,
    font: bold,
    color: INK,
  });
  page.drawText("INVOICE", {
    x: MARGIN,
    y: PAGE_H - MARGIN - 34,
    size: 8,
    font: regular,
    color: MUTED,
  });

  const metaY = ctx.logo ? logoBottom - 14 : PAGE_H - MARGIN - 14;
  page.drawText(`No. ${data.number}`, {
    x: rightAt(`No. ${data.number}`, regular, 8.5, right),
    y: metaY,
    size: 8.5,
    font: regular,
    color: MUTED,
  });
  page.drawText(shortDate(data.dateIso), {
    x: rightAt(shortDate(data.dateIso), regular, 8.5, right),
    y: metaY - 12,
    size: 8.5,
    font: regular,
    color: MUTED,
  });

  hrule(ctx, 660, MARGIN, right);
  drawBillTo(ctx, MARGIN, 636);

  const tableTop = 512;
  page.drawText("DESCRIPTION", { x: MARGIN, y: tableTop, size: 7.5, font: regular, color: MUTED });
  page.drawText("AMOUNT", {
    x: rightAt("AMOUNT", regular, 7.5, right),
    y: tableTop,
    size: 7.5,
    font: regular,
    color: MUTED,
  });
  hrule(ctx, tableTop - 8, MARGIN, right);

  const amountText = money(data.amount, data.currency);
  const rowY = tableTop - 30;
  page.drawText(fit(data.description, regular, 10, right - MARGIN - 130), {
    x: MARGIN,
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 10, right),
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });
  hrule(ctx, rowY - 14, MARGIN, right);

  const totalY = rowY - 40;
  page.drawText("Total due", { x: right - 220, y: totalY, size: 10, font: bold, color: INK });
  page.drawText(amountText, {
    x: rightAt(amountText, bold, 11, right),
    y: totalY,
    size: 11,
    font: bold,
    color: INK,
  });
  page.drawText("No VAT applied.", {
    x: MARGIN,
    y: totalY - 16,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. Épurée
// ─────────────────────────────────────────────────────────────────────────────
function drawMinimal(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const right = PAGE_W - MARGIN;
  const top = PAGE_H - 64;

  if (ctx.logo) {
    const s = logoSize(ctx, 96, 32);
    ctx.logo.draw({ x: MARGIN, y: top, ...s });
  }

  const nameY = ctx.logo ? top - 26 : top + 4;
  page.drawText(data.merchant.name.toUpperCase(), {
    x: MARGIN,
    y: nameY,
    size: 8.5,
    font: regular,
    color: MUTED,
  });

  page.drawText("Invoice", { x: MARGIN, y: nameY - 40, size: 32, font: bold, color: INK });
  page.drawText(shortDate(data.dateIso), {
    x: MARGIN,
    y: nameY - 58,
    size: 9,
    font: regular,
    color: MUTED,
  });
  page.drawText(data.number, {
    x: MARGIN,
    y: nameY - 72,
    size: 9,
    font: regular,
    color: MUTED,
  });

  const big = amountOnly(data.amount);
  page.drawText(data.currency.toUpperCase(), {
    x: rightAt(data.currency.toUpperCase(), regular, 8, right),
    y: nameY - 22,
    size: 8,
    font: regular,
    color: MUTED,
  });
  page.drawText(big, {
    x: rightAt(big, bold, 30, right),
    y: nameY - 56,
    size: 30,
    font: bold,
    color: INK,
  });

  hrule(ctx, nameY - 96, MARGIN, right, ctx.style.rule === "none" ? "thin" : undefined);

  page.drawText(fit(data.description, regular, 11, right - MARGIN), {
    x: MARGIN,
    y: nameY - 122,
    size: 11,
    font: regular,
    color: INK,
  });
  page.drawText("1 ×", {
    x: rightAt("1 ×", regular, 9, right),
    y: nameY - 122,
    size: 9,
    font: regular,
    color: MUTED,
  });

  drawBillTo(ctx, MARGIN, nameY - 205);
  page.drawText("No VAT applied.", {
    x: MARGIN,
    y: nameY - 282,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. Bandeau
// ─────────────────────────────────────────────────────────────────────────────
function drawBand(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const right = PAGE_W - MARGIN;
  const bandH = 118;

  page.drawRectangle({
    x: 0,
    y: PAGE_H - bandH,
    width: PAGE_W,
    height: bandH,
    color: ctx.style.accent,
  });

  page.drawText(fit(data.merchant.name, bold, 18, ctx.logo ? 300 : 440), {
    x: MARGIN,
    y: PAGE_H - bandH / 2 - 6,
    size: 18,
    font: bold,
    color: WHITE,
  });
  page.drawText("INVOICE", {
    x: MARGIN,
    y: PAGE_H - bandH / 2 - 24,
    size: 7.5,
    font: regular,
    color: SOFT,
  });

  if (ctx.logo) {
    const s = logoSize(ctx, 120, 44);
    ctx.logo.draw({ x: right - s.width, y: PAGE_H - bandH / 2 - s.height / 2, ...s });
  }

  const metaY = PAGE_H - bandH - 30;
  page.drawText("INVOICE NO.", { x: MARGIN, y: metaY, size: 7, font: regular, color: MUTED });
  page.drawText(data.number, { x: MARGIN, y: metaY - 13, size: 10, font: bold, color: INK });

  page.drawText("DATE", { x: MARGIN + 200, y: metaY, size: 7, font: regular, color: MUTED });
  page.drawText(shortDate(data.dateIso), {
    x: MARGIN + 200,
    y: metaY - 13,
    size: 10,
    font: regular,
    color: INK,
  });

  drawBillTo(ctx, MARGIN, metaY - 46);

  const headY = 540;
  page.drawRectangle({
    x: MARGIN,
    y: headY - 6,
    width: right - MARGIN,
    height: 24,
    color: rgb(0.95, 0.96, 0.97),
  });
  page.drawText("DESCRIPTION", { x: MARGIN + 10, y: headY, size: 7.5, font: regular, color: MUTED });
  page.drawText("AMOUNT", {
    x: rightAt("AMOUNT", regular, 7.5, right - 10),
    y: headY,
    size: 7.5,
    font: regular,
    color: MUTED,
  });

  const rowY = headY - 34;
  page.drawText(fit(data.description, regular, 10, right - MARGIN - 140), {
    x: MARGIN + 10,
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });
  const amountText = money(data.amount, data.currency);
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 10, right - 10),
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });
  hrule(ctx, rowY - 14, MARGIN, right);

  const boxW = 220;
  const boxH = 54;
  const boxX = right - boxW;
  const boxY = rowY - 92;
  page.drawRectangle({ x: boxX, y: boxY, width: boxW, height: boxH, color: ctx.style.accent });
  page.drawText("TOTAL DUE", { x: boxX + 16, y: boxY + 30, size: 7.5, font: regular, color: SOFT });
  page.drawText(amountText, { x: boxX + 16, y: boxY + 12, size: 14, font: bold, color: WHITE });

  page.drawText("No VAT applied.", {
    x: MARGIN,
    y: boxY + 18,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx);
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. Centrée
// ─────────────────────────────────────────────────────────────────────────────
function drawCentered(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const right = PAGE_W - MARGIN;
  const centerX = (text: string, font: PDFFont, size: number) =>
    (PAGE_W - font.widthOfTextAtSize(text, size)) / 2;

  let y = PAGE_H - MARGIN;
  if (ctx.logo) {
    const s = logoSize(ctx, 110, 40);
    ctx.logo.draw({ x: (PAGE_W - s.width) / 2, y: y - s.height, ...s });
    y -= s.height + 22;
  }

  const name = fit(data.merchant.name, bold, 21, 430);
  page.drawText(name, { x: centerX(name, bold, 21), y: y - 8, size: 21, font: bold, color: INK });

  const title = "I N V O I C E";
  page.drawText(title, {
    x: centerX(title, regular, 9),
    y: y - 28,
    size: 9,
    font: regular,
    color: MUTED,
  });

  hrule(ctx, y - 44, MARGIN, right, "thin");
  hrule(ctx, y - 47, MARGIN, right, "thin");

  const colsY = y - 80;
  drawBillTo(ctx, MARGIN, colsY);

  page.drawText("INVOICE NO.", { x: MARGIN + 300, y: colsY, size: 7.5, font: regular, color: MUTED });
  page.drawText(data.number, { x: MARGIN + 300, y: colsY - 14, size: 10, font: regular, color: INK });
  page.drawText("DATE", { x: MARGIN + 300, y: colsY - 32, size: 7.5, font: regular, color: MUTED });
  page.drawText(shortDate(data.dateIso), {
    x: MARGIN + 300,
    y: colsY - 46,
    size: 10,
    font: regular,
    color: INK,
  });

  const tableTop = colsY - 96;
  hrule(ctx, tableTop + 12, MARGIN, right, "thin");
  page.drawText("DESCRIPTION", { x: MARGIN, y: tableTop, size: 7.5, font: regular, color: MUTED });
  page.drawText("AMOUNT", {
    x: rightAt("AMOUNT", regular, 7.5, right),
    y: tableTop,
    size: 7.5,
    font: regular,
    color: MUTED,
  });

  const rowY = tableTop - 26;
  page.drawText(fit(data.description, regular, 11, right - MARGIN - 140), {
    x: MARGIN,
    y: rowY,
    size: 11,
    font: regular,
    color: INK,
  });
  const amountText = money(data.amount, data.currency);
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 11, right),
    y: rowY,
    size: 11,
    font: regular,
    color: INK,
  });
  hrule(ctx, rowY - 12, MARGIN, right, "thin");

  const boxW = 210;
  const boxH = 46;
  const boxX = right - boxW;
  const boxY = rowY - 74;
  page.drawRectangle({
    x: boxX,
    y: boxY,
    width: boxW,
    height: boxH,
    borderColor: ctx.style.accent,
    borderWidth: 1,
  });
  page.drawText("Total due", { x: boxX + 14, y: boxY + 26, size: 9, font: regular, color: MUTED });
  page.drawText(amountText, {
    x: rightAt(amountText, bold, 13, boxX + boxW - 14),
    y: boxY + 10,
    size: 13,
    font: bold,
    color: INK,
  });

  page.drawText("No VAT applied.", {
    x: MARGIN,
    y: boxY + 20,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx);
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. Encadrée — tout dans un cadre, tableau bordé
// ─────────────────────────────────────────────────────────────────────────────
function drawBoxed(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const frame = 26;
  const x0 = frame + 26;
  const x1 = PAGE_W - frame - 26;
  const right = x1;

  page.drawRectangle({
    x: frame,
    y: frame,
    width: PAGE_W - 2 * frame,
    height: PAGE_H - 2 * frame,
    borderColor: ctx.style.accent,
    borderWidth: 1.2,
  });

  const top = PAGE_H - frame - 34;
  if (ctx.logo) {
    const s = logoSize(ctx, 110, 42);
    ctx.logo.draw({ x: right - s.width, y: top - s.height + 12, ...s });
  }

  page.drawText(fit(data.merchant.name, bold, 16, 290), {
    x: x0,
    y: top,
    size: 16,
    font: bold,
    color: INK,
  });
  page.drawText("INVOICE", { x: x0, y: top - 18, size: 7.5, font: regular, color: MUTED });

  const metaY = top - 52;
  page.drawText("NO.", { x: x0, y: metaY, size: 7, font: regular, color: MUTED });
  page.drawText(data.number, { x: x0, y: metaY - 12, size: 9.5, font: regular, color: INK });
  page.drawText("DATE", { x: x0 + 190, y: metaY, size: 7, font: regular, color: MUTED });
  page.drawText(shortDate(data.dateIso), {
    x: x0 + 190,
    y: metaY - 12,
    size: 9.5,
    font: regular,
    color: INK,
  });

  drawBillTo(ctx, x0, metaY - 46);

  // Tableau bordé
  const tableTop = 520;
  const tableBottom = tableTop - 46;
  page.drawRectangle({
    x: x0,
    y: tableBottom,
    width: right - x0,
    height: tableTop - tableBottom,
    borderColor: LINE,
    borderWidth: 0.8,
  });
  page.drawRectangle({
    x: x0,
    y: tableTop - 18,
    width: right - x0,
    height: 18,
    color: rgb(0.96, 0.97, 0.97),
  });
  page.drawText("DESCRIPTION", { x: x0 + 10, y: tableTop - 13, size: 7, font: regular, color: MUTED });
  page.drawText("AMOUNT", {
    x: rightAt("AMOUNT", regular, 7, right - 10),
    y: tableTop - 13,
    size: 7,
    font: regular,
    color: MUTED,
  });
  const amountText = money(data.amount, data.currency);
  page.drawText(fit(data.description, regular, 9.5, right - x0 - 150), {
    x: x0 + 10,
    y: tableBottom + 16,
    size: 9.5,
    font: regular,
    color: INK,
  });
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 9.5, right - 10),
    y: tableBottom + 16,
    size: 9.5,
    font: regular,
    color: INK,
  });

  const boxW = 200;
  const boxH = 48;
  const boxX = right - boxW;
  const boxY = tableBottom - 74;
  page.drawRectangle({ x: boxX, y: boxY, width: boxW, height: boxH, color: ctx.style.accent });
  page.drawText("TOTAL DUE", { x: boxX + 14, y: boxY + 28, size: 7, font: regular, color: SOFT });
  page.drawText(amountText, { x: boxX + 14, y: boxY + 10, size: 13, font: bold, color: WHITE });

  page.drawText("No VAT applied.", {
    x: x0,
    y: boxY + 18,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx, 64);
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. Colonne — bandeau vertical à gauche, contenu à droite
// ─────────────────────────────────────────────────────────────────────────────
function drawSplit(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const panelW = 186;
  const x0 = panelW + 40;
  const right = PAGE_W - MARGIN;

  page.drawRectangle({ x: 0, y: 0, width: panelW, height: PAGE_H, color: ctx.style.accent });

  if (ctx.logo) {
    const s = logoSize(ctx, 120, 44);
    ctx.logo.draw({ x: 30, y: PAGE_H - 90, ...s });
  }
  page.drawText(fit(data.merchant.name, bold, 15, panelW - 60), {
    x: 30,
    y: PAGE_H - (ctx.logo ? 120 : 90),
    size: 15,
    font: bold,
    color: WHITE,
  });
  page.drawText("INVOICE", {
    x: 30,
    y: PAGE_H - (ctx.logo ? 138 : 108),
    size: 7.5,
    font: regular,
    color: SOFT,
  });

  page.drawText("NO.", { x: 30, y: 300, size: 7, font: regular, color: SOFT });
  page.drawText(fit(data.number, regular, 8.5, panelW - 60), {
    x: 30,
    y: 288,
    size: 8.5,
    font: regular,
    color: WHITE,
  });
  page.drawText("DATE", { x: 30, y: 266, size: 7, font: regular, color: SOFT });
  page.drawText(shortDate(data.dateIso), { x: 30, y: 254, size: 8.5, font: regular, color: WHITE });

  page.drawText("TOTAL", { x: x0, y: PAGE_H - MARGIN - 6, size: 7.5, font: regular, color: MUTED });
  const big = amountOnly(data.amount);
  page.drawText(big, { x: x0, y: PAGE_H - MARGIN - 36, size: 28, font: bold, color: INK });
  page.drawText(data.currency.toUpperCase(), {
    x: x0,
    y: PAGE_H - MARGIN - 52,
    size: 8,
    font: regular,
    color: MUTED,
  });

  hrule(ctx, PAGE_H - MARGIN - 72, x0, right);
  drawBillTo(ctx, x0, PAGE_H - MARGIN - 96);

  const tableTop = 470;
  page.drawText("DESCRIPTION", { x: x0, y: tableTop, size: 7.5, font: regular, color: MUTED });
  hrule(ctx, tableTop - 8, x0, right);
  page.drawText(fit(data.description, regular, 10.5, right - x0 - 110), {
    x: x0,
    y: tableTop - 30,
    size: 10.5,
    font: regular,
    color: INK,
  });
  const amountText = money(data.amount, data.currency);
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 10.5, right),
    y: tableTop - 30,
    size: 10.5,
    font: regular,
    color: INK,
  });
  hrule(ctx, tableTop - 44, x0, right);

  page.drawText("No VAT applied.", {
    x: x0,
    y: tableTop - 70,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx, 78, x0);
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. Registre — colonnes séparées, en-têtes capitales, totaux empilés
// ─────────────────────────────────────────────────────────────────────────────
function drawLedger(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const x0 = MARGIN;
  const right = PAGE_W - MARGIN;

  if (ctx.logo) {
    const s = logoSize(ctx, 90, 34);
    ctx.logo.draw({ x: right - s.width, y: PAGE_H - MARGIN - s.height, ...s });
  }

  page.drawText(fit(data.merchant.name, bold, 14, ctx.logo ? 330 : 470), {
    x: x0,
    y: PAGE_H - MARGIN - 4,
    size: 14,
    font: bold,
    color: INK,
  });
  page.drawText(`INVOICE ${data.number}`, {
    x: x0,
    y: PAGE_H - MARGIN - 20,
    size: 8,
    font: regular,
    color: MUTED,
  });
  page.drawText(`Date ${shortDate(data.dateIso)}`, {
    x: x0,
    y: PAGE_H - MARGIN - 32,
    size: 8,
    font: regular,
    color: MUTED,
  });

  hrule(ctx, PAGE_H - MARGIN - 46, x0, right, "bold");

  drawBillTo(ctx, x0, PAGE_H - MARGIN - 70);

  // Colonnes
  const colDate = x0;
  // Largeur suffisante pour la date même en Courier (police large).
  const colDesc = x0 + 112;
  const colAmt = right - 120;
  const tableTop = 505;
  const tableBottom = 452;
  const headH = 20;

  page.drawText("DATE", { x: colDate + 8, y: tableTop - 14, size: 6.5, font: regular, color: MUTED });
  page.drawText("DESCRIPTION", { x: colDesc + 8, y: tableTop - 14, size: 6.5, font: regular, color: MUTED });
  page.drawText("AMOUNT", {
    x: rightAt("AMOUNT", regular, 6.5, right - 8),
    y: tableTop - 14,
    size: 6.5,
    font: regular,
    color: MUTED,
  });

  page.drawLine({
    start: { x: x0, y: tableTop - headH },
    end: { x: right, y: tableTop - headH },
    thickness: 0.8,
    color: INK,
  });
  page.drawLine({
    start: { x: x0, y: tableBottom },
    end: { x: right, y: tableBottom },
    thickness: 0.8,
    color: INK,
  });
  vrule(ctx, colDesc - 4, tableBottom, tableTop - headH);
  vrule(ctx, colAmt - 4, tableBottom, tableTop - headH);

  page.drawText(fit(shortDate(data.dateIso), regular, 8.5, colDesc - colDate - 18), {
    x: colDate + 8,
    y: tableBottom + 16,
    size: 8.5,
    font: regular,
    color: MUTED,
  });
  page.drawText(fit(data.description, regular, 9.5, colAmt - colDesc - 20), {
    x: colDesc + 8,
    y: tableBottom + 16,
    size: 9.5,
    font: regular,
    color: INK,
  });
  const amountText = money(data.amount, data.currency);
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 9.5, right - 8),
    y: tableBottom + 16,
    size: 9.5,
    font: regular,
    color: INK,
  });

  // Totaux empilés
  const totalsY = tableBottom - 40;
  page.drawText("SUBTOTAL", {
    x: right - 210,
    y: totalsY,
    size: 8,
    font: regular,
    color: MUTED,
  });
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 9.5, right),
    y: totalsY,
    size: 9.5,
    font: regular,
    color: INK,
  });
  page.drawText("VAT", { x: right - 210, y: totalsY - 16, size: 8, font: regular, color: MUTED });
  page.drawText("—", { x: rightAt("—", regular, 9.5, right), y: totalsY - 16, size: 9.5, font: regular, color: MUTED });

  hrule(ctx, totalsY - 28, right - 210, right, "bold");

  page.drawText("TOTAL", {
    x: right - 210,
    y: totalsY - 44,
    size: 8.5,
    font: bold,
    color: INK,
  });
  page.drawText(amountText, {
    x: rightAt(amountText, bold, 11, right),
    y: totalsY - 44,
    size: 11,
    font: bold,
    color: INK,
  });

  page.drawText("No VAT applied.", {
    x: x0,
    y: totalsY - 44,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx);
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. Carte — fond teinté, carte blanche centrée
// ─────────────────────────────────────────────────────────────────────────────
function drawCard(ctx: Ctx) {
  const { page, regular, bold, data } = ctx;
  const cardX = 58;
  const cardW = PAGE_W - 2 * cardX;
  const cardTop = PAGE_H - 96;
  const cardBottom = 120;
  const inner = cardX + 34;
  const right = cardX + cardW - 34;

  page.drawRectangle({
    x: 0,
    y: 0,
    width: PAGE_W,
    height: PAGE_H,
    color: rgb(0.955, 0.96, 0.965),
  });
  page.drawRectangle({
    x: cardX + 4,
    y: cardBottom - 4,
    width: cardW,
    height: cardTop - cardBottom,
    color: rgb(0.9, 0.905, 0.915),
  });
  page.drawRectangle({
    x: cardX,
    y: cardBottom,
    width: cardW,
    height: cardTop - cardBottom,
    color: WHITE,
    borderColor: LINE,
    borderWidth: 0.6,
  });

  let y = cardTop - 40;
  if (ctx.logo) {
    const s = logoSize(ctx, 110, 38);
    ctx.logo.draw({ x: (PAGE_W - s.width) / 2, y: y - s.height + 12, ...s });
    y -= s.height + 6;
  }

  const name = fit(data.merchant.name, bold, 18, cardW - 80);
  page.drawText(name, {
    x: (PAGE_W - bold.widthOfTextAtSize(name, 18)) / 2,
    y: y - 14,
    size: 18,
    font: bold,
    color: INK,
  });
  const title = "INVOICE";
  page.drawText(title, {
    x: (PAGE_W - regular.widthOfTextAtSize(title, 7.5)) / 2,
    y: y - 30,
    size: 7.5,
    font: regular,
    color: MUTED,
  });

  hrule(ctx, y - 48, inner, right);

  const colsY = y - 74;
  drawBillTo(ctx, inner, colsY);
  page.drawText("NO.", { x: inner + 210, y: colsY, size: 7.5, font: regular, color: MUTED });
  page.drawText(data.number, { x: inner + 210, y: colsY - 14, size: 9.5, font: regular, color: INK });
  page.drawText("DATE", { x: inner + 210, y: colsY - 32, size: 7.5, font: regular, color: MUTED });
  page.drawText(shortDate(data.dateIso), {
    x: inner + 210,
    y: colsY - 46,
    size: 9.5,
    font: regular,
    color: INK,
  });

  const tableTop = colsY - 92;
  page.drawText("DESCRIPTION", { x: inner, y: tableTop, size: 7.5, font: regular, color: MUTED });
  page.drawText("AMOUNT", {
    x: rightAt("AMOUNT", regular, 7.5, right),
    y: tableTop,
    size: 7.5,
    font: regular,
    color: MUTED,
  });
  hrule(ctx, tableTop - 8, inner, right);

  const rowY = tableTop - 28;
  page.drawText(fit(data.description, regular, 10, right - inner - 120), {
    x: inner,
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });
  const amountText = money(data.amount, data.currency);
  page.drawText(amountText, {
    x: rightAt(amountText, regular, 10, right),
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });

  const totalY = rowY - 56;
  page.drawText("TOTAL DUE", { x: inner, y: totalY + 8, size: 7.5, font: regular, color: MUTED });
  page.drawText(amountText, { x: inner, y: totalY - 10, size: 18, font: bold, color: ctx.style.accent });

  page.drawText("No VAT applied.", {
    x: inner,
    y: totalY - 28,
    size: 8,
    font: regular,
    color: MUTED,
  });

  drawFooter(ctx, 66);
}

const RENDERERS: Record<LayoutId, (ctx: Ctx) => void> = {
  classic: drawClassic,
  minimal: drawMinimal,
  band: drawBand,
  serif: drawCentered,
  boxed: drawBoxed,
  split: drawSplit,
  ledger: drawLedger,
  card: drawCard,
};

export async function buildSelfInvoicePdf(d: SelfInvoiceData): Promise<Uint8Array> {
  const spec = resolveTemplate(d.template) ?? resolveTemplate("classic-sans")!;

  const pdf = await PDFDocument.create();
  pdf.setTitle(`${d.number} — ${d.merchant.name}`);
  pdf.setSubject("Invoice");
  pdf.setProducer("Factura");
  const page = pdf.addPage([PAGE_W, PAGE_H]);

  const style = STYLES[spec.style];
  const fontIds = FONT_IDS[style.family];
  const regular = await pdf.embedFont(fontIds.regular);
  const bold = await pdf.embedFont(fontIds.bold);

  let logo: LogoDraw | null = null;
  if (d.logo) {
    try {
      const img =
        d.logo.kind === "png" ? await pdf.embedPng(d.logo.data) : await pdf.embedJpg(d.logo.data);
      logo = {
        width: img.width,
        height: img.height,
        draw: (o) => page.drawImage(img, o),
      };
    } catch (e) {
      console.warn("[self-invoice] logo embed failed", (e as Error).message);
    }
  }

  RENDERERS[spec.layout]({
    page,
    regular,
    bold,
    data: d,
    logo,
    style,
  });

  return pdf.save();
}

/**
 * Génération du PDF « facture reconstituée » pour une ligne de relevé
 * marquée « À créer » (le fournisseur ne nous enverra jamais de facture).
 *
 * Contenu volontairement générique et en anglais :
 *   - en-tête = marchand (nom + logo si on en a trouvé un)
 *   - une seule ligne : "Usage — August 2026" (ou "Credit")
 *   - pas de TVA
 *
 * Aucune donnée inventée au-delà du nécessaire : pas d'adresse, pas de
 * numéro de TVA, pas de détail produit.
 */

import type { PDFFont } from "pdf-lib";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { Merchant } from "./merchants";

export type LogoImage = { data: Uint8Array; kind: "png" | "jpg" };

const PAGE_W = 595.28; // A4
const PAGE_H = 841.89;
const MARGIN = 52;

const INK = rgb(0.09, 0.1, 0.12);
const MUTED = rgb(0.42, 0.44, 0.48);
const LINE = rgb(0.82, 0.83, 0.85);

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
  /** "Usage — August 2026" ou "Credit". */
  description: string;
};

const money = (n: number, currency: string) =>
  `${currency} ${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(n))}`;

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

/** Tronque un texte pour qu'il tienne dans `maxWidth`. */
function fit(text: string, font: PDFFont, size: number, maxWidth: number): string {
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && font.widthOfTextAtSize(`${out}…`, size) > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out.trimEnd()}…`;
}

export async function buildSelfInvoicePdf(d: SelfInvoiceData): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${d.number} — ${d.merchant.name}`);
  pdf.setSubject("Invoice");
  pdf.setProducer("Factura");
  const page = pdf.addPage([PAGE_W, PAGE_H]);

  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const right = PAGE_W - MARGIN;

  // ---- Logo (haut droite) ----
  let logoBottom = PAGE_H - MARGIN;
  if (d.logo) {
    try {
      const img =
        d.logo.kind === "png"
          ? await pdf.embedPng(d.logo.data)
          : await pdf.embedJpg(d.logo.data);
      const maxW = 128;
      const maxH = 46;
      const scale = Math.min(maxW / img.width, maxH / img.height, 1);
      const w = img.width * scale;
      const h = img.height * scale;
      page.drawImage(img, { x: right - w, y: PAGE_H - MARGIN - h, width: w, height: h });
      logoBottom = PAGE_H - MARGIN - h;
    } catch (e) {
      console.warn("[self-invoice] logo embed failed", (e as Error).message);
    }
  }

  // ---- En-tête marchand ----
  const nameMaxW = d.logo ? 300 : 430;
  page.drawText(fit(d.merchant.name, bold, 17, nameMaxW), {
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

  // ---- Métadonnées (droite, sous le logo) ----
  if (d.logo) {
    const metaY = logoBottom - 14;
    page.drawText(`No. ${d.number}`, {
      x: right - regular.widthOfTextAtSize(`No. ${d.number}`, 8.5),
      y: metaY,
      size: 8.5,
      font: regular,
      color: MUTED,
    });
    page.drawText(shortDate(d.dateIso), {
      x: right - regular.widthOfTextAtSize(shortDate(d.dateIso), 8.5),
      y: metaY - 12,
      size: 8.5,
      font: regular,
      color: MUTED,
    });
  } else {
    page.drawText(`No. ${d.number}`, {
      x: right - regular.widthOfTextAtSize(`No. ${d.number}`, 9),
      y: PAGE_H - MARGIN - 14,
      size: 9,
      font: regular,
      color: MUTED,
    });
    page.drawText(shortDate(d.dateIso), {
      x: right - regular.widthOfTextAtSize(shortDate(d.dateIso), 9),
      y: PAGE_H - MARGIN - 30,
      size: 9,
      font: regular,
      color: MUTED,
    });
  }

  // ---- Séparateur ----
  page.drawLine({
    start: { x: MARGIN, y: 660 },
    end: { x: right, y: 660 },
    thickness: 0.7,
    color: LINE,
  });

  // ---- Billed to ----
  page.drawText("BILL TO", { x: MARGIN, y: 636, size: 7.5, font: regular, color: MUTED });
  page.drawText("FameLink SA", { x: MARGIN, y: 618, size: 11, font: bold, color: INK });
  page.drawText("Switzerland", { x: MARGIN, y: 604, size: 9, font: regular, color: MUTED });

  // ---- Détail ----
  const tableTop = 560;
  page.drawText("DESCRIPTION", {
    x: MARGIN,
    y: tableTop,
    size: 7.5,
    font: regular,
    color: MUTED,
  });
  page.drawText("AMOUNT", {
    x: right - regular.widthOfTextAtSize("AMOUNT", 7.5),
    y: tableTop,
    size: 7.5,
    font: regular,
    color: MUTED,
  });
  page.drawLine({
    start: { x: MARGIN, y: tableTop - 8 },
    end: { x: right, y: tableTop - 8 },
    thickness: 0.7,
    color: LINE,
  });

  const amountText = money(d.amount, d.currency);
  const rowY = tableTop - 30;
  page.drawText(fit(d.description, regular, 10, right - MARGIN - 130), {
    x: MARGIN,
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });
  page.drawText(amountText, {
    x: right - regular.widthOfTextAtSize(amountText, 10),
    y: rowY,
    size: 10,
    font: regular,
    color: INK,
  });
  page.drawLine({
    start: { x: MARGIN, y: rowY - 14 },
    end: { x: right, y: rowY - 14 },
    thickness: 0.7,
    color: LINE,
  });

  // ---- Total ----
  const totalY = rowY - 40;
  page.drawText("Total due", { x: right - 220, y: totalY, size: 10, font: bold, color: INK });
  page.drawText(amountText, {
    x: right - bold.widthOfTextAtSize(amountText, 11),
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

  // ---- Pied de page ----
  const footer = [
    "Reconstructed supporting document — not issued by the supplier.",
    `Reference: bank statement line #${d.number.split("-").pop()} · ${d.currency} account`,
    "Generated by Factura for internal accounting purposes.",
  ];
  footer.forEach((line, i) => {
    page.drawText(line, {
      x: MARGIN,
      y: 78 - i * 11,
      size: 7,
      font: regular,
      color: MUTED,
    });
  });

  return pdf.save();
}

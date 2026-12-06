/**
 * Factures « à créer » : lignes de relevé marquées `a_creer` (le marchand
 * nous a débités sans jamais envoyer de facture).
 *
 * Deux étapes, séparées volontairement :
 *   1. `buildSelfInvoice` — lit la ligne, résout le marchand, génère le PDF.
 *      N'écrit RIEN en base : sert à l'aperçu.
 *   2. `createSelfInvoice` — reprend le même PDF (déterministe), crée la
 *      facture, la classe, l'envoie sur Drive et la passe en `matched`.
 *      Appelée seulement quand l'utilisateur a validé.
 */

import { classifyAgainstMappings } from "./auto-classify";
import { uploadMatchedInvoiceToDrive } from "./auto-process";
import {
  getAllMappings,
  getExcelSheet,
  getInvoiceWithAttachment,
  insertIncomingInvoice,
  updateInvoice,
} from "./db";
import { parseDate } from "./excel-match";
import {
  rowAmount,
  rowDescription,
  sheetColumns,
  shortDescription,
} from "./excel-row-display";
import { buildFinalName, dateInStatementMonth } from "./format";
import type { AccountCurrency } from "./types";
import { resolveMerchant, type Merchant } from "./merchants";
import {
  buildSelfInvoicePdf,
  fetchMerchantLogo,
  type LogoImage,
} from "./self-invoice";

export type ToCreateRow = {
  month: string;
  accountCurrency: AccountCurrency;
  rowNumber: number;
  /** Libellé complet du relevé (pour l'infobulle / les logs). */
  description: string;
  /** Libellé court affiché. */
  label: string;
  /** Montant absolu débité. */
  amount: number;
  /** Date ISO de la ligne (YYYY-MM-DD). */
  dateIso: string;
};

/** Lit une ligne de relevé et en extrait ce qu'il faut pour la facture. */
export async function loadToCreateRow(
  month: string,
  accountCurrency: AccountCurrency,
  rowNumber: number,
): Promise<ToCreateRow | null> {
  const sheet = await getExcelSheet(month, accountCurrency);
  if (!sheet) return null;
  const cols = sheetColumns({ headers: sheet.headers, rows: sheet.rows });
  const idx = rowNumber - 2;
  const row = sheet.rows[idx];
  if (!row) return null;

  const raw = rowAmount(row, cols);
  if (raw == null) return null;
  // Seules les sorties d'argent deviennent une facture.
  if (raw >= 0) return null;

  const description = rowDescription(row, cols);
  const dateIso = parseDate(cols.idxDate >= 0 ? row[cols.idxDate] : null);

  return {
    month,
    accountCurrency,
    rowNumber,
    description,
    label: shortDescription(description),
    amount: Math.abs(raw),
    dateIso: dateIso ?? `${month}-01`,
  };
}

function monthLabel(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** Position générique, aucune description produit. */
function lineDescription(row: ToCreateRow): string {
  if (/credit|refund|remboursement|avoir/i.test(row.description)) return "Credit";
  return `Usage — ${monthLabel(row.dateIso)}`;
}

export function selfInvoiceNumber(row: ToCreateRow): string {
  return `INV-${row.month.replace("-", "")}-${String(row.rowNumber).padStart(3, "0")}`;
}

export function selfInvoiceId(row: ToCreateRow): string {
  return `inv-self-${row.month}-${row.accountCurrency}-${row.rowNumber}`;
}

export type BuiltSelfInvoice = {
  row: ToCreateRow;
  merchant: Merchant;
  logo: LogoImage | null;
  number: string;
  description: string;
  pdf: Uint8Array;
};

/** Génère le PDF sans rien persister. Déterministe : le même appel produit
 *  le même octet-à-octet (sauf logo distant qui peut changer de version). */
export async function buildSelfInvoice(
  month: string,
  accountCurrency: AccountCurrency,
  rowNumber: number,
): Promise<BuiltSelfInvoice | null> {
  const row = await loadToCreateRow(month, accountCurrency, rowNumber);
  if (!row) return null;

  const merchant = await resolveMerchant(row.label || row.description);
  const logo = merchant.domain ? await fetchMerchantLogo(merchant.domain) : null;
  const number = selfInvoiceNumber(row);
  const description = lineDescription(row);

  const pdf = await buildSelfInvoicePdf({
    merchant,
    logo,
    number,
    dateIso: row.dateIso,
    amount: row.amount,
    currency: row.accountCurrency,
    description,
  });

  return { row, merchant, logo, number, description, pdf };
}

export type CreatedSelfInvoice = {
  id: string;
  number: string;
  creditor: string;
  folderCode: string;
  folderLabel: string;
  finalName: string;
  uploadedToDrive: boolean;
  drivePath: string | null;
  uploadReason?: string;
  alreadyExists?: boolean;
};

/**
 * Crée vraiment la facture (appelé après validation dans l'aperçu).
 * Idempotent : l'id est déterministe, une seconde validation ne crée pas
 * de doublon.
 */
export async function createSelfInvoice(
  month: string,
  accountCurrency: AccountCurrency,
  rowNumber: number,
): Promise<CreatedSelfInvoice | null> {
  const built = await buildSelfInvoice(month, accountCurrency, rowNumber);
  if (!built) return null;

  const { row, merchant, number, pdf } = built;
  const id = selfInvoiceId(row);

  const existing = await getInvoiceWithAttachment(id).catch(() => null);
  if (existing) {
    return {
      id,
      number,
      creditor: existing.invoice.creditor ?? merchant.name,
      folderCode: existing.invoice.folderCode ?? "NC",
      folderLabel: existing.invoice.folderLabel ?? "Charges non classées",
      finalName: existing.invoice.finalName ?? number,
      uploadedToDrive: !!existing.invoice.drivePath,
      drivePath: existing.invoice.drivePath,
      alreadyExists: true,
    };
  }

  // 1. Insertion : le PDF sert d'attachement, comme une facture reçue.
  await insertIncomingInvoice({
    id,
    mailboxId: "self-billed",
    sourceMessageId: id,
    subject: `${merchant.name} — facture reconstituée`,
    fromEmail: "self-billed@factura.local",
    mailbox: "À créer (auto)",
    receivedAt: `${row.dateIso}T12:00:00.000Z`,
    attachmentName: `${number}.pdf`,
    attachmentBytes: pdf.length,
    attachmentB64: Buffer.from(pdf).toString("base64"),
    accountCurrency: row.accountCurrency,
  });

  // 2. Classement comptable : même pipeline que le reste (regex → cache → LLM).
  const mappings = await getAllMappings();
  const classify = await classifyAgainstMappings({
    mappings,
    creditor: merchant.name,
    subject: row.description,
    fromEmail: "self-billed@factura.local",
  });
  const folderCode = classify.mapping?.folderCode ?? "NC";
  const folderLabel = classify.mapping?.folderLabel ?? "Charges non classées";
  const invoiceDate = dateInStatementMonth(row.dateIso, row.month);
  const finalName =
    buildFinalName(invoiceDate, merchant.name, folderCode) ?? number;

  await updateInvoice(id, {
    creditor: merchant.name,
    amount: row.amount,
    currency: row.accountCurrency,
    invoiceDate,
    accountCurrency: row.accountCurrency,
    folderCode,
    folderLabel,
    finalName,
    status: "renamed",
    excelRowMatched: row.rowNumber,
  });

  // 3. Drive + passage en `matched` (best effort : une facture sans Drive
  //    reste valable, elle est juste moins pratique à retrouver).
  let uploadedToDrive = false;
  let drivePath: string | null = null;
  let uploadReason: string | undefined;
  try {
    const up = await uploadMatchedInvoiceToDrive(id);
    uploadedToDrive = up.uploaded;
    drivePath = up.drivePath;
    uploadReason = up.reason;
  } catch (e) {
    uploadReason = (e as Error).message;
  }

  const final = await updateInvoice(id, {
    status: "matched",
    excelRowMatched: row.rowNumber,
  });

  return {
    id,
    number,
    creditor: merchant.name,
    folderCode,
    folderLabel,
    finalName,
    uploadedToDrive,
    drivePath: drivePath ?? final?.drivePath ?? null,
    uploadReason,
  };
}

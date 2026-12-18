/**
 * Cœur de « Facture (renommée) », partagé par le dépôt, le « classer quand
 * même » et le contrôle après coup.
 */
import { findInvoicesMatchingRow, getAllMappings, getExcelSheet, updateInvoice } from "@/lib/db";
import { classifyAgainstMappings, FALLBACK_MAPPING_ID } from "@/lib/auto-classify";
import { uploadMatchedInvoiceToDrive } from "@/lib/auto-process";
import { buildFinalName, dateInStatementMonth } from "@/lib/format";
import { rowAmount, rowDescription, sheetColumns, shortDescription } from "@/lib/excel-row-display";
import type { BankRowForCheck } from "@/lib/invoice-row-check";
import type { AccountCurrency } from "@/lib/types";

export const MONTHS_FR = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

export function monthLabel(month: string): string {
  return `${MONTHS_FR[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
}

// « PAYPAL *CONTABO » → « CONTABO », « LINK.COM* OPENROUTER, » → « OPENROUTER » :
// l'intermédiaire de paiement n'est pas le fournisseur.
const INTERMEDIARIES = /^(paypal|paddle\.net|link\.com|sq|sp|fs|2co\.com|stripe)\s*\*\s*/i;
function vendorName(s: string): string {
  const v = s.replace(INTERMEDIARIES, "").replace(/[,;\s]+$/, "").trim();
  return v || s.trim();
}

export type RowTarget = {
  month: string;
  currency: string;
  row: number;
  creditor: string;
  /** Montant de la ligne, signé comme dans le relevé. */
  amount: number | null;
  /** Vraie date du paiement (pour le nom du fichier). */
  bankDate: string;
  /** Date ramenée dans le mois du relevé (pour le rapprochement). */
  invoiceDate: string;
  folderCode: string | null;
  folderLabel: string | null;
  finalName: string | null;
  /** Ce que le double contrôle compare à la facture. */
  forCheck: BankRowForCheck;
};

/** Lit la ligne visée et prépare tout ce qu'il faut pour classer la facture. */
export async function loadRowTarget(
  month: string,
  currency: string,
  row: number,
  fileName: string,
): Promise<{ ok: true; target: RowTarget } | { ok: false; status: number; message: string }> {
  const sheet = await getExcelSheet(month, currency);
  if (!sheet) {
    return { ok: false, status: 404, message: `Pas de relevé ${currency} pour ${monthLabel(month)}.` };
  }
  const cols = sheetColumns({ headers: sheet.headers, rows: sheet.rows });
  const idx = row - 2;
  const bankRow = sheet.rows[idx];
  if (!bankRow || idx < cols.dataStartRow) {
    return {
      ok: false,
      status: 404,
      message: `La ligne ${row} n'existe pas dans le relevé ${currency} de ${monthLabel(month)}.`,
    };
  }

  const description = rowDescription(bankRow, cols);
  const creditor = vendorName(shortDescription(description)) || fileName;
  const amount = rowAmount(bankRow, cols);
  // Les sous-lignes d'un ordre groupé n'ont pas de date : on prend celle
  // de la ligne au-dessus qui en a une.
  let bankDate: string | null = null;
  for (let i = idx; i >= cols.dataStartRow && !bankDate; i--) {
    const v = cols.idxDate >= 0 ? sheet.rows[i]?.[cols.idxDate] : null;
    const m = v != null ? String(v).match(/^(\d{4}-\d{2}-\d{2})/) : null;
    if (m) bankDate = m[1];
  }
  bankDate ??= `${month}-01`;
  // La facture compte dans le mois du relevé (sinon elle tomberait sur la
  // même ligne d'un autre mois) ; le nom garde la vraie date du paiement.
  const invoiceDate = dateInStatementMonth(bankDate, month);

  const mappings = await getAllMappings();
  const verdict = await classifyAgainstMappings({ mappings, creditor, subject: fileName, fromEmail: "" });
  const mapping = verdict.mapping ?? mappings.find((m) => m.id === FALLBACK_MAPPING_ID) ?? null;
  const folderCode = mapping?.folderCode ?? null;

  // Texte brut de la ligne (Description1/2/3) : les montants d'origine
  // (« Montant de la transaction carte: -103.02 USD ») y sont.
  const rawText = [10, 11, 12]
    .map((i) => bankRow[i])
    .filter((v) => v != null && String(v).trim())
    .map(String)
    .join(" | ");
  const rowCurrency = bankRow[4] != null ? String(bankRow[4]) : null;

  return {
    ok: true,
    target: {
      month,
      currency,
      row,
      creditor,
      amount,
      bankDate,
      invoiceDate,
      folderCode,
      folderLabel: mapping?.folderLabel ?? null,
      finalName: buildFinalName(bankDate, creditor, folderCode),
      forCheck: {
        date: bankDate,
        accountCurrency: currency,
        amount: amount != null ? Math.abs(amount) : null,
        rowCurrency,
        description: rawText || description,
      },
    },
  };
}

/** Une autre facture occupe-t-elle déjà cette ligne ? Renvoie son nom. */
export async function rowOccupiedBy(t: { month: string; currency: string; row: number }, excludeId = "") {
  const occupiers = await findInvoicesMatchingRow({
    excludeId,
    accountCurrency: t.currency as AccountCurrency,
    rowIndex: t.row,
    invoiceMonth: t.month,
  });
  return occupiers.length > 0 ? (occupiers[0].finalName ?? occupiers[0].id) : null;
}

/** Données de la ligne, sans rapprochement (facture bloquée). */
export async function saveTargetWithoutMatch(id: string, t: RowTarget) {
  await updateInvoice(id, {
    creditor: t.creditor,
    invoiceDate: t.invoiceDate,
    amount: t.amount != null ? Math.abs(t.amount) : null,
    currency: t.currency,
    folderCode: t.folderCode,
    folderLabel: t.folderLabel,
    finalName: t.finalName,
    accountCurrency: t.currency as AccountCurrency,
    excelRowMatched: null,
    status: "blocked",
  });
}

/** Rapproche la facture de la ligne et l'envoie sur Drive. */
export async function matchAndUpload(id: string, t: RowTarget) {
  await updateInvoice(id, {
    creditor: t.creditor,
    invoiceDate: t.invoiceDate,
    amount: t.amount != null ? Math.abs(t.amount) : null,
    currency: t.currency,
    folderCode: t.folderCode,
    folderLabel: t.folderLabel,
    finalName: t.finalName,
    accountCurrency: t.currency as AccountCurrency,
    excelRowMatched: t.row,
    status: "matched",
  });
  try {
    return await uploadMatchedInvoiceToDrive(id);
  } catch (e) {
    return { uploaded: false, reason: (e as Error).message } as {
      uploaded: boolean;
      drivePath?: string | null;
      reason?: string;
    };
  }
}

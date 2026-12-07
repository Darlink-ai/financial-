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
 *
 * Puis `editSelfInvoice` : une fois la facture créée, on peut corriger le
 * logo, la description et le montant. Le logo et la description peuvent
 * être mémorisés par débiteur (`merchant_defaults`) pour être repris
 * automatiquement sur les lignes suivantes du même marchand. Le montant,
 * lui, reste propre à chaque facture.
 */

import { classifyAgainstMappings } from "./auto-classify";
import { effectiveAmount } from "./amounts";
import { uploadMatchedInvoiceToDrive } from "./auto-process";
import { familyKey, merchantKey } from "./creditor-key";
import {
  deleteInvoice,
  getDebtorInvoiceDefaults,
  getAllMappings,
  getExcelSheet,
  getRowSelfOverride,
  listAllRowAssignments,
  setRowSelfOverride,
  getInvoiceWithAttachment,
  getMerchantDefault,
  getSelfInvoiceMeta,
  insertIncomingInvoice,
  listSelfInvoices,
  replaceInvoiceAttachment,
  setSelfInvoiceMeta,
  updateInvoice,
  upsertMerchantDefault,
} from "./db";
import { parseDate } from "./excel-match";
import {
  rowAmount,
  rowDescription,
  sheetColumns,
  shortDescription,
} from "./excel-row-display";
import { buildFinalName, dateInStatementMonth } from "./format";
import { resolveMerchant, type Merchant } from "./merchants";
import {
  buildSelfInvoicePdf,
  fetchMerchantLogo,
  inferLegacyTemplate,
  isTemplate,
  pickTemplate,
  type InvoiceTemplate,
  type LogoImage,
} from "./self-invoice";
import type { AccountCurrency } from "./types";
import type { RowSelfOverride } from "./db";
import { deleteInvoiceFromDrive, replaceInvoiceOnDrive } from "./upload-to-drive";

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

/** Tournures génériques : on ne veut pas la même ligne partout. */
const USAGE_PHRASES = [
  "Monthly subscription",
  "Platform usage",
  "Service subscription",
  "Account usage",
  "Software subscription",
  "Monthly service fee",
  "Usage fees",
  "Recurring service",
  "Platform subscription",
  "Monthly plan",
  "Service usage",
  "Account subscription",
];

function seedHash(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return h;
}

/** Position générique : la tournure tourne d'une facture à l'autre. */
function lineDescription(row: ToCreateRow): string {
  if (/credit|refund|remboursement|avoir/i.test(row.description)) return "Credit";
  const seed = `${row.month}|${row.accountCurrency}|${row.rowNumber}`;
  const phrase = USAGE_PHRASES[seedHash(seed) % USAGE_PHRASES.length];
  return `${phrase} — ${monthLabel(row.dateIso)}`;
}

function defaultDescriptionFor(invoiceDate: string | null): string {
  if (!invoiceDate) return "Usage";
  return `Usage — ${monthLabel(invoiceDate)}`;
}

/**
 * Un modèle de débiteur ne doit pas figer le mois : « Usage — August 2026 »
 * devient « Usage — {month} » et sera recalculé pour chaque nouvelle ligne.
 * Toute autre description (« Credit », « Platform fees »…) est gardée telle
 * quelle.
 */
const MONTH_TOKEN = "{month}";

function toDefaultTemplate(description: string | null, invoiceDate: string | null): string | null {
  const d = (description ?? "").trim();
  if (!d) return null;
  if (!invoiceDate) return d;
  // Toute description terminée par « — <Mois Année> » du mois de la facture
  // devient relative, pour que les mois suivants restent justes.
  const m = /^(.*?)\s*—\s*(.+)$/.exec(d);
  if (m && m[2].trim() === monthLabel(invoiceDate)) {
    return `${m[1].trim()} — ${MONTH_TOKEN}`;
  }
  return d;
}

function fromDefaultTemplate(template: string, dateIso: string): string {
  return template.split(MONTH_TOKEN).join(monthLabel(dateIso));
}

export function selfInvoiceNumber(row: ToCreateRow): string {
  return `INV-${row.month.replace("-", "")}-${String(row.rowNumber).padStart(3, "0")}`;
}

export function selfInvoiceId(row: ToCreateRow): string {
  return `inv-self-${row.month}-${row.accountCurrency}-${row.rowNumber}`;
}

function decodeLogo(b64: string | null, mime: string | null): LogoImage | null {
  if (!b64) return null;
  try {
    const data = new Uint8Array(Buffer.from(b64, "base64"));
    if (data.length < 64) return null;
    return { data, kind: (mime ?? "").includes("png") ? "png" : "jpg" };
  } catch {
    return null;
  }
}

/**
 * Logo effectif d'une facture : surcharge propre → modèle du débiteur →
 * recherche sur le domaine. `disabled` court-circuite tout.
 */
async function resolveLogo(opts: {
  ownB64: string | null;
  ownMime: string | null;
  ownDisabled: boolean;
  fallback: { logoB64: string | null; logoMime: string | null; logoDisabled: boolean } | null;
  /** Deuxième repli (dernière facture du débiteur). */
  second?: { logoB64: string | null; logoMime: string | null; logoDisabled: boolean } | null;
  domain: string | null;
}): Promise<LogoImage | null> {
  if (opts.ownDisabled) return null;
  const own = decodeLogo(opts.ownB64, opts.ownMime);
  if (own) return own;

  if (opts.fallback) {
    if (opts.fallback.logoDisabled) return null;
    const dflt = decodeLogo(opts.fallback.logoB64, opts.fallback.logoMime);
    if (dflt) return dflt;
  }
  if (opts.second) {
    if (opts.second.logoDisabled) return null;
    const prev = decodeLogo(opts.second.logoB64, opts.second.logoMime);
    if (prev) return prev;
  }
  if (opts.domain) return await fetchMerchantLogo(opts.domain);
  return null;
}

export type ResolvedRowInvoice = {
  row: ToCreateRow;
  merchant: Merchant;
  logo: LogoImage | null;
  /** Clé de regroupement du débiteur (libellé du relevé normalisé). */
  creditorKey: string;
  number: string;
  description: string;
  /** Montant effectif (surcharge de la ligne, sinon montant du relevé). */
  amount: number;
  template: InvoiceTemplate;
};

export type BuiltSelfInvoice = ResolvedRowInvoice & { pdf: Uint8Array };

/**
 * Résout tout ce qui compose la facture d'une ligne (surcharges, modèle du
 * débiteur, logo) — sans générer le PDF. Sert à pré-remplir le formulaire
 * d'édition avant validation.
 */
export async function resolveRowInvoice(
  month: string,
  accountCurrency: AccountCurrency,
  rowNumber: number,
): Promise<ResolvedRowInvoice | null> {
  const row = await loadToCreateRow(month, accountCurrency, rowNumber);
  if (!row) return null;

  const creditorKey = merchantKey(row.label || row.description);
  // PayPal & co : chaque partenaire a son propre libellé, mais le modèle est
  // commun à la famille (« paypal »). On essaie le libellé exact, puis la famille.
  const famKey = familyKey(row.label || row.description);
  const defaults =
    (await getMerchantDefault(creditorKey)) ?? (await getMerchantDefault(famKey));
  // Saisies faites avant la création de la facture : elles gagnent sur le
  // modèle du débiteur, qui gagne sur les valeurs par défaut.
  const override = await getRowSelfOverride(month, accountCurrency, rowNumber);
  // Si le débiteur n'a pas de modèle enregistré, on reprend la dernière
  // facture qu'on lui a déjà faite : mêmes positions, même logo, même design.
  const previous = await getDebtorInvoiceDefaults(creditorKey);

  // Nom sur la facture : si l'utilisateur en impose un (« Commento » payé
  // sous le libellé « PIXEL LEAD »), c'est lui qui fait foi, et on cherche
  // le logo sur CE nom, pas sur le libellé bancaire.
  const issuerName =
    override.issuerName?.trim() || defaults?.issuerName?.trim() || null;
  const baseMerchant = await resolveMerchant(row.label || row.description);
  const merchant: Merchant = issuerName
    ? { name: issuerName, domain: (await resolveMerchant(issuerName)).domain }
    : baseMerchant;

  const logo = await resolveLogo({
    ownB64: override.logoB64,
    ownMime: override.logoMime,
    ownDisabled: override.logoDisabled,
    fallback: defaults,
    second: previous,
    domain: merchant.domain ?? previous?.domain ?? null,
  });

  const number = selfInvoiceNumber(row);
  // La mise en page appartient au débiteur : toutes ses factures doivent se
  // ressembler. Priorité : choix de la ligne → modèle du débiteur → choix
  // stable dérivé de la clé du débiteur (jamais du numéro de facture).
  const template: InvoiceTemplate = isTemplate(defaults?.template)
    ? defaults.template
    : isTemplate(override.template)
      ? override.template
      : isTemplate(previous?.template)
        ? previous.template
        : inferLegacyTemplate(previous?.number) ??
          pickTemplate(creditorKey || row.label || number);
  // Le montant imprimé : la saisie fait foi, sinon on arrondit au-dessus
  // (jamais moins que le débit, jamais un montant « sale »).
  const amount = effectiveAmount(row.amount, override.amount) ?? row.amount;
  const inherited = previous
    ? toDefaultTemplate(previous.description, previous.invoiceDate)
    : null;
  const description = override.description?.trim()
    ? override.description
    : defaults?.description?.trim()
      ? fromDefaultTemplate(defaults.description, row.dateIso)
      : inherited
        ? fromDefaultTemplate(inherited, row.dateIso)
        : lineDescription(row);

  return { row, merchant, logo, creditorKey, number, description, amount, template };
}

/** Génère le PDF sans rien persister. */
export async function buildSelfInvoice(
  month: string,
  accountCurrency: AccountCurrency,
  rowNumber: number,
): Promise<BuiltSelfInvoice | null> {
  const resolved = await resolveRowInvoice(month, accountCurrency, rowNumber);
  if (!resolved) return null;

  const pdf = await buildSelfInvoicePdf({
    merchant: resolved.merchant,
    logo: resolved.logo,
    number: resolved.number,
    dateIso: resolved.row.dateIso,
    amount: resolved.amount,
    currency: resolved.row.accountCurrency,
    description: resolved.description,
    template: resolved.template,
  });

  return { ...resolved, pdf };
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
  opts?: { draft?: boolean },
): Promise<CreatedSelfInvoice | null> {
  const built = await buildSelfInvoice(month, accountCurrency, rowNumber);
  if (!built) return null;

  const { row, merchant, number, pdf, creditorKey, description, amount } = built;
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
    amount,
    currency: row.accountCurrency,
    invoiceDate,
    accountCurrency: row.accountCurrency,
    folderCode,
    folderLabel,
    finalName,
    status: "renamed",
    excelRowMatched: row.rowNumber,
  });

  // 3. Mémorise le contexte (débiteur, domaine) pour pouvoir régénérer plus tard.
  await setSelfInvoiceMeta(id, {
    creditorKey,
    label: row.label,
    domain: merchant.domain,
    description,
    logoB64: null,
    logoMime: null,
    logoDisabled: false,
    logoPresent: built.logo != null,
    template: built.template,
  });

  // La mise en page choisie devient celle du débiteur, pour les suivantes.
  await upsertMerchantDefault({
    creditorKey: familyKey(row.label || row.description) || creditorKey,
    template: built.template,
  });

  // 4. Brouillon : on s'arrête là. La facture est ouvrable et modifiable,
  //    rien ne part sur Drive tant que l'utilisateur n'a pas validé.
  if (opts?.draft) {
    await updateInvoice(id, { status: "draft", excelRowMatched: row.rowNumber });
    return {
      id,
      number,
      creditor: merchant.name,
      folderCode,
      folderLabel,
      finalName,
      uploadedToDrive: false,
      drivePath: null,
      uploadReason: "draft",
    };
  }

  // 5. Drive + passage en `matched` (best effort : une facture sans Drive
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

export type EditPendingRowInput = {
  amount?: number | null;
  description?: string | null;
  /** undefined = inchangé, null = retirer le logo. */
  logo?: { b64: string; mime: string } | null;
  /** Mémorise logo + description comme modèle du débiteur. */
  applyToDebtor?: boolean;
  /** Propage aussi le montant aux autres lignes du débiteur (défaut : oui). */
  applyAmount?: boolean;
  /** Nom imposé sur la facture (remplace le libellé bancaire). */
  issuerName?: string | null;
  /** Mise en page (null = automatique). */
  template?: InvoiceTemplate | null;
};

export type EditedPendingRow = {
  month: string;
  accountCurrency: AccountCurrency;
  rowNumber: number;
  override: RowSelfOverride;
  creditorKey: string | null;
  /** Nombre d'autres lignes en attente pour ce débiteur. */
  appliedTo: number;
  /** Nombre de brouillons de la famille alignés sur celui-ci. */
  aligned: number;
};

/**
 * Corrige une ligne **avant** validation : montant, description, logo.
 * Rien n'est créé, rien n'est classé, rien ne part sur Drive — ces valeurs
 * sont simplement utilisées quand l'utilisateur cliquera « Valider ».
 */
export async function editPendingRow(
  month: string,
  accountCurrency: AccountCurrency,
  rowNumber: number,
  input: EditPendingRowInput,
): Promise<EditedPendingRow | null> {
  const row = await loadToCreateRow(month, accountCurrency, rowNumber);
  if (!row) return null;
  const creditorKey = merchantKey(row.label || row.description);

  const patch: Partial<RowSelfOverride> = {};
  if (input.amount !== undefined) patch.amount = input.amount ?? null;
  if (input.description !== undefined) {
    patch.description = (input.description ?? "").trim() || null;
  }
  if (input.logo !== undefined) {
    patch.logoB64 = input.logo?.b64 ?? null;
    patch.logoMime = input.logo?.mime ?? null;
    patch.logoDisabled = input.logo == null;
  }
  if (input.issuerName !== undefined) {
    patch.issuerName = (input.issuerName ?? "").trim() || null;
    // Le nom fait partie de l'identité du débiteur : on le mémorise pour
    // ses prochaines lignes (ex. « DREAM STUDIO LLC » → « OurDream AI »).
    await upsertMerchantDefault({
      creditorKey: familyKey(row.label || row.description) || creditorKey,
      issuerName: patch.issuerName,
    });
  }
  const defaultKey = familyKey(row.label || row.description) || creditorKey;
  if (input.template !== undefined) {
    patch.template = isTemplate(input.template) ? input.template : null;
    // Le design est une propriété du débiteur, pas de la ligne.
    await upsertMerchantDefault({
      creditorKey: defaultKey,
      template: patch.template,
    });
  }
  const override = await setRowSelfOverride(month, accountCurrency, rowNumber, patch);

  let appliedTo = 0;
  if (input.applyToDebtor) {
    const template =
      input.description !== undefined
        ? toDefaultTemplate(override.description, row.dateIso)
        : null;

    // Modèle du débiteur : repris par les lignes qui n'ont pas de surcharge.
    await upsertMerchantDefault({
      creditorKey: familyKey(row.label || row.description) || creditorKey,
      description: template,
      logoB64: input.logo !== undefined ? override.logoB64 : undefined,
      logoMime: input.logo !== undefined ? override.logoMime : undefined,
      logoDisabled: input.logo !== undefined ? override.logoDisabled : undefined,
    });

    const includeAmount = input.applyAmount !== false && override.amount != null;
    const siblings = (await listAllRowAssignments({ assignee: "a_creer" })).filter(
      (a) =>
        a.creditorKey === creditorKey &&
        !(
          a.month === month &&
          a.accountCurrency === accountCurrency &&
          a.rowNumber === rowNumber
        ),
    );

    // Chaque ligne reçoit sa surcharge propre : la description est
    // recalculée avec SON mois, le montant est repris tel quel.
    for (const sib of siblings) {
      const patch: Partial<RowSelfOverride> = {
        description: template
          ? fromDefaultTemplate(template, `${sib.month}-01`)
          : null,
      };
      if (input.logo !== undefined) {
        patch.logoB64 = override.logoB64;
        patch.logoMime = override.logoMime;
        patch.logoDisabled = override.logoDisabled;
      }
      if (includeAmount) patch.amount = override.amount;
      await setRowSelfOverride(sib.month, sib.accountCurrency, sib.rowNumber, patch);
    }
    appliedTo = siblings.length;
  }

  // Si un brouillon existe déjà pour cette ligne, il doit refléter la
  // correction — sans partir sur Drive (il reste brouillon).
  const draftId = selfInvoiceId(row);
  const draft = await getInvoiceWithAttachment(draftId).catch(() => null);
  if (draft && draft.invoice.status === "draft") {
    const meta = await getSelfInvoiceMeta(draftId);
    const nextDescription =
      input.description !== undefined ? override.description : meta.description;
    const nextIssuer =
      input.issuerName !== undefined ? override.issuerName : draft.invoice.creditor;
    const nextLogoDisabled =
      input.logo !== undefined ? override.logoDisabled : meta.logoDisabled;

    await updateInvoice(draftId, {
      ...(nextIssuer ? { creditor: nextIssuer } : {}),
    });
    await setSelfInvoiceMeta(draftId, {
      ...meta,
      creditorKey,
      description: nextDescription,
      logoB64: input.logo !== undefined ? override.logoB64 : meta.logoB64,
      logoMime: input.logo !== undefined ? override.logoMime : meta.logoMime,
      logoDisabled: nextLogoDisabled,
      template: isTemplate(input.template ?? undefined) ? input.template! : meta.template,
    });
    await regenerateSelfInvoice(draftId, meta.domain, null, { skipDrive: true });
  }

  // Brouillons déjà générés pour cette famille : ils reprennent les mêmes
  // réglages (nom, logo, design, description au bon mois).
  let aligned = 0;
  if (input.applyToDebtor) {
    aligned = await alignFamilyDrafts(selfInvoiceId(row));
  }

  return {
    month,
    accountCurrency,
    rowNumber,
    override,
    creditorKey,
    appliedTo,
    aligned,
  };
}

/**
 * Aligne tous les brouillons d'une même famille (PayPal…) sur les réglages
 * d'un brouillon de référence : nom, logo, design, et description — cette
 * dernière est recalculée avec le mois de chaque facture.
 */
async function alignFamilyDrafts(sourceId: string): Promise<number> {
  const src = await getInvoiceWithAttachment(sourceId).catch(() => null);
  if (!src || src.invoice.status !== "draft") return 0;
  const srcMeta = await getSelfInvoiceMeta(sourceId);
  const fam = familyKey(srcMeta.label ?? "");
  if (!fam) return 0;

  const sourceTemplate = toDefaultTemplate(srcMeta.description, src.invoice.invoiceDate);
  const all = await listSelfInvoices(500);
  const targets = all.filter(
    (r) => r.id !== sourceId && r.status === "draft" && familyKey(r.label ?? "") === fam,
  );

  let aligned = 0;
  for (const t of targets) {
    try {
      const meta = await getSelfInvoiceMeta(t.id);
      const description =
        sourceTemplate && t.invoiceDate
          ? fromDefaultTemplate(sourceTemplate, t.invoiceDate)
          : meta.description;
      const finalName =
        buildFinalName(t.invoiceDate, src.invoice.creditor, t.folderCode) ?? t.finalName;
      await updateInvoice(t.id, { creditor: src.invoice.creditor, finalName });
      await setSelfInvoiceMeta(t.id, {
        ...meta,
        description,
        logoB64: srcMeta.logoB64,
        logoMime: srcMeta.logoMime,
        logoDisabled: srcMeta.logoDisabled,
        template: srcMeta.template,
      });
      await regenerateSelfInvoice(t.id, srcMeta.domain, null, { skipDrive: true });
      aligned++;
    } catch (e) {
      console.warn("[a-creer] align draft failed", t.id, (e as Error).message);
    }
  }
  return aligned;
}

export type EditSelfInvoiceInput = {
  /** undefined = inchangé. */
  amount?: number | null;
  description?: string | null;
  /** undefined = inchangé, null = retirer le logo. */
  logo?: { b64: string; mime: string } | null;
  /** Mémorise logo + description comme modèle du débiteur. */
  saveAsDefault?: boolean;
  /** Applique aussi le modèle à toutes les factures déjà créées du débiteur. */
  applyToExisting?: boolean;
  /** Propage aussi le montant aux autres factures (défaut : non). */
  applyAmount?: boolean;
  /** Change la mise en page (null = on garde). */
  template?: InvoiceTemplate | null;
  /** Nom imprimé sur la facture (null = revenir au nom actuel du débiteur). */
  issuerName?: string | null;
};

export type EditedSelfInvoice = {
  id: string;
  number: string;
  creditor: string | null;
  amount: number | null;
  description: string | null;
  hasLogo: boolean;
  creditorKey: string | null;
  uploadedToDrive: boolean;
  drivePath: string | null;
  uploadReason?: string;
  /** Nombre d'autres factures du même débiteur régénérées. */
  appliedToExisting: number;
  applyFailed: number;
  applyCapped: boolean;
};

/**
 * Corrige une facture déjà créée : montant, description, logo.
 * Régénère le PDF, remplace l'attachement et réécrit le fichier Drive.
 */
export async function editSelfInvoice(
  id: string,
  input: EditSelfInvoiceInput,
): Promise<EditedSelfInvoice | null> {
  const data = await getInvoiceWithAttachment(id).catch(() => null);
  if (!data) return null;
  const invoice = data.invoice;

  const meta = await getSelfInvoiceMeta(id);
  // Repli pour les factures créées avant l'ajout des métadonnées (pas de
  // `creditorKey`) et pour les cas où le créditeur est vide : l'édition doit
  // rester possible dans tous les cas.
  const creditorKey =
    meta.creditorKey ||
    merchantKey(meta.label ?? invoice.creditor ?? "") ||
    `invoice:${id}`;

  // Nom de l'émetteur : change le créditeur ET le nom du fichier Drive.
  let previousFinalName: string | null = null;
  if (input.issuerName !== undefined) {
    const newName = (input.issuerName ?? "").trim();
    if (newName && newName !== invoice.creditor) {
      const nextFinalName =
        buildFinalName(invoice.invoiceDate, newName, invoice.folderCode) ?? invoice.finalName;
      previousFinalName = invoice.finalName;
      await updateInvoice(id, { creditor: newName, finalName: nextFinalName });
      await upsertMerchantDefault({
        creditorKey: familyKey(meta.label ?? "") || creditorKey,
        issuerName: newName,
      });
    } else if (!newName) {
      await upsertMerchantDefault({ creditorKey, issuerName: null });
    }
  }

  // Montant : validé, et seulement s'il change vraiment.
  if (input.amount !== undefined && input.amount !== null) {
    if (!Number.isFinite(input.amount) || input.amount <= 0) {
      throw new Error("Montant invalide.");
    }
    await updateInvoice(id, { amount: Math.round(input.amount * 100) / 100 });
  }

  // Description.
  const description =
    input.description !== undefined
      ? (input.description ?? "").trim() || null
      : meta.description;

  // Logo : undefined = inchangé, null = retiré, objet = nouveau logo.
  let logoB64 = meta.logoB64;
  let logoMime = meta.logoMime;
  let logoDisabled = meta.logoDisabled;
  if (input.logo !== undefined) {
    logoB64 = input.logo?.b64 ?? null;
    logoMime = input.logo?.mime ?? null;
    logoDisabled = input.logo == null;
  }

  const template: InvoiceTemplate | null = isTemplate(input.template)
    ? input.template
    : isTemplate(meta.template)
      ? meta.template
      : null;
  await setSelfInvoiceMeta(id, {
    ...meta,
    creditorKey,
    description,
    logoB64,
    logoMime,
    logoDisabled,
    template,
  });

  // Le modèle vaut pour toute la famille (PayPal, etc.), même sans
  // « appliquer aux autres ».
  const defaultKey = familyKey(meta.label ?? "") || creditorKey;
  if (input.template !== undefined) {
    await upsertMerchantDefault({ creditorKey: defaultKey, template });
  }

  if (input.saveAsDefault) {
    await upsertMerchantDefault({
      creditorKey,
      creditorName: invoice.creditor,
      // `undefined` = on garde la valeur existante du modèle.
      description:
        input.description !== undefined
          ? toDefaultTemplate(description, invoice.invoiceDate)
          : undefined,
      logoB64: input.logo !== undefined ? logoB64 : undefined,
      logoMime: input.logo !== undefined ? logoMime : undefined,
      logoDisabled: input.logo !== undefined ? logoDisabled : undefined,
    });
  }

  const regenerated = await regenerateSelfInvoice(id, meta.domain, previousFinalName);
  if (!regenerated) return null;

  // Application en masse aux autres factures déjà créées de ce débiteur.
  const applied = input.applyToExisting
    ? await applyMerchantDefaultsToInvoices({
        creditorKey,
        exceptId: id,
        description,
        invoiceDate: invoice.invoiceDate,
        logoB64,
        logoMime,
        logoDisabled,
        amount: input.applyAmount === true ? invoice.amount : null,
        template,
        issuerName: input.issuerName !== undefined ? (input.issuerName ?? "").trim() || null : undefined,
      })
    : { updated: 0, failed: 0, capped: false };

  return {
    id,
    number: regenerated.number,
    creditor: invoice.creditor,
    amount: regenerated.amount,
    description,
    hasLogo: regenerated.logoPresent,
    creditorKey,
    uploadedToDrive: regenerated.uploadedToDrive,
    drivePath: regenerated.drivePath,
    uploadReason: regenerated.uploadReason,
    appliedToExisting: applied.updated,
    applyFailed: applied.failed,
    applyCapped: applied.capped,
  };
}

/** Au-delà, on renvoie `capped` et l'utilisateur relance (limite Vercel). */
const APPLY_BATCH_LIMIT = 40;

/**
 * Applique une description + un logo à toutes les factures reconstituées
 * d'un même débiteur, en régénérant chaque PDF et son fichier Drive.
 * Le montant n'est jamais touché.
 */
export async function applyMerchantDefaultsToInvoices(opts: {
  creditorKey: string;
  exceptId: string;
  /** Description effective de la facture éditée (sera templatisée). */
  description: string | null;
  /** Date de la facture éditée, pour la templatisation du mois. */
  invoiceDate: string | null;
  logoB64: string | null;
  logoMime: string | null;
  logoDisabled: boolean;
  /** Montant à réécrire partout (null = on garde celui de chaque facture). */
  amount?: number | null;
  /** Mise en page à réappliquer (null = on garde). */
  template?: InvoiceTemplate | null;
  /** Nom à réappliquer (null = on garde). */
  issuerName?: string | null;
  limit?: number;
}): Promise<{ updated: number; failed: number; capped: boolean }> {
  const limit = opts.limit ?? APPLY_BATCH_LIMIT;
  const all = await listSelfInvoices(500);
  const targets = all.filter(
    (r) => r.creditorKey === opts.creditorKey && r.id !== opts.exceptId,
  );
  const capped = targets.length > limit;
  const template = toDefaultTemplate(opts.description, opts.invoiceDate);

  let updated = 0;
  let failed = 0;
  for (const t of targets.slice(0, limit)) {
    try {
      const meta = await getSelfInvoiceMeta(t.id);
      let oldFinalName: string | null = null;
      if (opts.issuerName && opts.issuerName !== t.creditor) {
        const nextFinalName =
          buildFinalName(t.invoiceDate, opts.issuerName, t.folderCode) ?? t.finalName;
        oldFinalName = t.finalName;
        await updateInvoice(t.id, { creditor: opts.issuerName, finalName: nextFinalName });
      }
      if (opts.amount != null && opts.amount > 0) {
        await updateInvoice(t.id, { amount: opts.amount });
      }
      const description =
        template && t.invoiceDate
          ? fromDefaultTemplate(template, t.invoiceDate)
          : meta.description;
      await setSelfInvoiceMeta(t.id, {
        ...meta,
        creditorKey: opts.creditorKey,
        description,
        logoB64: opts.logoB64,
        logoMime: opts.logoMime,
        logoDisabled: opts.logoDisabled,
        template: isTemplate(opts.template) ? opts.template : meta.template,
      });
      const ok = await regenerateSelfInvoice(t.id, meta.domain, oldFinalName);
      if (ok) updated++;
      else failed++;
    } catch (e) {
      console.warn("[a-creer] apply to existing failed", t.id, (e as Error).message);
      failed++;
    }
  }
  return { updated, failed, capped };
}

/**
 * Régénère le PDF d'une facture reconstituée depuis son état en base
 * (montant, description, logo effectifs), puis réécrit Drive.
 */
export async function regenerateSelfInvoice(
  id: string,
  knownDomain?: string | null,
  previousFinalName?: string | null,
  opts?: { skipDrive?: boolean },
): Promise<{
  pdf: Uint8Array;
  number: string;
  amount: number | null;
  logoPresent: boolean;
  uploadedToDrive: boolean;
  drivePath: string | null;
  uploadReason?: string;
} | null> {
  const data = await getInvoiceWithAttachment(id).catch(() => null);
  if (!data) return null;
  const invoice = data.invoice;

  const meta = await getSelfInvoiceMeta(id);
  const creditorKey =
    meta.creditorKey ?? merchantKey(meta.label ?? invoice.creditor ?? "");
  const defaults = creditorKey ? await getMerchantDefault(creditorKey) : null;
  const domain = knownDomain ?? meta.domain ?? null;

  const number =
    invoice.attachment?.name?.replace(/\.pdf$/i, "") ??
    `INV-${(invoice.invoiceDate ?? "").replace(/-/g, "")}`;
  const description = meta.description?.trim() || defaultDescriptionFor(invoice.invoiceDate);

  const logo = await resolveLogo({
    ownB64: meta.logoB64,
    ownMime: meta.logoMime,
    ownDisabled: meta.logoDisabled,
    fallback: defaults,
    domain,
  });

  // Le design du débiteur prime : toutes ses factures se ressemblent.
  const template: InvoiceTemplate = isTemplate(defaults?.template)
    ? defaults.template
    : isTemplate(meta.template)
      ? meta.template
      : pickTemplate(creditorKey || number);

  const pdf = await buildSelfInvoicePdf({
    merchant: { name: invoice.creditor ?? meta.label ?? "Supplier", domain },
    logo,
    number,
    dateIso: invoice.invoiceDate ?? `${(invoice.receivedAt ?? "").slice(0, 10)}`,
    amount: invoice.amount ?? 0,
    currency: invoice.currency ?? invoice.accountCurrency,
    description,
    template,
  });

  await setSelfInvoiceMeta(id, { ...meta, creditorKey, logoPresent: logo != null });

  const b64 = Buffer.from(pdf).toString("base64");
  await replaceInvoiceAttachment(id, {
    b64,
    sizeBytes: pdf.length,
    name: `${number}.pdf`,
    pages: 1,
  });

  let uploadedToDrive = false;
  let drivePath = invoice.drivePath;
  let uploadReason: string | undefined;
  if (!opts?.skipDrive && invoice.finalName && invoice.folderCode && invoice.folderLabel && invoice.invoiceDate) {
    try {
      const up = await replaceInvoiceOnDrive({
        pdfBuffer: Buffer.from(pdf),
        finalName: invoice.finalName,
        invoiceDateIso: invoice.invoiceDate,
        folderCode: invoice.folderCode,
        folderLabel: invoice.folderLabel,
      });
      if (up) {
        uploadedToDrive = true;
        drivePath = up.drivePath;
        await updateInvoice(id, { drivePath: up.drivePath, status: "matched" });
        // Le nom a changé : l'ancien fichier ne doit pas rester en double.
        if (previousFinalName && previousFinalName !== invoice.finalName) {
          try {
            await deleteInvoiceFromDrive({
              finalName: previousFinalName,
              invoiceDateIso: invoice.invoiceDate,
            });
          } catch (e) {
            console.warn("[a-creer] ancien fichier Drive non supprimé", (e as Error).message);
          }
        }
      } else {
        uploadReason = "drive_not_configured";
      }
    } catch (e) {
      uploadReason = (e as Error).message;
    }
  } else {
    uploadReason = "incomplete_classification";
  }

  return {
    pdf,
    number,
    amount: invoice.amount,
    logoPresent: logo != null,
    uploadedToDrive,
    drivePath,
    uploadReason,
  };
}

export type BulkRowEditPatch = {
  issuerName?: string | null;
  description?: string | null;
  /** undefined = inchangé, null = retirer le logo. */
  logo?: { b64: string; mime: string } | null;
  template?: string | null;
};

/**
 * Applique les mêmes valeurs à plusieurs lignes sélectionnées.
 *
 * Utile quand des débits distincts doivent produire la même facture type :
 * les « PAYPAL *xxx » d'un même intermédiaire, par exemple. Chaque ligne
 * garde son propre montant ; seuls le nom, la description, le logo et le
 * design sont imposés.
 */
export async function bulkEditRows(
  items: Array<{ month: string; currency: AccountCurrency; row: number }>,
  patch: BulkRowEditPatch,
): Promise<{ updated: number; failed: number }> {
  const override: Partial<RowSelfOverride> = {};
  if (patch.issuerName !== undefined) {
    override.issuerName = (patch.issuerName ?? "").trim() || null;
  }
  if (patch.description !== undefined) {
    override.description = (patch.description ?? "").trim() || null;
  }
  if (patch.logo !== undefined) {
    override.logoB64 = patch.logo?.b64 ?? null;
    override.logoMime = patch.logo?.mime ?? null;
    override.logoDisabled = patch.logo == null;
  }
  if (patch.template !== undefined) {
    override.template = isTemplate(patch.template) ? patch.template : null;
  }
  if (Object.keys(override).length === 0) return { updated: 0, failed: 0 };

  let updated = 0;
  let failed = 0;
  for (const it of items.slice(0, 100)) {
    try {
      await setRowSelfOverride(it.month, it.currency, it.row, override);
      updated++;
    } catch (e) {
      console.warn("[a-creer] bulk edit failed", it, (e as Error).message);
      failed++;
    }
  }
  return { updated, failed };
}

/**
 * Annule des factures reconstituées : supprime le PDF sur Drive puis la
 * facture. La ligne du relevé réapparaît dans « À créer » (son attribution
 * n'a jamais été retirée), donc rien n'est perdu.
 */
export async function deleteSelfInvoices(
  ids: string[],
): Promise<{ deleted: number; driveDeleted: number; failed: number }> {
  let deleted = 0;
  let driveDeleted = 0;
  let failed = 0;

  for (const id of ids.slice(0, 40)) {
    if (!id.startsWith("inv-self-")) {
      failed++;
      continue;
    }
    try {
      const data = await getInvoiceWithAttachment(id).catch(() => null);
      if (!data) {
        failed++;
        continue;
      }
      const inv = data.invoice;
      if (inv.drivePath && inv.finalName && inv.invoiceDate) {
        try {
          const ok = await deleteInvoiceFromDrive({
            finalName: inv.finalName,
            invoiceDateIso: inv.invoiceDate,
          });
          if (ok) driveDeleted++;
        } catch (e) {
          console.warn("[a-creer] drive delete failed", id, (e as Error).message);
        }
      }
      await deleteInvoice(id);
      deleted++;
    } catch (e) {
      console.warn("[a-creer] delete failed", id, (e as Error).message);
      failed++;
    }
  }
  return { deleted, driveDeleted, failed };
}

/** Envoie un brouillon sur Drive et le passe en « rapproché ». */
export async function publishSelfInvoice(id: string): Promise<{
  uploadedToDrive: boolean;
  drivePath: string | null;
  reason?: string;
} | null> {
  const data = await getInvoiceWithAttachment(id).catch(() => null);
  if (!data) return null;

  let uploadedToDrive = false;
  let drivePath = data.invoice.drivePath;
  let reason: string | undefined;
  try {
    const up = await uploadMatchedInvoiceToDrive(id);
    uploadedToDrive = up.uploaded;
    drivePath = up.drivePath ?? drivePath;
    reason = up.reason;
  } catch (e) {
    reason = (e as Error).message;
  }
  const final = await updateInvoice(id, { status: "matched" });
  return {
    uploadedToDrive,
    drivePath: drivePath ?? final?.drivePath ?? null,
    reason,
  };
}

/**
 * Repasse des factures en brouillon : retire le PDF de Drive et remet le
 * statut `draft`. La facture et ses réglages restent intacts — on peut la
 * rouvrir, la corriger, puis la renvoyer.
 */
export async function unpublishSelfInvoices(
  ids: string[],
): Promise<{ reverted: number; driveDeleted: number; failed: number }> {
  let reverted = 0;
  let driveDeleted = 0;
  let failed = 0;

  for (const id of ids.slice(0, 20)) {
    if (!id.startsWith("inv-self-")) {
      failed++;
      continue;
    }
    try {
      const data = await getInvoiceWithAttachment(id).catch(() => null);
      if (!data) {
        failed++;
        continue;
      }
      const inv = data.invoice;
      if (inv.drivePath && inv.finalName && inv.invoiceDate) {
        try {
          const ok = await deleteInvoiceFromDrive({
            finalName: inv.finalName,
            invoiceDateIso: inv.invoiceDate,
          });
          if (ok) driveDeleted++;
        } catch (e) {
          console.warn("[a-creer] drive delete failed", id, (e as Error).message);
        }
      }
      await updateInvoice(id, { status: "draft", drivePath: null });
      reverted++;
    } catch (e) {
      console.warn("[a-creer] unpublish failed", id, (e as Error).message);
      failed++;
    }
  }
  return { reverted, driveDeleted, failed };
}

/**
 * Applique la même présentation à des factures déjà créées : nom, description,
 * logo (ou absence) et design. Chaque PDF est régénéré et son fichier Drive
 * remplacé — l'ancien est supprimé si le nom change.
 *
 * Les montants ne sont jamais touchés.
 */
export async function bulkEditCreatedInvoices(
  ids: string[],
  patch: {
    issuerName?: string | null;
    description?: string | null;
    logoDisabled?: boolean;
    template?: string | null;
  },
): Promise<{ updated: number; failed: number; driveUpdated: number; driveSkipped: number }> {
  let updated = 0;
  let failed = 0;
  let driveUpdated = 0;
  let driveSkipped = 0;

  for (const id of ids) {
    if (!id.startsWith("inv-self-")) {
      failed++;
      continue;
    }
    try {
      const data = await getInvoiceWithAttachment(id).catch(() => null);
      if (!data) {
        failed++;
        continue;
      }
      const invoice = data.invoice;
      const meta = await getSelfInvoiceMeta(id);
      const creditorKey =
        meta.creditorKey ||
        merchantKey(meta.label ?? invoice.creditor ?? "") ||
        `invoice:${id}`;

      let oldFinalName: string | null = null;
      if (patch.issuerName !== undefined) {
        const newName = (patch.issuerName ?? "").trim();
        if (newName && newName !== invoice.creditor) {
          const nextFinalName =
            buildFinalName(invoice.invoiceDate, newName, invoice.folderCode) ??
            invoice.finalName;
          oldFinalName = invoice.finalName;
          await updateInvoice(id, { creditor: newName, finalName: nextFinalName });
        }
      }

      const description =
        patch.description !== undefined
          ? (patch.description ?? "").trim() || null
          : meta.description;
      const logoDisabled =
        patch.logoDisabled !== undefined ? patch.logoDisabled : meta.logoDisabled;

      await setSelfInvoiceMeta(id, {
        ...meta,
        creditorKey,
        description,
        logoDisabled,
        logoB64: logoDisabled ? null : meta.logoB64,
        logoMime: logoDisabled ? null : meta.logoMime,
        template: isTemplate(patch.template) ? patch.template : meta.template,
      });

      const defaultKey = familyKey(meta.label ?? "") || creditorKey;
      if (patch.issuerName !== undefined || patch.description !== undefined || patch.logoDisabled) {
        await upsertMerchantDefault({
          creditorKey: defaultKey,
          issuerName:
            patch.issuerName !== undefined ? (patch.issuerName ?? "").trim() || null : undefined,
          description: patch.description !== undefined ? description : undefined,
          logoDisabled: patch.logoDisabled === true ? true : undefined,
        });
      }
      if (isTemplate(patch.template)) {
        await upsertMerchantDefault({ creditorKey: defaultKey, template: patch.template });
      }

      const isDraft = invoice.status === "draft";
      const ok = await regenerateSelfInvoice(id, meta.domain, isDraft ? null : oldFinalName, {
        skipDrive: isDraft,
      });
      if (ok) {
        updated++;
        if (ok.uploadedToDrive) driveUpdated++;
        else driveSkipped++;
      } else {
        failed++;
      }
    } catch (e) {
      console.warn("[a-creer] bulk created edit failed", id, (e as Error).message);
      failed++;
    }
  }

  return { updated, failed, driveUpdated, driveSkipped };
}

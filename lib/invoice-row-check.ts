/**
 * Double contrôle d'une « Facture (renommée) » : le PDF correspond-il bien
 * à la ligne du relevé que son nom indique ?
 *
 * Claude lit la facture et la ligne bancaire, puis on revérifie le montant
 * nous-mêmes quand c'est possible (même devise des deux côtés).
 * Résultat : "ok", "problem" (au moins un écart) ou "error" (contrôle
 * impossible : PDF illisible, API indisponible…). Seul "ok" laisse la
 * facture partir sur Drive.
 */
import Anthropic from "@anthropic-ai/sdk";

/** « Validée par » d'une facture validée toute seule parce que le contrôle est passé. */
export const AUTO_REVIEWER = "controle-auto";

export type RowCheckVerdict = "ok" | "problem" | "error";

export type RowCheckResult = {
  verdict: RowCheckVerdict;
  /** Écarts trouvés, en français, avec les chiffres. Vide si "ok". */
  problems: string[];
  invoice: {
    issuer: string | null;
    date: string | null;
    total: number | null;
    currency: string | null;
  };
};

export type BankRowForCheck = {
  /** Date de transaction (YYYY-MM-DD). */
  date: string | null;
  /** Devise du compte (EUR, CHF, USD). */
  accountCurrency: string;
  /** Montant débité, positif, dans la devise de la ligne. */
  amount: number | null;
  /** Devise de la ligne (différente du compte pour une sous-ligne d'ordre groupé). */
  rowCurrency: string | null;
  /** Description1 / 2 / 3 du relevé, telles quelles. */
  description: string;
};

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["matches", "problems", "invoice_issuer", "invoice_date", "invoice_total", "invoice_currency"],
  properties: {
    matches: { type: "boolean" },
    problems: { type: "array", items: { type: "string" } },
    invoice_issuer: { type: ["string", "null"] },
    invoice_date: { type: ["string", "null"] },
    invoice_total: { type: ["number", "null"] },
    invoice_currency: { type: ["string", "null"] },
  },
} as const;

const SYSTEM = `Tu contrôles la comptabilité d'une entreprise suisse. On te donne un document PDF et une ligne de débit d'un relevé bancaire UBS. La personne affirme que ce document est la facture (ou le reçu) de ce débit. Vérifie-le.

Règles :
- Montant : le total payé de la facture doit correspondre au débit. Compare-le au montant débité dans la devise du compte, OU au montant d'origine indiqué dans la description (« Montant de la transaction carte: -103.02 USD », « Montant payé: -2076.28 USD »). Les frais bancaires listés à part (« Coûts: ») ne comptent pas. Un petit écart de 2 % ou moins (arrondi, change, TVA, centimes) n'est PAS un problème : ne le signale pas. Si la facture est dans une autre devise et qu'aucun montant d'origine n'est donné, accepte un écart de change plausible (jusqu'à ~6 %).
- Date : la date de la facture ou du paiement doit être proche de la date du débit (en général moins de 10 jours ; une facture peut précéder le débit de quelques jours).
- Fournisseur : l'émetteur de la facture doit être le commerçant de la ligne. Le relevé peut montrer un intermédiaire de paiement (PayPal, Paddle, Stripe/Link, FastSpring, 2Checkout, EVO…) ou une marque au lieu de la raison sociale (« GROK XAI » = X.AI LLC, « RUNPOD.IO » = Runpod Inc.) : c'est acceptable.
- Si le document n'est ni une facture ni un reçu (contrat, attestation, capture d'écran sans montant…), signale-le.
- Si tout concorde, matches = true et problems = []. Sinon matches = false et chaque problème est une phrase courte en français avec les chiffres, par exemple « Montant facture 250,00 USD, débit 103,02 USD ».
- invoice_date au format YYYY-MM-DD, invoice_total = total payé (nombre), invoice_currency en code ISO (EUR, CHF, USD…).`;

/** Montants d'origine écrits dans la description (« Montant … : -103.02 USD »). */
function originalAmounts(description: string): { amount: number; currency: string }[] {
  const out: { amount: number; currency: string }[] = [];
  const re = /Montant (?:de la transaction carte|payé)\s*:\s*-?([\d'.,]+)\s*([A-Z]{3})/g;
  for (const m of description.matchAll(re)) {
    const n = Number(m[1].replace(/'/g, "").replace(/,(?=\d{2}$)/, ".").replace(/,/g, ""));
    if (Number.isFinite(n)) out.push({ amount: n, currency: m[2] });
  }
  return out;
}

/**
 * Contrôle sans Claude : si la facture et un montant de la ligne sont dans
 * la même devise, ils doivent être égaux (à 2 % près). Renvoie le problème
 * ou null.
 */
function amountProblem(
  inv: RowCheckResult["invoice"],
  row: BankRowForCheck,
): string | null {
  if (inv.total == null || !inv.currency) return null;
  const cur = inv.currency.toUpperCase();
  const candidates = [
    ...(row.amount != null ? [{ amount: row.amount, currency: (row.rowCurrency ?? row.accountCurrency).toUpperCase() }] : []),
    ...originalAmounts(row.description),
  ].filter((c) => c.currency === cur);
  if (candidates.length === 0) return null;
  const ok = candidates.some(
    (c) => Math.abs(Math.abs(inv.total!) - c.amount) <= Math.max(0.05, c.amount * 0.02),
  );
  if (ok) return null;
  const fmt = (n: number) => n.toFixed(2);
  return `Montant facture ${fmt(Math.abs(inv.total))} ${cur}, ligne ${candidates.map((c) => `${fmt(c.amount)} ${c.currency}`).join(" / ")}`;
}

export async function checkInvoiceAgainstRow(opts: {
  pdf: Buffer;
  fileName: string;
  row: BankRowForCheck;
}): Promise<RowCheckResult> {
  const empty = { issuer: null, date: null, total: null, currency: null };
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { verdict: "error", problems: ["Contrôle impossible : clé Claude absente du serveur."], invoice: empty };
  }

  const r = opts.row;
  const line = [
    `Date du débit : ${r.date ?? "inconnue"}`,
    `Compte : ${r.accountCurrency}`,
    `Montant débité : ${r.amount != null ? r.amount.toFixed(2) : "?"} ${r.rowCurrency ?? r.accountCurrency}`,
    `Description du relevé : ${r.description}`,
  ].join("\n");

  try {
    const client = new Anthropic({ apiKey, timeout: 75_000, maxRetries: 1 });
    const response = await client.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 4000,
      system: SYSTEM,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      messages: [
        {
          role: "user",
          content: [
            {
              type: "document",
              source: { type: "base64", media_type: "application/pdf", data: opts.pdf.toString("base64") },
            },
            {
              type: "text",
              text: `Fichier : ${opts.fileName}\n\nLigne du relevé :\n${line}\n\nCe document est-il bien la facture de ce débit ?`,
            },
          ],
        },
      ],
    });

    if (response.stop_reason === "refusal") {
      return { verdict: "error", problems: ["Contrôle impossible : Claude a refusé de lire le document."], invoice: empty };
    }
    const text = response.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") {
      return { verdict: "error", problems: ["Contrôle impossible : réponse vide."], invoice: empty };
    }
    const d = JSON.parse(text.text) as {
      matches: boolean;
      problems: string[];
      invoice_issuer: string | null;
      invoice_date: string | null;
      invoice_total: number | null;
      invoice_currency: string | null;
    };
    const invoice = {
      issuer: d.invoice_issuer,
      date: d.invoice_date,
      total: d.invoice_total,
      currency: d.invoice_currency,
    };
    const problems = d.matches ? [] : d.problems.filter((p) => p.trim());
    if (!d.matches && problems.length === 0) problems.push("La facture ne correspond pas à la ligne.");
    // Deuxième regard, sans Claude, sur le montant.
    const own = amountProblem(invoice, r);
    if (own && !problems.some((p) => /montant/i.test(p))) problems.push(own);
    return { verdict: problems.length ? "problem" : "ok", problems, invoice };
  } catch (e) {
    const msg =
      e instanceof Anthropic.APIError ? `API Claude ${e.status ?? ""} ${e.message}` : (e as Error).message;
    return { verdict: "error", problems: [`Contrôle impossible : ${msg.slice(0, 200)}`], invoice: empty };
  }
}

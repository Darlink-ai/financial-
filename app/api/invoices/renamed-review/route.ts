import { NextResponse } from "next/server";
import {
  getInvoiceWithAttachment,
  listRenamedInvoices,
  markInvoiceCheckForced,
  saveInvoiceCheck,
  setRenamedInvoicesReviewed,
} from "@/lib/db";
import { currentEmail } from "@/lib/require-admin";
import { parseDirectFileName } from "@/lib/direct-file-name";
import { checkInvoiceAgainstRow } from "@/lib/invoice-row-check";
import { loadRowTarget, matchAndUpload, rowOccupiedBy } from "@/lib/direct-classify-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * GET  /api/invoices/renamed-review → { me, items } : toutes les « Facture
 *      (renommée) » avec qui les a déposées, le double contrôle et la validation.
 * POST /api/invoices/renamed-review
 *      { ids, validated: boolean }     → valide / retire la validation
 *      { action: "force", id }         → classe quand même une facture bloquée
 *      { action: "check", id }         → (re)lance le double contrôle ; une
 *                                        facture bloquée qui passe est classée
 * Ouvert à tous les comptes autorisés, pas seulement à l'admin.
 */
export async function GET() {
  const me = await currentEmail();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  try {
    return NextResponse.json({ me, items: await listRenamedInvoices() });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

export async function POST(req: Request) {
  const me = await currentEmail();
  if (!me) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as {
    ids?: unknown;
    validated?: unknown;
    action?: unknown;
    id?: unknown;
  } | null;

  try {
    if (body?.action === "force" || body?.action === "check") {
      const id = typeof body.id === "string" ? body.id : "";
      const found = id ? await getInvoiceWithAttachment(id) : null;
      if (!found || found.fromEmail !== "manual@local") {
        return NextResponse.json({ error: "Facture introuvable." }, { status: 404 });
      }
      const parsed = parseDirectFileName(found.subject);
      if (!parsed.ok) return NextResponse.json({ error: parsed.reason }, { status: 400 });
      const loaded = await loadRowTarget(parsed.month, parsed.currency, parsed.row, found.subject);
      if (!loaded.ok) return NextResponse.json({ error: loaded.message }, { status: loaded.status });
      const target = loaded.target;
      const blocked = found.invoice.status === "blocked";

      if (body.action === "check") {
        if (!found.attachmentB64) return NextResponse.json({ error: "PDF absent." }, { status: 404 });
        const check = await checkInvoiceAgainstRow({
          pdf: Buffer.from(found.attachmentB64, "base64"),
          fileName: found.subject,
          row: target.forCheck,
        });
        await saveInvoiceCheck(id, { status: check.verdict, problems: check.problems, invoice: check.invoice });
        // Une facture bloquée qui passe maintenant le contrôle est classée.
        if (blocked && check.verdict === "ok" && !(await rowOccupiedBy(target, id))) {
          const drive = await matchAndUpload(id, target);
          return NextResponse.json({ ok: true, check, matched: true, drive });
        }
        return NextResponse.json({ ok: true, check, matched: false });
      }

      // « Classer quand même »
      if (!blocked) return NextResponse.json({ error: "Cette facture n'est pas bloquée." }, { status: 409 });
      const occupied = await rowOccupiedBy(target, id);
      if (occupied) {
        return NextResponse.json(
          { error: `Ligne ${parsed.row} déjà rapprochée (${occupied}).` },
          { status: 409 },
        );
      }
      const drive = await matchAndUpload(id, target);
      await markInvoiceCheckForced(id, me);
      return NextResponse.json({ ok: true, drive });
    }

    const ids = Array.isArray(body?.ids) ? body!.ids.filter((x): x is string => typeof x === "string") : [];
    if (ids.length === 0 || typeof body?.validated !== "boolean") {
      return NextResponse.json({ error: "ids et validated requis" }, { status: 400 });
    }
    const updated = await setRenamedInvoicesReviewed(ids, body.validated ? me : null);
    return NextResponse.json({ ok: true, updated });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

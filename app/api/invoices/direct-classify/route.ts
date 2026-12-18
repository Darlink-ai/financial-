import { NextResponse } from "next/server";
import { insertIncomingInvoice, saveInvoiceCheck, setInvoiceUploadedBy, setRenamedInvoicesReviewed } from "@/lib/db";
import { currentEmail } from "@/lib/require-admin";
import { parseDirectFileName } from "@/lib/direct-file-name";
import { AUTO_REVIEWER, checkInvoiceAgainstRow } from "@/lib/invoice-row-check";
import {
  loadRowTarget,
  matchAndUpload,
  rowOccupiedBy,
  saveTargetWithoutMatch,
} from "@/lib/direct-classify-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * POST /api/invoices/direct-classify  (multipart : file)
 *
 * « Facture (renommée) » : le nom du fichier dit déjà où va la facture
 * (« octobre - EUR - 185.pdf »). Date, montant et fournisseur viennent de la
 * ligne du relevé, le dossier comptable du classement habituel.
 *
 * Double contrôle : Claude lit le PDF et le compare à la ligne (montant,
 * date, fournisseur). Si ça concorde, la facture est rapprochée et envoyée
 * sur Drive. Sinon elle est enregistrée « bloquée » (ni rapprochée, ni sur
 * Drive) avec les écarts trouvés ; on peut ensuite la classer quand même ou
 * la supprimer. Une ligne déjà rapprochée est refusée.
 */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, message: "Fichier manquant." }, { status: 400 });
  }

  const parsed = parseDirectFileName(file.name);
  if (!parsed.ok) {
    return NextResponse.json({ ok: false, message: parsed.reason }, { status: 400 });
  }
  const { month, currency, row } = parsed;

  try {
    const loaded = await loadRowTarget(month, currency, row, file.name);
    if (!loaded.ok) {
      return NextResponse.json({ ok: false, message: loaded.message }, { status: loaded.status });
    }
    const target = loaded.target;

    const occupied = await rowOccupiedBy(target);
    if (occupied) {
      return NextResponse.json(
        { ok: false, message: `Ligne ${row} déjà rapprochée (${occupied}).` },
        { status: 409 },
      );
    }

    const bytes = Buffer.from(await file.arrayBuffer());
    const id = `inv-manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    await insertIncomingInvoice({
      id,
      mailboxId: "manual",
      sourceMessageId: id,
      subject: file.name,
      fromEmail: "manual@local",
      mailbox: "Ajout manuel",
      receivedAt: new Date().toISOString(),
      attachmentName: file.name,
      attachmentBytes: bytes.length,
      attachmentB64: bytes.toString("base64"),
      accountCurrency: currency,
    });
    // Qui l'a déposée : la liste sous la zone de dépôt est regroupée par personne.
    await setInvoiceUploadedBy(id, await currentEmail().catch(() => null));

    const check = await checkInvoiceAgainstRow({ pdf: bytes, fileName: file.name, row: target.forCheck });
    await saveInvoiceCheck(id, { status: check.verdict, problems: check.problems, invoice: check.invoice });

    if (check.verdict !== "ok") {
      await saveTargetWithoutMatch(id, target);
      return NextResponse.json({
        ok: false,
        blocked: true,
        id,
        problems: check.problems,
        message: `Bloquée, pas envoyée sur Drive : ${check.problems.join(" · ")}`,
      });
    }

    // La ligne a pu être prise pendant le contrôle (deux dépôts en même temps).
    const takenMeanwhile = await rowOccupiedBy(target, id);
    if (takenMeanwhile) {
      await saveTargetWithoutMatch(id, target);
      return NextResponse.json({
        ok: false,
        blocked: true,
        id,
        message: `Ligne ${row} rapprochée entre-temps (${takenMeanwhile}).`,
      });
    }

    const drive = await matchAndUpload(id, target);
    // Contrôle passé et facture sur Drive : validée d'office, il ne reste
    // à regarder que les problèmes.
    if (drive.uploaded) await setRenamedInvoicesReviewed([id], AUTO_REVIEWER);
    return NextResponse.json({
      ok: true,
      id,
      month,
      currency,
      row,
      creditor: target.creditor,
      amount: target.amount,
      invoiceDate: target.invoiceDate,
      folderCode: target.folderCode,
      folderLabel: target.folderLabel,
      finalName: target.finalName,
      check,
      drive,
    });
  } catch (e) {
    console.error("POST /api/invoices/direct-classify failed", e);
    return NextResponse.json({ ok: false, message: (e as Error).message }, { status: 500 });
  }
}

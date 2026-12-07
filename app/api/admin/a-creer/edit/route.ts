import { NextResponse } from "next/server";
import { editSelfInvoice } from "@/lib/a-creer";
import { getInvoiceWithAttachment } from "@/lib/db";
import { isAdmin } from "@/lib/require-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_LOGO_BYTES = 400 * 1024;

/**
 * POST /api/admin/a-creer/edit
 * Body: {
 *   id,                         // facture reconstituée
 *   amount?: number,            // nouveau montant
 *   description?: string,       // nouvelle position
 *   logo?: { b64, mime } | null // null = retirer le logo
 *   saveAsDefault?: boolean     // mémoriser logo + description pour ce débiteur
 *   applyToExisting?: boolean   // régénérer aussi les autres factures du débiteur
 * }
 *
 * Régénère le PDF et réécrit le fichier Drive.
 */
export async function POST(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    id?: string;
    amount?: number | string | null;
    description?: string | null;
    logo?: { b64?: string; mime?: string } | null;
    saveAsDefault?: boolean;
    applyToExisting?: boolean;
    applyAmount?: boolean;
    template?: string | null;
    issuerName?: string | null;
  };

  const id = typeof body.id === "string" ? body.id : "";
  if (!id) {
    return NextResponse.json({ error: "bad_params", message: "id requis" }, { status: 400 });
  }

  // On ne touche qu'aux factures reconstituées.
  const invoice = await getInvoiceWithAttachment(id).catch(() => null);
  if (!invoice || !id.startsWith("inv-self-")) {
    return NextResponse.json({ error: "not_self_invoice" }, { status: 404 });
  }

  let amount: number | undefined;
  if (body.amount !== undefined && body.amount !== null && body.amount !== "") {
    amount = typeof body.amount === "number" ? body.amount : Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      return NextResponse.json(
        { error: "bad_amount", message: "Montant invalide." },
        { status: 400 },
      );
    }
  }

  let logo: { b64: string; mime: string } | null | undefined;
  if (body.logo === null) {
    logo = null;
  } else if (body.logo) {
    const b64 = body.logo.b64 ?? "";
    const mime = body.logo.mime ?? "";
    if (!b64 || !/^image\/(png|jpe?g)$/i.test(mime)) {
      return NextResponse.json(
        { error: "bad_logo", message: "Logo PNG ou JPEG attendu." },
        { status: 400 },
      );
    }
    const bytes = Buffer.from(b64, "base64").length;
    if (bytes < 64 || bytes > MAX_LOGO_BYTES) {
      return NextResponse.json(
        { error: "logo_too_big", message: `Logo trop lourd (max ${MAX_LOGO_BYTES / 1024} ko).` },
        { status: 400 },
      );
    }
    logo = { b64, mime };
  }

  try {
    const applyToExisting = body.applyToExisting === true;
    const edited = await editSelfInvoice(id, {
      amount,
      description: body.description === undefined ? undefined : body.description,
      logo,
      // Appliquer aux autres implique de mémoriser le modèle.
      saveAsDefault: body.saveAsDefault === true || applyToExisting,
      applyToExisting,
      applyAmount: body.applyAmount === true,
      template: body.template === undefined ? undefined : (body.template as never),
      issuerName: body.issuerName === undefined ? undefined : body.issuerName,
    });
    if (!edited) {
      return NextResponse.json({ error: "not_found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, ...edited });
  } catch (e) {
    console.error("POST /api/admin/a-creer/edit failed", e);
    return NextResponse.json(
      { error: "edit_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

import { NextResponse } from "next/server";
import { editPendingRow } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";
import type { AccountCurrency } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MONTH_RE = /^\d{4}-\d{2}$/;
const CURRENCIES = new Set(["USD", "EUR", "CHF"]);
const MAX_LOGO_BYTES = 400 * 1024;

/**
 * POST /api/admin/a-creer/row-edit
 * Body: { month, currency, row, amount?, description?, logo?, applyToDebtor? }
 *
 * Corrige une ligne AVANT validation (montant, description, logo). Rien
 * n'est créé ni envoyé sur Drive : les valeurs sont utilisées au moment
 * du clic « Valider ».
 */
export async function POST(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    month?: string;
    currency?: string;
    row?: number;
    amount?: number | string | null;
    description?: string | null;
    logo?: { b64?: string; mime?: string } | null;
    applyToDebtor?: boolean;
    applyAmount?: boolean;
    issuerName?: string | null;
    template?: string | null;
  };

  const month = body.month ?? "";
  const currency = (body.currency ?? "").toUpperCase() as AccountCurrency;
  const row = Number(body.row);
  if (!MONTH_RE.test(month) || !CURRENCIES.has(currency) || !Number.isInteger(row) || row < 2) {
    return NextResponse.json({ error: "bad_params" }, { status: 400 });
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
    amount = Math.round(amount * 100) / 100;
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
    const edited = await editPendingRow(month, currency, row, {
      amount,
      description: body.description === undefined ? undefined : body.description,
      logo,
      applyToDebtor: body.applyToDebtor === true,
      applyAmount: body.applyAmount !== false,
      issuerName: body.issuerName === undefined ? undefined : body.issuerName,
      template: body.template === undefined ? undefined : (body.template as never),
    });
    if (!edited) {
      return NextResponse.json(
        { error: "row_not_found", message: "Ligne introuvable, ou ce n'est pas un débit." },
        { status: 404 },
      );
    }
    return NextResponse.json({ ok: true, ...edited });
  } catch (e) {
    console.error("POST /api/admin/a-creer/row-edit failed", e);
    return NextResponse.json(
      { error: "edit_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

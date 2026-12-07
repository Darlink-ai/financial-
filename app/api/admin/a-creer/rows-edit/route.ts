import { NextResponse } from "next/server";
import { bulkEditRows } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";
import type { AccountCurrency } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MONTH_RE = /^\d{4}-\d{2}$/;
const CURRENCIES = new Set(["USD", "EUR", "CHF"]);
const MAX_LOGO_BYTES = 400 * 1024;

/**
 * POST /api/admin/a-creer/rows-edit
 * Body: {
 *   items: [{ month, currency, row }],
 *   issuerName?, description?, logo?, template?
 * }
 *
 * Applique les mêmes valeurs à plusieurs lignes avant validation : nom sur
 * la facture, description, logo (ou absence de logo) et mise en page.
 * Les montants restent ceux de chaque relevé.
 */
export async function POST(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    items?: Array<{ month?: string; currency?: string; row?: number }>;
    issuerName?: string | null;
    description?: string | null;
    logo?: { b64?: string; mime?: string } | null;
    template?: string | null;
  };

  const items = (body.items ?? [])
    .map((i) => ({
      month: i.month ?? "",
      currency: (i.currency ?? "").toUpperCase() as AccountCurrency,
      row: Number(i.row),
    }))
    .filter(
      (i) =>
        MONTH_RE.test(i.month) &&
        CURRENCIES.has(i.currency) &&
        Number.isInteger(i.row) &&
        i.row >= 2,
    );

  if (items.length === 0) {
    return NextResponse.json(
      { error: "bad_params", message: "Aucune ligne valide." },
      { status: 400 },
    );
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
    const result = await bulkEditRows(items, {
      issuerName: body.issuerName === undefined ? undefined : body.issuerName,
      description: body.description === undefined ? undefined : body.description,
      logo,
      template: body.template === undefined ? undefined : body.template,
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error("POST /api/admin/a-creer/rows-edit failed", e);
    return NextResponse.json(
      { error: "edit_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

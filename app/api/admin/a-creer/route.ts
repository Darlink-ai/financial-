import { NextResponse } from "next/server";
import { createSelfInvoice } from "@/lib/a-creer";
import { listAllRowAssignments, listSelfInvoices } from "@/lib/db";
import { isAdmin } from "@/lib/require-admin";
import type { AccountCurrency } from "@/lib/types";
import { enrichAssignments } from "@/lib/row-assignment-cascade";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MONTH_RE = /^\d{4}-\d{2}$/;
const CURRENCIES = new Set(["USD", "EUR", "CHF"]);

/**
 * GET  /api/admin/a-creer
 *   Liste les lignes de relevé marquées « À créer » et pas encore couvertes
 *   par une facture validée. Réservé à gauthier.koller@famelink.ai.
 *
 * POST /api/admin/a-creer
 *   Body: { month, currency, row }
 *   Crée réellement la facture (PDF + Drive + statut matched).
 */
export async function GET() {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const [rows, created] = await Promise.all([
      listAllRowAssignments({ assignee: "a_creer" }),
      listSelfInvoices(200),
    ]);
    const items = (await enrichAssignments(rows)).filter((r) => !r.matchedCreditor);
    return NextResponse.json({ items, created });
  } catch (e) {
    console.error("GET /api/admin/a-creer failed", e);
    return NextResponse.json(
      { error: "db_error", message: (e as Error).message },
      { status: 503 },
    );
  }
}

export async function POST(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    month?: string;
    currency?: string;
    row?: number;
    draft?: boolean;
  };
  const month = body.month ?? "";
  const currency = (body.currency ?? "").toUpperCase() as AccountCurrency;
  const row = Number(body.row);

  if (!MONTH_RE.test(month) || !CURRENCIES.has(currency) || !Number.isInteger(row) || row < 2) {
    return NextResponse.json({ error: "bad_params" }, { status: 400 });
  }

  try {
    const created = await createSelfInvoice(month, currency, row, {
      draft: body.draft === true,
    });
    if (!created) {
      return NextResponse.json(
        { error: "row_not_found", message: "Ligne introuvable, ou ce n'est pas un débit." },
        { status: 404 },
      );
    }
    return NextResponse.json({ ok: true, ...created });
  } catch (e) {
    console.error("POST /api/admin/a-creer failed", e);
    return NextResponse.json(
      { error: "create_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

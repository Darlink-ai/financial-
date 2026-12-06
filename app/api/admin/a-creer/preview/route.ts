import { NextResponse } from "next/server";
import { buildSelfInvoice } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";
import type { AccountCurrency } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MONTH_RE = /^\d{4}-\d{2}$/;
const CURRENCIES = new Set(["USD", "EUR", "CHF"]);

/**
 * GET /api/admin/a-creer/preview?month=YYYY-MM&currency=USD&row=12
 *
 * Génère le PDF de la facture reconstituée et le renvoie en `inline` pour
 * l'ouvrir dans un onglet. N'écrit rien en base : la facture n'existe
 * qu'après validation (POST /api/admin/a-creer).
 */
export async function GET(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const month = url.searchParams.get("month") ?? "";
  const currency = (url.searchParams.get("currency") ?? "").toUpperCase() as AccountCurrency;
  const row = Number(url.searchParams.get("row"));

  if (!MONTH_RE.test(month) || !CURRENCIES.has(currency) || !Number.isInteger(row) || row < 2) {
    return NextResponse.json({ error: "bad_params" }, { status: 400 });
  }

  try {
    const built = await buildSelfInvoice(month, currency, row);
    if (!built) {
      return NextResponse.json(
        { error: "row_not_found", message: "Ligne introuvable, ou ce n'est pas un débit." },
        { status: 404 },
      );
    }
    return new NextResponse(new Uint8Array(built.pdf), {
      status: 200,
      headers: {
        "content-type": "application/pdf",
        "content-disposition": `inline; filename="${built.number}.pdf"`,
        "cache-control": "no-store",
      },
    });
  } catch (e) {
    console.error("GET /api/admin/a-creer/preview failed", e);
    return NextResponse.json(
      { error: "preview_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

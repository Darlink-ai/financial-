import { NextResponse } from "next/server";
import { resolveRowInvoice } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";
import type { AccountCurrency } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MONTH_RE = /^\d{4}-\d{2}$/;
const CURRENCIES = new Set(["USD", "EUR", "CHF"]);

/**
 * GET /api/admin/a-creer/row?month=YYYY-MM&currency=USD&row=12
 *
 * Valeurs effectives d'une ligne avant création (montant, description,
 * logo) — sert à pré-remplir le formulaire d'édition sans générer de PDF.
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
    const resolved = await resolveRowInvoice(month, currency, row);
    if (!resolved) {
      return NextResponse.json(
        { error: "row_not_found", message: "Ligne introuvable, ou ce n'est pas un débit." },
        { status: 404 },
      );
    }
    return NextResponse.json({
      ok: true,
      amount: resolved.amount,
      bankAmount: Math.abs(resolved.row.amount),
      description: resolved.description,
      currency: resolved.row.accountCurrency,
      creditor: resolved.merchant.name,
      issuerName: resolved.merchant.name,
      template: resolved.template,
      hasLogo: resolved.logo != null,
      creditorKey: resolved.creditorKey,
    });
  } catch (e) {
    console.error("GET /api/admin/a-creer/row failed", e);
    return NextResponse.json(
      { error: "resolve_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

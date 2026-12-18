import { NextResponse } from "next/server";
import { listRenamedInvoices, setRenamedInvoicesReviewed } from "@/lib/db";
import { currentEmail } from "@/lib/require-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET  /api/invoices/renamed-review → { me, items } : toutes les « Facture
 *      (renommée) » avec qui les a déposées et qui les a validées.
 * POST /api/invoices/renamed-review  { ids: string[], validated: boolean }
 *      → valide (ou retire la validation) au nom de la personne connectée.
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
  const body = (await req.json().catch(() => null)) as { ids?: unknown; validated?: unknown } | null;
  const ids = Array.isArray(body?.ids) ? body!.ids.filter((x): x is string => typeof x === "string") : [];
  if (ids.length === 0 || typeof body?.validated !== "boolean") {
    return NextResponse.json({ error: "ids et validated requis" }, { status: 400 });
  }
  try {
    const updated = await setRenamedInvoicesReviewed(ids, body.validated ? me : null);
    return NextResponse.json({ ok: true, updated });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 });
  }
}

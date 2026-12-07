import { NextResponse } from "next/server";
import { unpublishSelfInvoices } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/admin/a-creer/unpublish
 * Body: { ids: string[] }
 *
 * Repasse des factures en brouillon : suppression du fichier Drive et
 * retour au statut `draft`, sans rien perdre du reste.
 */
export async function POST(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(body.ids)
    ? body.ids.filter((v): v is string => typeof v === "string" && v.startsWith("inv-self-"))
    : [];
  if (ids.length === 0) {
    return NextResponse.json({ error: "bad_params", message: "ids requis" }, { status: 400 });
  }
  const result = await unpublishSelfInvoices(ids.slice(0, 10));
  return NextResponse.json({ ok: true, ...result });
}

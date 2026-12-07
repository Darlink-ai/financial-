import { NextResponse } from "next/server";
import { deleteSelfInvoices } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/admin/a-creer/delete
 * Body: { ids: string[] }
 *
 * Annule des factures reconstituées : fichier Drive supprimé, facture
 * supprimée, la ligne du relevé revient dans « À créer ».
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
  try {
    const result = await deleteSelfInvoices(ids.slice(0, 20));
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error("POST /api/admin/a-creer/delete failed", e);
    return NextResponse.json(
      { error: "delete_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

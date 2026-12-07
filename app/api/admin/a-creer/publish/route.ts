import { NextResponse } from "next/server";
import { publishSelfInvoice } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/admin/a-creer/publish
 * Body: { ids: string[] }
 *
 * Valide des brouillons : envoi sur Drive puis passage en « rapproché ».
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

  let published = 0;
  let drive = 0;
  let failed = 0;
  for (const id of ids.slice(0, 10)) {
    try {
      const r = await publishSelfInvoice(id);
      if (!r) {
        failed++;
        continue;
      }
      published++;
      if (r.uploadedToDrive) drive++;
    } catch (e) {
      console.warn("[publish] failed", id, (e as Error).message);
      failed++;
    }
  }
  return NextResponse.json({ ok: true, published, driveDeleted: drive, failed });
}

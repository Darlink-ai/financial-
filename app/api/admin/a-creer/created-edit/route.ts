import { NextResponse } from "next/server";
import { bulkEditCreatedInvoices } from "@/lib/a-creer";
import { isAdmin } from "@/lib/require-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/admin/a-creer/created-edit
 * Body: { ids, issuerName?, description?, noLogo?, template? }
 *
 * Applique la même présentation à des factures déjà créées : nom, description,
 * logo (ou absence), design. Chaque PDF est régénéré et son fichier Drive
 * remplacé.
 */
export async function POST(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const body = (await req.json().catch(() => ({}))) as {
    ids?: unknown;
    issuerName?: string | null;
    description?: string | null;
    noLogo?: boolean;
    template?: string | null;
  };
  const ids = Array.isArray(body.ids)
    ? body.ids.filter((v): v is string => typeof v === "string" && v.startsWith("inv-self-"))
    : [];
  if (ids.length === 0) {
    return NextResponse.json({ error: "bad_params", message: "ids requis" }, { status: 400 });
  }

  const result = await bulkEditCreatedInvoices(ids.slice(0, 8), {
    issuerName: body.issuerName === undefined ? undefined : body.issuerName,
    description: body.description === undefined ? undefined : body.description,
    logoDisabled: body.noLogo === true ? true : undefined,
    template: body.template === undefined ? undefined : body.template,
  });
  return NextResponse.json({ ok: true, ...result });
}

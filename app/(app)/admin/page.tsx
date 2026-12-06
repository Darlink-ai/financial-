import { notFound } from "next/navigation";
import { AdminClient } from "@/components/admin/AdminClient";
import { isAdmin } from "@/lib/require-admin";

export const dynamic = "force-dynamic";

/**
 * Onglet Admin — réservé à gauthier.koller@famelink.ai.
 * Pour les autres comptes la page n'existe pas (404).
 */
export default async function AdminPage() {
  if (!(await isAdmin())) notFound();
  return <AdminClient />;
}

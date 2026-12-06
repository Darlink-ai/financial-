import { createSupabaseServerClient } from "./supabase/server";
import { isAllowedEmail } from "./supabase/env";

/** Seul ce compte voit /admin et peut créer des factures. */
export const ADMIN_EMAIL = "gauthier.koller@famelink.ai";

/**
 * Email de la session courante, validé. En dev (AUTH_ENABLED != "true")
 * on retombe sur l'email de secours, comme le reste de l'app.
 */
export async function currentEmail(): Promise<string | null> {
  if (process.env.AUTH_ENABLED !== "true") {
    return (process.env.DEV_FALLBACK_EMAIL ?? ADMIN_EMAIL).toLowerCase().trim();
  }
  const supabase = await createSupabaseServerClient();
  if (!supabase) return null;
  const { data } = await supabase.auth.getUser();
  const email = data.user?.email?.toLowerCase().trim() ?? null;
  if (!email || !isAllowedEmail(email)) return null;
  return email;
}

export async function isAdmin(): Promise<boolean> {
  return (await currentEmail()) === ADMIN_EMAIL;
}

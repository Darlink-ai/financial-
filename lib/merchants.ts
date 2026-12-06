/**
 * Résolution « ligne de relevé bancaire → marque ».
 *
 * Les relevés donnent des libellés sales :
 *   "SP GOOGLE *CLOUD 1234" · "RUNPOD.IO;08057 RUNPOD.IO"
 *   "META PLATFORMS IRELAND" · "PAYPAL *SPOTIFY"
 *
 * Pour produire une facture lisible il faut en extraire un nom de marque
 * et un domaine (sert à récupérer le logo). Trois étages, du moins cher
 * au plus cher :
 *   1. table statique des marchands récurrents
 *   2. Claude si la clé est configurée (petit JSON, température 0)
 *   3. repli : libellé nettoyé, sans domaine (donc sans logo)
 *
 * Aucune invention : si on ne sait pas, on ne met pas de logo.
 */

import Anthropic from "@anthropic-ai/sdk";

export type Merchant = {
  name: string;
  /** Domaine utilisé pour récupérer le logo. null = pas de logo. */
  domain: string | null;
};

type Rule = { re: RegExp; name: string; domain: string };

// Volontairement ordonné : la première règle qui matche gagne.
const RULES: Rule[] = [
  { re: /\bGOOGLE\b|GOOGLE\s*\*/, name: "Google", domain: "google.com" },
  { re: /\bMETA\b|FACEBOOK|INSTAGRAM/, name: "Meta", domain: "meta.com" },
  { re: /\bRUNPOD\b/, name: "Runpod", domain: "runpod.io" },
  { re: /\bOPENAI\b|CHATGPT/, name: "OpenAI", domain: "openai.com" },
  { re: /\bANTHROPIC\b|\bCLAUDE\b/, name: "Anthropic", domain: "anthropic.com" },
  { re: /AMAZON WEB SERVICES|\bAWS\b/, name: "Amazon Web Services", domain: "aws.amazon.com" },
  { re: /\bVERCEL\b/, name: "Vercel", domain: "vercel.com" },
  { re: /\bHETZNER\b/, name: "Hetzner", domain: "hetzner.com" },
  { re: /\bSTRIPE\b/, name: "Stripe", domain: "stripe.com" },
  { re: /\bBREVO\b|SENDINBLUE/, name: "Brevo", domain: "brevo.com" },
  { re: /\bTWILIO\b/, name: "Twilio", domain: "twilio.com" },
  { re: /\bGITHUB\b/, name: "GitHub", domain: "github.com" },
  { re: /\bNOTION\b/, name: "Notion", domain: "notion.so" },
  { re: /\bFIGMA\b/, name: "Figma", domain: "figma.com" },
  { re: /\bSLACK\b/, name: "Slack", domain: "slack.com" },
  { re: /\bLINKEDIN\b/, name: "LinkedIn", domain: "linkedin.com" },
  { re: /\bTIKTOK\b/, name: "TikTok", domain: "tiktok.com" },
  { re: /\bMICROSOFT\b|\bAZURE\b/, name: "Microsoft", domain: "microsoft.com" },
  { re: /CLOUDFLARE/, name: "Cloudflare", domain: "cloudflare.com" },
  { re: /DIGITALOCEAN/, name: "DigitalOcean", domain: "digitalocean.com" },
  { re: /\bOVH\b/, name: "OVHcloud", domain: "ovhcloud.com" },
  { re: /NAMECHEAP/, name: "Namecheap", domain: "namecheap.com" },
  { re: /GODADDY/, name: "GoDaddy", domain: "godaddy.com" },
  { re: /MAILCHIMP/, name: "Mailchimp", domain: "mailchimp.com" },
  { re: /HUBSPOT/, name: "HubSpot", domain: "hubspot.com" },
  { re: /\bSENTRY\b/, name: "Sentry", domain: "sentry.io" },
  { re: /SUPABASE/, name: "Supabase", domain: "supabase.com" },
  { re: /POSTHOG/, name: "PostHog", domain: "posthog.com" },
  { re: /ELEVEN\s?LABS/, name: "ElevenLabs", domain: "elevenlabs.io" },
  { re: /MIDJOURNEY/, name: "Midjourney", domain: "midjourney.com" },
  { re: /HUGGING\s?FACE/, name: "Hugging Face", domain: "huggingface.co" },
  { re: /\bREPLICATE\b/, name: "Replicate", domain: "replicate.com" },
  { re: /DEEP\s?INFRA/, name: "DeepInfra", domain: "deepinfra.com" },
  { re: /\bGROQ\b/, name: "Groq", domain: "groq.com" },
  { re: /\bPADDLE\b/, name: "Paddle", domain: "paddle.com" },
  { re: /\bPAYPAL\b/, name: "PayPal", domain: "paypal.com" },
  { re: /\bADOBE\b/, name: "Adobe", domain: "adobe.com" },
  { re: /\bAPPLE\b/, name: "Apple", domain: "apple.com" },
  { re: /\bSPOTIFY\b/, name: "Spotify", domain: "spotify.com" },
  { re: /SWISSCOM/, name: "Swisscom", domain: "swisscom.ch" },
  { re: /\bSUNRISE\b/, name: "Sunrise", domain: "sunrise.ch" },
  { re: /\bSBB\b|\bCFF\b/, name: "SBB CFF FFS", domain: "sbb.ch" },
  { re: /\bUBER\b/, name: "Uber", domain: "uber.com" },
  { re: /AIRBNB/, name: "Airbnb", domain: "airbnb.com" },
  { re: /BOOKING\.COM/, name: "Booking.com", domain: "booking.com" },
];

/** Nettoie un libellé de relevé : retire préfixes de terminal, références
 *  de carte, suites de chiffres. On garde le nom exploitable. */
export function cleanDescriptor(raw: string): string {
  let s = (raw.split(";")[0] ?? raw).trim();
  s = s.replace(/^(SP|SQ|PAYPAL|PP|CARD|PMT|POS|ACH|DD|SEPA|CB)\s*[*:.\- ]?\s*/i, "");
  s = s.replace(/[*#]\s*[A-Z0-9]{2,}\s*$/i, " "); // " *CLOUD"? non : refs courtes
  s = s.replace(/\s+\*\s*[A-Z0-9 ]+$/i, " "); // " *GOOGLE CLOUD" gardé, ref retirée
  s = s.replace(/\b\d{4,}\b/g, " ");
  s = s.replace(/\s{2,}/g, " ").trim();
  return s;
}

function titleCase(s: string): string {
  return s
    .toLowerCase()
    .replace(/(^|[\s.\-/])([a-z])/g, (_m, sep: string, c: string) => sep + c.toUpperCase());
}

/** Étage 1 : table statique. */
export function resolveMerchantStatic(label: string): Merchant | null {
  const hay = label.toUpperCase();
  for (const r of RULES) {
    if (r.re.test(hay)) return { name: r.name, domain: r.domain };
  }
  return null;
}

const DOMAIN_RE = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/i;

/** Étage 2 : Claude. Renvoie null si pas de clé, timeout, ou réponse douteuse. */
async function resolveMerchantWithLlm(label: string): Promise<Merchant | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;

  const client = new Anthropic({ apiKey });
  const prompt = `Libellé brut d'une ligne de relevé bancaire suisse :
"${label}"

Identifie l'entreprise qui a débité le compte. Réponds UNIQUEMENT par un
objet JSON, sans texte autour :
{"brand":"Nom de la marque","domain":"domaine.com"}

Si tu n'es pas raisonnablement sûr de la marque, réponds {"brand":null,"domain":null}.
Le domaine doit être le site officiel de la marque (ex: runpod.io).`;

  try {
    const call = client.messages.create({
      model: "claude-haiku-4-5",
      max_tokens: 120,
      temperature: 0,
      messages: [{ role: "user", content: prompt }],
    });
    const timeout = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), 8_000),
    );
    const res = await Promise.race([call, timeout]);
    if (!res) return null;
    const text = res.content
      .map((b) => (b.type === "text" ? b.text : ""))
      .join("")
      .trim();
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    const parsed = JSON.parse(match[0]) as { brand?: unknown; domain?: unknown };
    const brand = typeof parsed.brand === "string" ? parsed.brand.trim() : "";
    const domain = typeof parsed.domain === "string" ? parsed.domain.trim() : "";
    if (!brand) return null;
    return {
      name: brand,
      domain: DOMAIN_RE.test(domain) ? domain.toLowerCase() : null,
    };
  } catch (e) {
    console.warn("[merchants] LLM resolution failed", (e as Error).message);
    return null;
  }
}

// Mémo par instance : un même émetteur revient souvent (création en masse,
// ouverture du formulaire, aperçu) — inutile de rappeler le LLM à chaque fois.
const memo = new Map<string, Merchant>();

/** Résolution complète : statique → LLM → repli sans logo. */
export async function resolveMerchant(label: string): Promise<Merchant> {
  const key = label.trim().toLowerCase();
  const cached = memo.get(key);
  if (cached) return cached;

  const cleaned = cleanDescriptor(label);
  const hit = resolveMerchantStatic(cleaned) ?? resolveMerchantStatic(label);
  if (hit) {
    memo.set(key, hit);
    return hit;
  }

  const llm = await resolveMerchantWithLlm(cleaned || label);
  const result = llm ?? { name: titleCase(cleaned || label), domain: null };
  // On ne mémorise pas un échec du LLM : le prochain essai peut réussir.
  if (llm) memo.set(key, result);
  return result;
}

/**
 * Arrondi « commercial » des montants de facture.
 *
 * Un débit bancaire est rarement un prix rond : une facture de 12,99 USD
 * prélevée en EUR donne 11,51 €, 11,43 €… On ne veut jamais facturer moins
 * que le débit, ni afficher un montant bizarre. On remonte donc au premier
 * palier au-dessus, en centimes « propres » : 30, 60 ou 90.
 *
 *   11,51 → 11,60      39,70 → 39,90      12,95 → 13,00
 *   12,00 → 12,00 (déjà rond)             12,99 → 13,00
 *
 * Un montant saisi à la main (ou repris d'un modèle de débiteur, comme
 * 12,99) n'est jamais arrondi : il fait foi.
 */
const STEPS = [30, 60, 90];

export function roundUpCommercial(amount: number): number {
  const n = Math.abs(amount);
  if (!Number.isFinite(n) || n <= 0) return n;

  const cents = Math.round(n * 100);
  const rem = cents % 100;
  if (rem === 0) return n; // déjà rond

  const euros = Math.floor(cents / 100);
  for (const step of STEPS) {
    if (step >= rem) return (euros * 100 + step) / 100;
  }
  // Au-delà de 90 centimes : on passe à l'euro suivant.
  return (euros + 1) * 100 / 100;
}

/** Montant effectif imprimé : la saisie si elle existe, sinon l'arrondi. */
export function effectiveAmount(bankAmount: number | null, override?: number | null): number | null {
  if (override != null && Number.isFinite(override) && override > 0) return override;
  if (bankAmount == null) return null;
  return roundUpCommercial(Math.abs(bankAmount));
}

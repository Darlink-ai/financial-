/**
 * Clé de regroupement d'un débiteur, calculée depuis le libellé du relevé.
 *
 * Même normalisation que `creditorKeyFromRow` (row-assignment-cascade) pour
 * que les lignes d'un même marchand partagent la même clé, quel que soit le
 * bruit de la banque (casse, accents, références).
 *
 * Sert à mémoriser un logo / une description par débiteur.
 */
export function merchantKey(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Clé « famille » d'un libellé de relevé : tout ce qui précède l'astérisque.
 *
 *   "PAYPAL *JEANNETTAHADDOK27" → "paypal"
 *   "PAYPAL *KJONES6"           → "paypal"
 *
 * Les débits PayPal sont des paiements à des partenaires distincts, mais ils
 * relèvent tous du même prestataire : un seul modèle doit les couvrir.
 */
export function familyKey(raw: string): string {
  const head = (raw.split("*")[0] ?? raw).trim();
  return merchantKey(head);
}

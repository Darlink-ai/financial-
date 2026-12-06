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

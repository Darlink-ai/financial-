"use client";

import { useState } from "react";
import { Check, Loader2, Shuffle, X } from "lucide-react";
import { Modal } from "@/components/admin/Modal";
import { nextTemplate, pickTemplate, templateLabel, type InvoiceTemplate } from "@/lib/invoice-templates";

export type BulkPatch = {
  issuerName?: string;
  description?: string;
  noLogo: boolean;
  template: string;
};

/**
 * Édition groupée : même nom d'émetteur, même description, même logo et
 * même design pour une sélection. Qui reçoit quoi est décidé par l'appelant
 * (`onSubmit`) : lignes à créer ou factures déjà créées.
 */
export function BulkEditDialog({
  count,
  seed,
  title,
  onClose,
  onSubmit,
}: {
  count: number;
  /** Clé servant à choisir le design par défaut. */
  seed: string;
  title: string;
  onClose: () => void;
  onSubmit: (patch: BulkPatch) => Promise<void>;
}) {
  const [issuer, setIssuer] = useState("");
  const [description, setDescription] = useState("");
  const [noLogo, setNoLogo] = useState(false);
  const [template, setTemplate] = useState<InvoiceTemplate>(pickTemplate(seed));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply() {
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        issuerName: issuer.trim() || undefined,
        description: description.trim() || undefined,
        noLogo,
        template,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} dismissable={!busy}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[14px] font-medium">{title}</div>
          <div className="text-[11.5px] text-muted mt-0.5">
            {count} facture{count > 1 ? "s" : ""} — même présentation pour toutes, montants
            inchangés.
          </div>
        </div>
        <button onClick={onClose} className="text-muted hover:text-text" title="Fermer">
          <X size={16} />
        </button>
      </div>

      <label className="block space-y-1">
        <span className="text-[11px] text-muted">Nom sur la facture</span>
        <input
          type="text"
          value={issuer}
          onChange={(e) => setIssuer(e.target.value)}
          className="input w-full"
          placeholder="Émetteur (ex. Commentod) — vide = nom actuel"
        />
      </label>

      <label className="block space-y-1">
        <span className="text-[11px] text-muted">Description affichée sur la facture</span>
        <input
          type="text"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="input w-full"
          placeholder="Ex. Partenariat 1 mois — vide = description actuelle"
        />
      </label>

      <div className="space-y-1">
        <div className="text-[11px] text-muted">Mise en page — appliquée à toute la sélection</div>
        <div className="flex items-center gap-2">
          <span className="text-[12px] font-medium">{templateLabel(template)}</span>
          <button
            type="button"
            onClick={() => setTemplate(nextTemplate(template))}
            className="btn !py-1 !px-2 text-[12px] ml-auto"
          >
            <Shuffle size={12} /> Autre mise en page
          </button>
        </div>
      </div>

      <label className="flex items-center gap-2 text-[12px] text-muted cursor-pointer">
        <input type="checkbox" checked={noLogo} onChange={(e) => setNoLogo(e.target.checked)} />
        Aucun logo sur ces factures
      </label>

      {error && (
        <div className="text-[12px] text-err border border-err/40 bg-err/10 rounded-lg px-3 py-2">
          {error}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        <button onClick={onClose} className="btn" disabled={busy}>
          Annuler
        </button>
        <button onClick={() => void apply()} className="btn btn-primary" disabled={busy}>
          {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
          Appliquer aux {count}
        </button>
      </div>
    </Modal>
  );
}

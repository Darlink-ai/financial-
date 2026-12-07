"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Layers, Loader2, Shuffle, X } from "lucide-react";
import {
  isTemplate,
  nextTemplate,
  pickTemplate,
  templateLabel,
  type InvoiceTemplate,
} from "@/lib/invoice-templates";
import { Modal } from "@/components/admin/Modal";

/**
 * Édition d'une ligne **avant** validation : montant, description, logo.
 * Rien n'est créé à ce stade — les valeurs servent au prochain aperçu puis
 * à la création.
 */
export function EditPendingDialog({
  month,
  currency,
  rowNumber,
  label,
  siblingCount,
  onClose,
  onSaved,
}: {
  month: string;
  currency: string;
  rowNumber: number;
  label: string;
  /** Autres lignes en attente du même débiteur. */
  siblingCount: number;
  onClose: () => void;
  onSaved: (message: string, appliedTo?: number) => Promise<void>;
}) {
  const [loading, setLoading] = useState(true);
  const [amount, setAmount] = useState("");
  const [bankAmount, setBankAmount] = useState<number | null>(null);
  const [description, setDescription] = useState("");
  const [hasLogo, setHasLogo] = useState(false);
  const [issuer, setIssuer] = useState("");
  const [template, setTemplate] = useState<InvoiceTemplate>("classic");
  const [logo, setLogo] = useState<{ b64: string; mime: string; preview: string } | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [applyAmount, setApplyAmount] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const qs = new URLSearchParams({
          month,
          currency,
          row: String(rowNumber),
        });
        const res = await fetch(`/api/admin/a-creer/row?${qs}`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as {
          amount?: number;
          bankAmount?: number;
          description?: string;
          hasLogo?: boolean;
          issuerName?: string;
          template?: string;
          message?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(data.message ?? `Chargement impossible (HTTP ${res.status}).`);
        } else {
          setAmount(data.amount != null ? String(data.amount) : "");
          setBankAmount(data.bankAmount ?? null);
          setDescription(data.description ?? "");
          setHasLogo(data.hasLogo === true);
          setIssuer(data.issuerName ?? "");
          setTemplate(
            isTemplate(data.template) ? data.template : pickTemplate(`INV-${month}-${rowNumber}`),
          );
        }
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [month, currency, rowNumber]);

  async function pickLogo(file: File | null) {
    setError(null);
    if (!file) return;
    if (!/^image\/(png|jpe?g)$/i.test(file.type)) {
      setError("PNG ou JPEG attendu.");
      return;
    }
    if (file.size > 400 * 1024) {
      setError("Logo trop lourd (max 400 ko).");
      return;
    }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error("Lecture du fichier impossible."));
      fr.readAsDataURL(file);
    });
    const comma = dataUrl.indexOf(",");
    setLogo({ b64: dataUrl.slice(comma + 1), mime: file.type, preview: dataUrl });
    setRemoveLogo(false);
  }

  async function save(applyToDebtor = false) {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        month,
        currency,
        row: rowNumber,
        description,
        applyToDebtor,
        applyAmount,
        issuerName: issuer,
        template,
      };
      if (amount.trim() !== "") {
        const n = Number(amount.replace(",", "."));
        if (!Number.isFinite(n) || n <= 0) {
          setError("Montant invalide.");
          setBusy(false);
          return;
        }
        body.amount = n;
      }
      if (logo) body.logo = { b64: logo.b64, mime: logo.mime };
      else if (removeLogo) body.logo = null;

      const res = await fetch("/api/admin/a-creer/row-edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        message?: string;
        appliedTo?: number;
        aligned?: number;
      };
      if (!res.ok) {
        setError(payload.message ?? `Enregistrement impossible (HTTP ${res.status}).`);
        return;
      }
      const bits: string[] = [];
      if (applyToDebtor && siblingCount > 0) {
        bits.push(
          `${siblingCount} autre${siblingCount > 1 ? "s" : ""} ligne${siblingCount > 1 ? "s" : ""} mise${siblingCount > 1 ? "s" : ""} à jour`,
        );
      }
      if (applyToDebtor && (payload.aligned ?? 0) > 0) {
        bits.push(
          `${payload.aligned} brouillon${(payload.aligned ?? 0) > 1 ? "s" : ""} aligné${(payload.aligned ?? 0) > 1 ? "s" : ""}`,
        );
      }
      const extra = bits.length ? ` ${bits.join(", ")}.` : "";
      await onSaved(
        `Ligne #${rowNumber} mise à jour.${extra}`,
        applyToDebtor ? payload.appliedTo ?? 0 : 0,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={onClose} dismissable={!busy}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[14px] font-medium">Modifier avant validation</div>
          <div className="text-[11.5px] text-muted mt-0.5 truncate">
            #{rowNumber} · {label} · rien n’est encore créé
          </div>
        </div>
        <button onClick={onClose} className="text-muted hover:text-text" title="Fermer">
          <X size={16} />
        </button>
      </div>

      {loading ? (
        <div className="py-6 text-[13px] text-muted flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" /> Chargement…
        </div>
      ) : (
        <>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted">Montant ({currency})</span>
            <input
              type="text"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="input w-full"
              placeholder="0.00"
            />
            {bankAmount != null && (
              <span className="block text-[10.5px] text-muted leading-snug">
                Débit du relevé : {bankAmount.toFixed(2)} — arrondi au-dessus par défaut
                (centimes en 30/60/90). Saisis le prix réel si tu le connais : il fera foi.
              </span>
            )}
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] text-muted">Description affichée sur la facture</span>
            <input
              type="text"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="input w-full"
              placeholder="Usage — August 2026"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] text-muted">Nom sur la facture</span>
            <input
              type="text"
              value={issuer}
              onChange={(e) => setIssuer(e.target.value)}
              className="input w-full"
              placeholder="Nom de l’émetteur (ex. Commento)"
            />
            <span className="block text-[10.5px] text-muted leading-snug">
              Par défaut le libellé de la banque. À changer si le débit vient d’un
              intermédiaire (ex. « PIXEL LEAD » payé pour Commento) — le logo est
              recherché sur ce nom.
            </span>
          </label>

          <div className="space-y-1">
            <div className="text-[11px] text-muted">
              Mise en page — commune à toutes les factures de ce débiteur
            </div>
            <div className="flex items-center gap-2">
              <span className="text-[12px] font-medium">{templateLabel(template)}</span>
              <button
                type="button"
                onClick={() => setTemplate(nextTemplate(template))}
                className="btn !py-1 !px-2 text-[12px] ml-auto"
                title="Passer à une autre mise en page"
              >
                <Shuffle size={12} /> Autre mise en page
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-[11px] text-muted">Logo</div>
            <div className="flex items-center gap-3">
              <div className="w-14 h-14 rounded-lg border border-border bg-panel2 flex items-center justify-center overflow-hidden shrink-0">
                {logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={logo.preview} alt="logo" className="max-w-full max-h-full object-contain" />
                ) : (
                  <span className="text-[9px] text-muted text-center px-1 leading-tight">
                    {removeLogo || !hasLogo ? "aucun" : "logo actuel"}
                  </span>
                )}
              </div>
              <div className="flex-1 min-w-0 space-y-1.5">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg"
                  className="hidden"
                  onChange={(e) => void pickLogo(e.target.files?.[0] ?? null)}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="btn !py-1 !px-2 text-[12px]"
                >
                  Choisir une image
                </button>
                <div className="text-[10.5px] text-muted">PNG ou JPEG, 400 ko max.</div>
              </div>
            </div>
            {(hasLogo || logo) && (
              <label className="flex items-center gap-2 text-[12px] text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeLogo}
                  onChange={(e) => {
                    setRemoveLogo(e.target.checked);
                    if (e.target.checked) setLogo(null);
                  }}
                />
                Retirer le logo
              </label>
            )}
          </div>

          {error && (
            <div className="text-[12px] text-err border border-err/40 bg-err/10 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          {siblingCount > 0 && (
            <label className="flex items-center gap-2 text-[12px] text-muted cursor-pointer">
              <input
                type="checkbox"
                checked={applyAmount}
                onChange={(e) => setApplyAmount(e.target.checked)}
              />
              Inclure le montant{amount.trim() ? ` (${amount} ${currency})` : ""} dans
              l’application aux autres lignes
            </label>
          )}

          <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
            <button onClick={onClose} className="btn" disabled={busy}>
              Annuler
            </button>
            {siblingCount > 0 && (
              <button
                onClick={() => void save(true)}
                className="btn"
                disabled={busy}
                title="Enregistrer et appliquer à toutes les lignes en attente de ce débiteur"
              >
                <Layers size={13} />
                Appliquer aux {siblingCount} autre{siblingCount > 1 ? "s" : ""}
              </button>
            )}
            <button onClick={() => void save(false)} className="btn btn-primary" disabled={busy}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
              Enregistrer
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}

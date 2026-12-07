"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronDown, ExternalLink, Layers, Loader2, Pencil, RotateCcw, Send, Shuffle, Trash2, X } from "lucide-react";
import {
  isTemplate,
  nextTemplate,
  pickTemplate,
  templateLabel,
  type InvoiceTemplate,
} from "@/lib/invoice-templates";
import { Modal } from "@/components/admin/Modal";
import { BulkEditDialog, type BulkPatch } from "@/components/admin/BulkEditDialog";

const TH =
  "px-4 py-2.5 text-left text-[10px] uppercase tracking-wider text-muted font-medium whitespace-nowrap";
const TD = "px-4 py-3";

export type CreatedInvoice = {
  id: string;
  creditor: string | null;
  amount: number | null;
  currency: string | null;
  invoiceDate: string | null;
  accountCurrency: string;
  excelRowMatched: number | null;
  finalName: string | null;
  folderCode: string | null;
  drivePath: string | null;
  status: string;
  number: string | null;
  description: string | null;
  hasLogo: boolean;
  creditorKey: string | null;
  label: string | null;
  template: string | null;
};

function swissDate(iso: string | null): string {
  if (!iso) return "";
  const [y, m, d] = iso.split("-");
  if (!y || !m || !d) return iso;
  return `${d}.${m}.${y.slice(2)}`;
}

/** Description affichée : celle enregistrée, sinon celle générée par défaut.
 *  Les factures créées avant l'ajout des surcharges n'ont pas de description
 *  stockée — on affiche quand même celle du PDF. */
function effectiveDescription(r: {
  description: string | null;
  invoiceDate: string | null;
}): string {
  if (r.description && r.description.trim()) return r.description;
  if (!r.invoiceDate) return "Usage";
  const d = new Date(`${r.invoiceDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "Usage";
  const label = d.toLocaleDateString("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return `Usage — ${label}`;
}

function money(amount: number | null, currency: string | null): string {
  if (amount == null) return "";
  const n = new Intl.NumberFormat("fr-CH", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
  return `${n} ${currency ?? ""}`.trim();
}

/**
 * Factures déjà reconstituées. On peut y corriger le logo, la description
 * et le montant — le PDF et le fichier Drive sont régénérés à l'enregistrement.
 */
export function CreatedInvoices({
  rows,
  pendingByKey,
  onChanged,
}: {
  rows: CreatedInvoice[];
  /** Nombre de lignes encore à créer, par clé de débiteur. */
  pendingByKey: Map<string, number>;
  onChanged: (message: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState<CreatedInvoice | null>(null);
  // Replié par défaut : la liste peut compter des dizaines de lignes et
  // repousse la liste « À créer » hors de l'écran.
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [onlyDrafts, setOnlyDrafts] = useState(false);
  const autoOpened = useRef(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState<{ done: number; total: number } | null>(null);
  const [publishing, setPublishing] = useState<{ done: number; total: number } | null>(null);
  const [reverting, setReverting] = useState<{ done: number; total: number } | null>(null);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = rows;
    if (q) {
      list = list.filter((r) =>
        [r.number, r.creditor, r.label, r.description]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(q),
      );
    }
    if (onlyDrafts) list = list.filter((r) => r.status === "draft");
    return list;
  }, [rows, query, onlyDrafts]);

  const drafts = visible.filter((r) => r.status === "draft");
  const draftCount = rows.filter((r) => r.status === "draft").length;

  // Un brouillon n'est pas une facture validée : on ouvre le panneau pour
  // qu'il ne reste jamais caché sous un bandeau replié.
  useEffect(() => {
    if (!autoOpened.current && draftCount > 0) {
      autoOpened.current = true;
      setOpen(true);
    }
  }, [draftCount]);

  function toggleOne(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAllVisible() {
    setSelected((prev) => {
      const all = visible.every((r) => prev.has(r.id));
      if (all) return new Set();
      return new Set(visible.map((r) => r.id));
    });
  }

  async function publishIds(ids: string[]) {
    if (ids.length === 0) return;
    setPublishing({ done: 0, total: ids.length });
    let ok = 0;
    let failed = 0;
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10);
      try {
        const res = await fetch("/api/admin/a-creer/publish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          published?: number;
          failed?: number;
        };
        if (res.ok) {
          ok += body.published ?? 0;
          failed += body.failed ?? 0;
        } else {
          failed += chunk.length;
        }
      } catch {
        failed += chunk.length;
      }
      setPublishing({ done: Math.min(i + 10, ids.length), total: ids.length });
    }
    setPublishing(null);
    await onChanged(
      `${ok} facture${ok > 1 ? "s" : ""} envoyée${ok > 1 ? "s" : ""} sur Drive${failed ? `, ${failed} échec${failed > 1 ? "s" : ""}` : ""}.`,
    );
  }

  /** Applique nom / description / logo / design à toute la sélection. */
  async function applyBulk(patch: BulkPatch) {
    const ids = [...selected];
    setBulkEditOpen(false);
    if (ids.length === 0) return;
    setBulkProgress({ done: 0, total: ids.length });

    let ok = 0;
    let failed = 0;
    let drive = 0;
    let driveMiss = 0;
    for (let i = 0; i < ids.length; i += 8) {
      const chunk = ids.slice(i, i + 8);
      try {
        const res = await fetch("/api/admin/a-creer/created-edit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk, ...patch }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          updated?: number;
          failed?: number;
          driveUpdated?: number;
          driveSkipped?: number;
        };
        if (res.ok) {
          ok += body.updated ?? 0;
          failed += body.failed ?? 0;
          drive += body.driveUpdated ?? 0;
          driveMiss += body.driveSkipped ?? 0;
        } else {
          failed += chunk.length;
        }
      } catch {
        failed += chunk.length;
      }
      setBulkProgress({ done: Math.min(i + 8, ids.length), total: ids.length });
    }

    setBulkProgress(null);
    setSelected(new Set());
    const drivePart = drive > 0 ? `, ${drive} fichier${drive > 1 ? "s" : ""} Drive remplacé${drive > 1 ? "s" : ""}` : "";
    const missPart =
      driveMiss > 0 ? `, ${driveMiss} restée${driveMiss > 1 ? "s" : ""} sans Drive` : "";
    await onChanged(
      `${ok} facture${ok > 1 ? "s" : ""} mise${ok > 1 ? "s" : ""} à jour${drivePart}${missPart}` +
        (failed ? `, ${failed} échec${failed > 1 ? "s" : ""}` : "") +
        ".",
    );
  }

  /** Repasse la sélection en brouillon (retire le PDF de Drive). */
  async function revertSelected() {
    const ids = [...selected];
    if (ids.length === 0) return;
    setReverting({ done: 0, total: ids.length });
    let ok = 0;
    let drive = 0;
    let failed = 0;
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10);
      try {
        const res = await fetch("/api/admin/a-creer/unpublish", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          reverted?: number;
          driveDeleted?: number;
          failed?: number;
        };
        if (res.ok) {
          ok += body.reverted ?? 0;
          drive += body.driveDeleted ?? 0;
          failed += body.failed ?? 0;
        } else {
          failed += chunk.length;
        }
      } catch {
        failed += chunk.length;
      }
      setReverting({ done: Math.min(i + 10, ids.length), total: ids.length });
    }
    setReverting(null);
    setSelected(new Set());
    const parts = [`${ok} repassée${ok > 1 ? "s" : ""} en brouillon`];
    if (drive > 0) parts.push(`${drive} retirée${drive > 1 ? "s" : ""} de Drive`);
    if (failed > 0) parts.push(`${failed} échec${failed > 1 ? "s" : ""}`);
    await onChanged(`${parts.join(", ")}. Ouvre-les, corrige, puis renvoie.`);
  }

  async function removeSelected() {
    setConfirmDelete(false);
    const ids = [...selected];
    if (ids.length === 0) return;
    setDeleting({ done: 0, total: ids.length });

    let deleted = 0;
    let drive = 0;
    let failed = 0;
    for (let i = 0; i < ids.length; i += 10) {
      const chunk = ids.slice(i, i + 10);
      try {
        const res = await fetch("/api/admin/a-creer/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          deleted?: number;
          driveDeleted?: number;
          failed?: number;
        };
        if (res.ok) {
          deleted += body.deleted ?? 0;
          drive += body.driveDeleted ?? 0;
          failed += body.failed ?? 0;
        } else {
          failed += chunk.length;
        }
      } catch {
        failed += chunk.length;
      }
      setDeleting({ done: Math.min(i + 10, ids.length), total: ids.length });
    }

    setDeleting(null);
    setSelected(new Set());
    const parts = [`${deleted} facture${deleted > 1 ? "s" : ""} supprimée${deleted > 1 ? "s" : ""}`];
    if (drive > 0) parts.push(`${drive} retirée${drive > 1 ? "s" : ""} de Drive`);
    if (failed > 0) parts.push(`${failed} échec${failed > 1 ? "s" : ""}`);
    await onChanged(`${parts.join(", ")}. Les lignes sont revenues dans « À créer ».`);
  }

  return (
    <section className="card overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full px-5 py-3 border-b border-border flex items-center gap-2 text-left hover:bg-panel2/40 transition-colors"
        title={open ? "Replier la liste" : "Déplier la liste"}
      >
        <ChevronDown
          size={14}
          className={
            "text-muted shrink-0 transition-transform " + (open ? "" : "-rotate-90")
          }
        />
        <Check size={16} className="text-ok" />
        <div className="text-[13px] font-medium">Factures créées</div>
        <span className="text-[11px] text-muted ml-2">
          {rows.length} facture{rows.length > 1 ? "s" : ""}
          {draftCount > 0 && (
            <span className="text-warn font-medium">
              {" "}· {draftCount} brouillon{draftCount > 1 ? "s" : ""}
            </span>
          )}
        </span>
        <span className="text-[11px] text-muted ml-auto">
          {open ? "Replier" : "Déplier"} — logo, description et montant modifiables
        </span>
      </button>

      {open && rows.length > 0 && (
        <div className="px-5 py-2 border-b border-border">
          <div className="flex items-center gap-2 flex-wrap">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="input flex-1 min-w-[240px] max-w-sm !py-1 !px-2 text-[12.5px]"
              placeholder="Rechercher (n°, débiteur, libellé, description…)"
            />
            <button
              onClick={() => setOnlyDrafts((v) => !v)}
              className={
                "btn !py-1 !px-2 text-[12px] " + (onlyDrafts ? "!border-warn/50 !text-warn" : "")
              }
              title="N'afficher que les brouillons"
            >
              Brouillons ({rows.filter((r) => r.status === "draft").length})
            </button>
          </div>
        </div>
      )}

      {bulkProgress && (
        <div className="px-5 py-2 border-b border-border flex items-center gap-3 bg-accent/5">
          <Loader2 size={14} className="animate-spin text-accent" />
          <span className="text-[12.5px]">
            Mise à jour — {bulkProgress.done} / {bulkProgress.total}
          </span>
        </div>
      )}

      {bulkEditOpen && selected.size > 0 && (
        <BulkEditDialog
          count={selected.size}
          seed={[...selected][0] ?? "bulk"}
          title="Modifier la sélection"
          onClose={() => setBulkEditOpen(false)}
          onSubmit={applyBulk}
        />
      )}

      {open && (publishing || reverting || drafts.length > 0) && (
        <div className="px-5 py-2 border-b border-border flex items-center gap-3 flex-wrap bg-accent/5">
          {reverting ? (
            <>
              <Loader2 size={14} className="animate-spin text-warn" />
              <span className="text-[12.5px]">
                Retour en brouillon — {reverting.done} / {reverting.total}
              </span>
            </>
          ) : publishing ? (
            <>
              <Loader2 size={14} className="animate-spin text-accent" />
              <span className="text-[12.5px]">
                Envoi sur Drive — {publishing.done} / {publishing.total}
              </span>
            </>
          ) : (
            <>
              <span className="text-[12.5px]">
                {drafts.length} brouillon{drafts.length > 1 ? "s" : ""} à relire — rien
                n’est encore sur Drive.
              </span>
              <button
                onClick={() => void publishIds(drafts.map((r) => r.id))}
                className="btn btn-primary !py-1 !px-2 text-[12px] ml-auto"
              >
                <Send size={12} /> Envoyer les {drafts.length}
              </button>
            </>
          )}
        </div>
      )}

      {open && (deleting || selected.size > 0) && (
        <div className="px-5 py-2 border-b border-border flex items-center gap-3 flex-wrap bg-err/5">
          {deleting ? (
            <>
              <Loader2 size={14} className="animate-spin text-err" />
              <span className="text-[12.5px]">
                Suppression en cours — {deleting.done} / {deleting.total}
              </span>
            </>
          ) : (
            <>
              <span className="text-[12.5px]">
                {selected.size} facture{selected.size > 1 ? "s" : ""} sélectionnée
                {selected.size > 1 ? "s" : ""}
              </span>
              <button
                onClick={() => setSelected(new Set())}
                className="btn !py-1 !px-2 text-[12px]"
              >
                Désélectionner
              </button>
              <button
                onClick={() => setBulkEditOpen(true)}
                className="btn !py-1 !px-2 text-[12px] ml-auto"
                title="Même nom, même description, même logo et même design pour toute la sélection"
              >
                <Pencil size={12} /> Modifier la sélection
              </button>
              <button
                onClick={() => void revertSelected()}
                className="btn !py-1 !px-2 text-[12px]"
                title="Retirer de Drive et remettre en brouillon, sans rien perdre"
              >
                <RotateCcw size={12} /> Repasser en brouillon ({selected.size})
              </button>
              <button
                onClick={() => setConfirmDelete(true)}
                className="btn !py-1 !px-2 text-[12px] !text-err !border-err/40"
              >
                <Trash2 size={12} /> Supprimer
              </button>
            </>
          )}
        </div>
      )}

      {confirmDelete && (
        <Modal onClose={() => setConfirmDelete(false)} maxWidth="max-w-md">
          <div className="text-[14px] font-medium">
            Supprimer {selected.size} facture{selected.size > 1 ? "s" : ""} ?
          </div>
          <p className="text-[12.5px] text-muted leading-relaxed">
            Le PDF est retiré du Drive et la facture est supprimée. Les lignes du relevé
            reviennent dans « À créer » — tu pourras les revoir avant de les recréer.
          </p>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button onClick={() => setConfirmDelete(false)} className="btn">
              Annuler
            </button>
            <button onClick={() => void removeSelected()} className="btn btn-primary">
              <Trash2 size={13} /> Supprimer
            </button>
          </div>
        </Modal>
      )}

      {!open ? null : rows.length === 0 ? (
        <div className="px-5 py-8 text-center text-muted text-[12px] italic">
          Aucune facture créée pour l’instant.
        </div>
      ) : (
        <div className="max-h-[60vh] overflow-y-auto">
        <table className="w-full text-[13px] border-collapse">
          <thead className="border-b border-border">
            <tr>
              <th className={`${TH} w-10`}>
                <input
                  type="checkbox"
                  className="cursor-pointer"
                  checked={visible.length > 0 && visible.every((r) => selected.has(r.id))}
                  onChange={toggleAllVisible}
                  title="Tout sélectionner"
                  aria-label="Tout sélectionner"
                />
              </th>
              <th className={`${TH} w-40`}>N°</th>
              <th className={`${TH} w-28`}>Date</th>
              <th className={TH}>Débiteur</th>
              <th className={TH}>Description</th>
              <th className={`${TH} text-right w-36`}>Montant</th>
              <th className={`${TH} w-[190px]`}></th>
            </tr>
          </thead>
          <tbody>
            {visible.map((r) => (
              <tr key={r.id} className="border-b border-border/40 last:border-b-0 hover:bg-panel2">
                <td className={`${TD} pr-0`}>
                  <input
                    type="checkbox"
                    className="cursor-pointer"
                    checked={selected.has(r.id)}
                    onChange={() => toggleOne(r.id)}
                    aria-label={`Sélectionner ${r.number ?? r.id}`}
                  />
                </td>
                <td className={`${TD} text-muted font-mono text-[12px]`}>{r.number ?? "—"}</td>
                <td className={`${TD} tabular-nums whitespace-nowrap`}>
                  {swissDate(r.invoiceDate)}
                </td>
                <td className={`${TD} max-w-[240px]`}>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="min-w-0">
                      <span className="block truncate" title={r.creditor ?? undefined}>
                        {r.creditor ?? "—"}
                      </span>
                      {r.label && r.label !== r.creditor && (
                        <span className="block truncate text-[10.5px] text-muted" title={r.label}>
                          relevé : {r.label}
                        </span>
                      )}
                    </span>
                    {!r.hasLogo && (
                      <span
                        className="text-[9px] text-muted border border-border rounded px-1 py-0.5 shrink-0"
                        title="Aucun logo sur cette facture"
                      >
                        sans logo
                      </span>
                    )}
                    {!r.drivePath && (
                      <span title="Pas sur Drive">
                        <AlertTriangle size={11} className="text-warn shrink-0" />
                      </span>
                    )}
                  </div>
                </td>
                <td
                  className={`${TD} max-w-[320px] truncate`}
                  title={effectiveDescription(r)}
                >
                  {effectiveDescription(r)}
                </td>
                <td className={`${TD} text-right tabular-nums whitespace-nowrap font-medium`}>
                  {money(r.amount, r.currency)}
                </td>
                <td className={`${TD} text-right`}>
                  <div className="flex items-center justify-end gap-1.5">
                    <button
                      onClick={() =>
                        window.open(`/api/invoices/${r.id}/pdf?v=${Date.now()}`, "_blank")
                      }
                      className="btn !py-1 !px-2 text-[12px]"
                      title="Ouvrir le PDF"
                    >
                      <ExternalLink size={12} /> PDF
                    </button>
                    <button
                      onClick={() => setEditing(r)}
                      className="btn !py-1 !px-2 text-[12px]"
                      title="Modifier le logo, la description ou le montant"
                    >
                      <Pencil size={12} /> Modifier
                    </button>
                    {r.status === "draft" && (
                      <button
                        onClick={() => void publishIds([r.id])}
                        className="btn btn-primary !py-1 !px-2 text-[12px]"
                        title="Envoyer sur Drive et rapprocher du relevé"
                      >
                        <Send size={12} /> Envoyer
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}

      {editing && (
        <EditDialog
          invoice={editing}
          pendingCount={editing.creditorKey ? pendingByKey.get(editing.creditorKey) ?? 0 : 0}
          siblingCount={
            editing.creditorKey
              ? rows.filter(
                  (r) => r.id !== editing.id && r.creditorKey === editing.creditorKey,
                ).length
              : 0
          }
          onClose={() => setEditing(null)}
          onSaved={async (message) => {
            setEditing(null);
            await onChanged(message);
          }}
        />
      )}
    </section>
  );
}

function EditDialog({
  invoice,
  pendingCount,
  siblingCount,
  onClose,
  onSaved,
}: {
  invoice: CreatedInvoice;
  pendingCount: number;
  /** Autres factures déjà créées pour le même débiteur. */
  siblingCount: number;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
}) {
  const [amount, setAmount] = useState(invoice.amount != null ? String(invoice.amount) : "");
  const [issuer, setIssuer] = useState(invoice.creditor ?? "");
  const [description, setDescription] = useState(effectiveDescription(invoice));
  const [logo, setLogo] = useState<{ b64: string; mime: string; preview: string } | null>(null);
  const [removeLogo, setRemoveLogo] = useState(false);
  const [saveAsDefault, setSaveAsDefault] = useState(pendingCount > 0);
  const [applyAmountOnExisting, setApplyAmountOnExisting] = useState(false);
  const [template, setTemplate] = useState<InvoiceTemplate>(
    isTemplate(invoice.template) ? invoice.template : pickTemplate(invoice.number ?? invoice.id),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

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

  async function save(applyAll = false) {
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = {
        id: invoice.id,
        // Appliquer aux autres implique de mémoriser le modèle.
        saveAsDefault: applyAll ? true : saveAsDefault,
        applyToExisting: applyAll,
        applyAmount: applyAll ? applyAmountOnExisting : false,
        template,
      };
      body.description = description;
      // On n'envoie le nom que s'il a réellement changé : sinon il écraserait
      // le modèle du débiteur avec le nom actuel (ex. « PayPal »).
      if (issuer.trim() && issuer.trim() !== (invoice.creditor ?? "")) {
        body.issuerName = issuer.trim();
      }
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

      const res = await fetch("/api/admin/a-creer/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        message?: string;
        number?: string;
        uploadedToDrive?: boolean;
        uploadReason?: string;
        appliedToExisting?: number;
        applyFailed?: number;
        applyCapped?: boolean;
      };
      if (!res.ok) {
        setError(payload.message ?? `Enregistrement impossible (HTTP ${res.status}).`);
        return;
      }
      const where = payload.uploadedToDrive
        ? "PDF et Drive mis à jour"
        : `PDF mis à jour, Drive inchangé${payload.uploadReason ? ` (${payload.uploadReason})` : ""}`;
      const others = payload.appliedToExisting
        ? ` ${payload.appliedToExisting} autre${payload.appliedToExisting > 1 ? "s" : ""} facture${payload.appliedToExisting > 1 ? "s" : ""} du même débiteur régénérée${payload.appliedToExisting > 1 ? "s" : ""}.`
        : "";
      const fails = payload.applyFailed
        ? ` ${payload.applyFailed} ont échoué.`
        : "";
      const capped = payload.applyCapped
        ? " Limite de 40 factures atteinte — relance pour finir."
        : "";
      await onSaved(
        `Facture ${payload.number ?? invoice.id} modifiée — ${where}.${others}${fails}${capped}`,
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const creditor = invoice.creditor ?? invoice.label ?? "ce débiteur";

  return (
    <Modal onClose={onClose} dismissable={!busy}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[14px] font-medium">Modifier la facture</div>
            <div className="text-[11.5px] text-muted mt-0.5 truncate">
              {invoice.number} · {creditor}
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
            placeholder="Nom de l’émetteur"
          />
          <span className="block text-[10.5px] text-muted leading-snug">
            Le PDF et le fichier Drive sont renommés si tu changes ce nom.
          </span>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] text-muted">Montant ({invoice.currency ?? "—"})</span>
          <input
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="input w-full"
            placeholder="0.00"
          />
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
              title="Passer à une autre mise en page — le PDF sera régénéré à l'enregistrement"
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
                  {removeLogo || !invoice.hasLogo ? "aucun" : "logo actuel"}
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
          {(invoice.hasLogo || logo) && (
            <label className="flex items-center gap-2 text-[12px] text-muted cursor-pointer">
              <input
                type="checkbox"
                checked={removeLogo}
                onChange={(e) => {
                  setRemoveLogo(e.target.checked);
                  if (e.target.checked) setLogo(null);
                }}
              />
              Retirer le logo de cette facture
            </label>
          )}
        </div>

        <label className="flex items-start gap-2 cursor-pointer rounded-lg border border-border bg-panel2/50 p-3">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={saveAsDefault}
            onChange={(e) => setSaveAsDefault(e.target.checked)}
          />
          <span className="text-[12px] leading-snug">
            <span className="font-medium">Reprendre pour {creditor}</span>
            <span className="block text-muted text-[11.5px] mt-0.5">
              Le logo et la description seront appliqués par défaut aux prochaines lignes
              de ce débiteur
              {pendingCount > 0
                ? ` — ${pendingCount} ligne${pendingCount > 1 ? "s" : ""} déjà en attente dans la liste.`
                : "."}
              {" "}Le montant n’est jamais repris.
            </span>
          </span>
        </label>

        {error && (
          <div className="text-[12px] text-err border border-err/40 bg-err/10 rounded-lg px-3 py-2">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1 flex-wrap">
          <button onClick={onClose} className="btn" disabled={busy}>
            Annuler
          </button>
          {siblingCount > 0 && (
            <label className="flex items-center gap-2 text-[12px] text-muted cursor-pointer mr-auto">
              <input
                type="checkbox"
                checked={applyAmountOnExisting}
                onChange={(e) => setApplyAmountOnExisting(e.target.checked)}
              />
              Inclure le montant
            </label>
          )}
          {siblingCount > 0 && (
            <button
              onClick={() => void save(true)}
              className="btn"
              disabled={busy}
              title="Enregistrer cette facture et régénérer les autres factures du même débiteur"
            >
              <Layers size={13} />
              Appliquer aux {siblingCount} autre{siblingCount > 1 ? "s" : ""}
            </button>
          )}
          <button onClick={() => void save()} className="btn btn-primary" disabled={busy}>
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            Enregistrer
          </button>
        </div>
    </Modal>
  );
}

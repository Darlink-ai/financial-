"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, ExternalLink, FileText, Loader2, Pencil, PlusCircle, Search } from "lucide-react";
import { RowTasksTable, type Enriched } from "@/components/RowTasksTable";
import { CreatedInvoices, type CreatedInvoice } from "@/components/admin/CreatedInvoices";
import { EditPendingDialog } from "@/components/admin/EditPendingDialog";
import { Modal } from "@/components/admin/Modal";
import { AuditDialog } from "@/components/admin/AuditDialog";
import { BulkEditDialog } from "@/components/admin/BulkEditDialog";
import { effectiveAmount } from "@/lib/amounts";
import { familyKey } from "@/lib/creditor-key";

type Created = {
  id: string;
  number: string;
  creditor: string;
  folderCode: string;
  folderLabel: string;
  uploadedToDrive: boolean;
  drivePath: string | null;
  uploadReason?: string;
  alreadyExists?: boolean;
};

const keyOf = (r: Enriched) => `${r.month}|${r.accountCurrency}|${r.rowNumber}`;

/**
 * Liste des lignes de relevé « À créer » + génération de la facture.
 *
 * Deux temps, volontairement :
 *   1. « Créer » génère un PDF d'aperçu (rien en base) et l'ouvre.
 *   2. « Valider » crée la facture pour de vrai : PDF + Drive + matched.
 */
export function AdminClient() {
  const [items, setItems] = useState<Enriched[] | null>(null);
  const [created, setCreated] = useState<CreatedInvoice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [editingRow, setEditingRow] = useState<Enriched | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [auditOpen, setAuditOpen] = useState(false);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);

  async function reload() {
    try {
      const res = await fetch("/api/admin/a-creer", { cache: "no-store" });
      if (res.status === 401) {
        setError("Accès réservé. Reconnecte-toi avec le compte admin.");
        setItems([]);
        return;
      }
      if (!res.ok) {
        setError(`Chargement impossible (HTTP ${res.status}).`);
        setItems([]);
        return;
      }
      const payload = (await res.json()) as {
        items: Enriched[];
        created?: CreatedInvoice[];
      };
      setItems(payload.items);
      setCreated(payload.created ?? []);
    } catch (e) {
      setError((e as Error).message);
      setItems([]);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  // Combien de lignes restent à créer pour chaque débiteur — sert au
  // dialogue d'édition (« 11 autres lignes en attente »).
  const pendingByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of items ?? []) {
      if (!it.creditorKey) continue;
      map.set(it.creditorKey, (map.get(it.creditorKey) ?? 0) + 1);
    }
    return map;
  }, [items]);

  const selectedRows = (items ?? []).filter((r) => selected.has(keyOf(r)));

  function toggleRow(r: Enriched) {
    setSelected((prev) => {
      const next = new Set(prev);
      const k = keyOf(r);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return next;
    });
  }

  function toggleAll(selectAll: boolean) {
    setSelected(selectAll ? new Set((items ?? []).map(keyOf)) : new Set());
  }

  /**
   * Crée toutes les lignes sélectionnées d'un coup : PDF, classement, Drive,
   * rapprochement — sans ouvrir d'aperçu. Séquentiel pour ne pas saturer
   * Drive, et pour qu'un échec n'arrête pas les suivantes.
   */
  async function createSelected() {
    setConfirmBulk(false);
    const list = selectedRows;
    if (list.length === 0 || bulk) return;

    setBulk({ done: 0, total: list.length });
    setError(null);
    setNotice(null);

    let ok = 0;
    let drive = 0;
    let failed = 0;
    const failures: string[] = [];

    for (let i = 0; i < list.length; i++) {
      setBulk({ done: i, total: list.length });
      const r = list[i];
      try {
        const res = await fetch("/api/admin/a-creer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            month: r.month,
            currency: r.accountCurrency,
            row: r.rowNumber,
          }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          uploadedToDrive?: boolean;
          message?: string;
        };
        if (!res.ok) {
          failed++;
          failures.push(`#${r.rowNumber} ${body.message ?? `HTTP ${res.status}`}`);
          continue;
        }
        ok++;
        if (body.uploadedToDrive) drive++;
      } catch (e) {
        failed++;
        failures.push(`#${r.rowNumber} ${(e as Error).message}`);
      }
    }

    setBulk(null);
    setSelected(new Set());
    setPreviews({});
    await reload();
    const parts = [`${ok} brouillon${ok > 1 ? "s" : ""} préparé${ok > 1 ? "s" : ""}`];
    if (drive > 0) parts.push(`${drive} envoyée${drive > 1 ? "s" : ""} sur Drive`);
    if (failed > 0) parts.push(`${failed} échec${failed > 1 ? "s" : ""}`);
    const detail = failures.length ? ` — ${failures.slice(0, 3).join(" · ")}` : "";
    setNotice(`${parts.join(", ")}. Ouvre-les puis valide quand c’est bon.${detail}`);
  }

  /** Génère l'aperçu dans un nouvel onglet, sans rien écrire en base. */
  async function generate(r: Enriched) {
    const key = keyOf(r);
    if (busy) return;
    setBusy(key);
    setError(null);
    setNotice(null);
    // Onglet ouvert tout de suite (sinon le bloqueur de pop-up le tue).
    const tab = window.open("", "_blank");
    try {
      const qs = new URLSearchParams({
        month: r.month,
        currency: r.accountCurrency,
        row: String(r.rowNumber),
      });
      const res = await fetch(`/api/admin/a-creer/preview?${qs}`, { cache: "no-store" });
      if (!res.ok) {
        tab?.close();
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        setError(body.message ?? `Génération impossible (HTTP ${res.status}).`);
        return;
      }
      const href = URL.createObjectURL(await res.blob());
      setPreviews((prev) => ({ ...prev, [key]: href }));
      if (tab) tab.location.href = href;
      else window.open(href, "_blank");
      setNotice("Aperçu généré — rien n'est encore enregistré. Vérifie le PDF puis valide.");
    } catch (e) {
      tab?.close();
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  /** Valide : crée la facture, l'envoie sur Drive, la passe en matched. */
  async function validate(r: Enriched) {
    const key = keyOf(r);
    if (busy) return;
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/a-creer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          month: r.month,
          currency: r.accountCurrency,
          row: r.rowNumber,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as Created & { message?: string };
      if (!res.ok) {
        setError(body.message ?? `Création impossible (HTTP ${res.status}).`);
        return;
      }
      const where = body.uploadedToDrive
        ? "envoyée sur Drive"
        : `pas envoyée sur Drive${body.uploadReason ? ` (${body.uploadReason})` : ""}`;
      setNotice(
        `Facture ${body.number} créée pour ${body.creditor} — ${where}. ` +
          `Classement : ${body.folderCode} ${body.folderLabel}.`,
      );
      setPreviews((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="px-8 py-6 space-y-6 max-w-[1200px]">
      <div className="flex items-center gap-3">
      <div className="card !rounded-full px-4 py-2 flex items-center gap-2 max-w-md flex-1 transition-shadow focus-within:!border-accent focus-within:ring-[3px] focus-within:ring-accent/15">
        <Search size={14} className="text-muted shrink-0" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Rechercher une ligne (nom, montant, date…)"
          className="flex-1 min-w-0 bg-transparent !outline-none text-[13px] placeholder:text-muted"
          aria-label="Rechercher dans les factures à créer"
        />
        {query && (
          <button
            onClick={() => setQuery("")}
            className="text-[11px] text-muted hover:text-text px-1"
            title="Vider la recherche"
          >
            ✕
          </button>
        )}
      </div>
      <button
        onClick={() => setAuditOpen(true)}
        className="btn shrink-0"
        title="Vérifier les lignes de relevé sans facture ni tâche"
      >
        Contrôle des lignes
      </button>
      </div>

      {auditOpen && <AuditDialog onClose={() => setAuditOpen(false)} />}

      {bulkEditOpen && selectedRows.length > 0 && (
        <BulkEditDialog
          count={selectedRows.length}
          seed={selectedRows[0]?.creditorKey ?? selectedRows[0]?.label ?? "bulk"}
          title="Modifier la sélection"
          onClose={() => setBulkEditOpen(false)}
          onSubmit={async (patch) => {
            const body: Record<string, unknown> = {
              items: selectedRows.map((r) => ({
                month: r.month,
                currency: r.accountCurrency,
                row: r.rowNumber,
              })),
              template: patch.template,
            };
            if (patch.issuerName) body.issuerName = patch.issuerName;
            if (patch.description) body.description = patch.description;
            if (patch.noLogo) body.logo = null;

            const res = await fetch("/api/admin/a-creer/rows-edit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
            const payload = (await res.json().catch(() => ({}))) as {
              message?: string;
              updated?: number;
              failed?: number;
            };
            if (!res.ok) {
              throw new Error(payload.message ?? `Application impossible (HTTP ${res.status}).`);
            }
            setBulkEditOpen(false);
            setPreviews({});
            setError(null);
            await reload();
            const total = payload.updated ?? selectedRows.length;
            const failed = payload.failed ?? 0;
            setNotice(
              `${total} ligne${total > 1 ? "s" : ""} mise${total > 1 ? "s" : ""} à jour` +
                (failed ? `, ${failed} échec${failed > 1 ? "s" : ""}` : "") +
                ".",
            );
          }}
        />
      )}

      {error && (
        <div className="card border-err/40 bg-err/10 px-4 py-3 text-[12.5px] text-err">
          {error}
        </div>
      )}
      {notice && (
        <div className="card border-ok/40 bg-ok/10 px-4 py-3 text-[12.5px] text-ok flex items-start gap-2">
          <Check size={14} className="shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}

      {editingRow && (
        <EditPendingDialog
          month={editingRow.month}
          currency={editingRow.accountCurrency}
          rowNumber={editingRow.rowNumber}
          label={editingRow.label}
          siblingCount={
            (items ?? []).filter(
              (x) =>
                familyKey(x.label || "") === familyKey(editingRow.label || "") &&
                familyKey(editingRow.label || "") !== "" &&
                !(
                  x.month === editingRow.month &&
                  x.accountCurrency === editingRow.accountCurrency &&
                  x.rowNumber === editingRow.rowNumber
                ),
            ).length
          }
          onClose={() => setEditingRow(null)}
          onSaved={async (message, appliedTo = 0) => {
            const row = editingRow;
            setEditingRow(null);
            setError(null);
            if (!row) return;
            const key = keyOf(row);
            const hadPreview = !!previews[key] && appliedTo === 0;
            // Un aperçu en mémoire devient périmé dès qu'une valeur change.
            // Si l'édition a touché d'autres lignes, on jette tous les aperçus.
            setPreviews((prev) => {
              if (appliedTo > 0) return {};
              const next = { ...prev };
              delete next[key];
              return next;
            });
            // Recharge la liste : la colonne « Montant affiché » doit
            // refléter la surcharge qu'on vient d'enregistrer.
            await reload();
            if (hadPreview) await generate(row);
            setNotice(message);
          }}
        />
      )}

      {items !== null && (
        <CreatedInvoices
          rows={created}
          pendingByKey={pendingByKey}
          onChanged={async (message) => {
            setNotice(message);
            setError(null);
            await reload();
          }}
        />
      )}

      {(selectedRows.length > 0 || bulk) && (
        <div className="card px-4 py-3 flex items-center gap-3 flex-wrap">
          {bulk ? (
            <>
              <Loader2 size={14} className="animate-spin text-accent" />
              <span className="text-[13px]">
                Création en cours — {bulk.done} / {bulk.total}
              </span>
              <span className="text-[11.5px] text-muted ml-auto">
                Ne ferme pas cet onglet.
              </span>
            </>
          ) : (
            <>
              <span className="text-[13px]">
                {selectedRows.length} ligne{selectedRows.length > 1 ? "s" : ""} sélectionnée
                {selectedRows.length > 1 ? "s" : ""}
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
                title="Appliquer le même nom, la même description et le même design à toute la sélection"
              >
                <Pencil size={12} /> Modifier la sélection
              </button>
              <button
                onClick={() => setConfirmBulk(true)}
                className="btn btn-primary !py-1 !px-2 text-[12px]"
              >
                <Check size={12} /> Préparer tous ({selectedRows.length})
              </button>
            </>
          )}
        </div>
      )}

      {confirmBulk && (
        <Modal onClose={() => setConfirmBulk(false)} maxWidth="max-w-md">
          <div className="text-[14px] font-medium">
            Préparer {selectedRows.length} brouillon{selectedRows.length > 1 ? "s" : ""} ?
          </div>
          <p className="text-[12.5px] text-muted leading-relaxed">
            Chaque ligne devient une facture en brouillon : PDF généré et classé, mais
            <strong> rien n’est envoyé sur Drive</strong>. Tu les ouvres, tu demandes tes
            modifs, puis tu les valides une par une — ou d’un coup.
          </p>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button onClick={() => setConfirmBulk(false)} className="btn">
              Annuler
            </button>
            <button onClick={() => void createSelected()} className="btn btn-primary">
              <Check size={13} /> Préparer les {selectedRows.length}
            </button>
          </div>
        </Modal>
      )}

      {created.some((r) => r.status === "draft") && (
        <div className="card border-warn/40 bg-warn/10 px-4 py-3 text-[12.5px] flex items-start gap-2">
          <AlertTriangle size={14} className="shrink-0 mt-0.5 text-warn" />
          <span>
            {created.filter((r) => r.status === "draft").length} brouillon
            {created.filter((r) => r.status === "draft").length > 1 ? "s" : ""} à relire —
            ils sont dans « Factures créées » ci-dessus (rien n’est sur Drive tant qu’ils ne
            sont pas envoyés).
          </span>
        </div>
      )}

      {items === null ? (
        <div className="px-1 py-10 text-muted text-[13px] flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" /> Chargement…
        </div>
      ) : (
        <RowTasksTable
          title="À créer"
          subtitle="Lignes du relevé sans facture — génère le justificatif."
          icon={<PlusCircle size={16} className="text-sky-400" />}
          items={items}
          query={query}
          emptyLabel="Aucune facture à créer pour l’instant."
          selectable={{
            selected,
            keyOf,
            onToggle: toggleRow,
            onToggleAll: toggleAll,
          }}
          // Montant réellement imprimé : la surcharge si elle existe, sinon
          // le débit du relevé. Le tableau le met en évidence quand il diffère.
          displayAmount={(r) => effectiveAmount(r.amount, r.selfInvoice?.amount)}
          renderRowActions={(r) => {
            const key = keyOf(r);
            const href = previews[key];
            if (bulk) {
              return <span className="text-[12px] text-muted">…</span>;
            }
            // Brouillon déjà généré : la ligne revient dans « À créer » pour
            // qu'on puisse l'ouvrir, la corriger et la valider.
            if (r.draftId) {
              return (
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    onClick={() =>
                      window.open(`/api/invoices/${r.draftId}/pdf?v=${Date.now()}`, "_blank")
                    }
                    className="btn !py-1 !px-2 text-[12px]"
                    title="Ouvrir le brouillon"
                  >
                    <FileText size={12} /> PDF
                  </button>
                  <button
                    onClick={() => setEditingRow(r)}
                    className="btn !py-1 !px-2 text-[12px]"
                    title="Corriger le brouillon"
                  >
                    <Pencil size={12} /> Modifier
                  </button>
                  <button
                    onClick={async () => {
                      setBusy(key);
                      try {
                        const res = await fetch("/api/admin/a-creer/publish", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({ ids: [r.draftId] }),
                        });
                        if (res.ok) {
                          setPreviews({});
                          await reload();
                          setNotice("Brouillon envoyé sur Drive.");
                        } else {
                          setError("Envoi impossible.");
                        }
                      } finally {
                        setBusy(null);
                      }
                    }}
                    className="btn btn-primary !py-1 !px-2 text-[12px]"
                    title="Envoyer sur Drive et rapprocher"
                  >
                    <Check size={12} /> Valider
                  </button>
                </div>
              );
            }
            if (busy === key) {
              return (
                <span className="inline-flex items-center gap-1.5 text-[12px] text-muted">
                  <Loader2 size={12} className="animate-spin" /> …
                </span>
              );
            }
            return (
              <div className="flex items-center justify-end gap-1.5">
                {href ? (
                  <>
                    <button
                      onClick={() => window.open(href, "_blank")}
                      className="btn !py-1 !px-2 text-[12px]"
                      title="Ouvrir l'aperçu PDF"
                    >
                      <FileText size={12} /> PDF
                    </button>
                    <button
                      onClick={() => setEditingRow(r)}
                      className="btn !py-1 !px-2 text-[12px]"
                      title="Modifier le montant, la description ou le logo avant validation"
                    >
                      <Pencil size={12} /> Modifier
                    </button>
                    <button
                      onClick={() => void validate(r)}
                      className="btn btn-primary !py-1 !px-2 text-[12px]"
                      title="Créer la facture (Drive + rapprochement)"
                    >
                      <Check size={12} /> Valider
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      onClick={() => setEditingRow(r)}
                      className="btn !py-1 !px-2 text-[12px]"
                      title="Modifier le montant, la description ou le logo avant de générer"
                    >
                      <Pencil size={12} /> Modifier
                    </button>
                    <button
                      onClick={() => void generate(r)}
                      className="btn btn-primary !py-1 !px-2 text-[12px]"
                      title="Générer l'aperçu de la facture"
                    >
                      <ExternalLink size={12} /> Créer
                    </button>
                  </>
                )}
              </div>
            );
          }}
        />
      )}

    </div>
  );
}

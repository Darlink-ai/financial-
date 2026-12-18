"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckCircle2, Eye, Loader2, RotateCcw, Check, AlertCircle } from "lucide-react";
import { formatAmount, formatSwissDate } from "@/lib/format";
import { cn } from "@/lib/cn";
import type { RenamedInvoice } from "@/lib/db";

const MONTHS_FR = [
  "janvier", "février", "mars", "avril", "mai", "juin",
  "juillet", "août", "septembre", "octobre", "novembre", "décembre",
];

const NAMES: Record<string, string> = {
  "gauthier.koller@famelink.ai": "Gauthier",
  "robin.koller@famelink.ai": "Robin",
  "jacqueline@famelink.ai": "Jacqueline",
  "contact@famelink.ai": "Contact",
  "investisseurs@famelink.ai": "Investisseurs",
};
/** Toujours proposés comme filtre, même sans facture déposée. */
const ALWAYS_SHOWN = [
  "gauthier.koller@famelink.ai",
  "robin.koller@famelink.ai",
  "jacqueline@famelink.ai",
];
/** Factures déposées avant qu'on enregistre l'auteur. */
const UNKNOWN = "__inconnu__";

function personName(email: string | null): string {
  if (!email || email === UNKNOWN) return "Avant le suivi";
  return NAMES[email] ?? email;
}

type StatusFilter = "todo" | "done" | "all";

/**
 * « Factures renommées » : tout ce qui a été déposé via Ajout manuel →
 * Facture (renommée), regroupé par personne. Chacun peut valider le travail
 * des autres (et le sien).
 */
export function RenamedReviewList({ refreshKey = 0 }: { refreshKey?: number }) {
  const [items, setItems] = useState<RenamedInvoice[] | null>(null);
  const [me, setMe] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [person, setPerson] = useState<string>("all");
  const [status, setStatus] = useState<StatusFilter>("todo");
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/invoices/renamed-review", { cache: "no-store" });
      const d = (await r.json()) as { me?: string; items?: RenamedInvoice[]; error?: string };
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setItems(d.items ?? []);
      setMe(d.me ?? null);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const people = useMemo(() => {
    const m = new Map<string, { total: number; todo: number }>();
    for (const e of ALWAYS_SHOWN) m.set(e, { total: 0, todo: 0 });
    for (const it of items ?? []) {
      const k = it.uploadedBy ?? UNKNOWN;
      const p = m.get(k) ?? { total: 0, todo: 0 };
      p.total++;
      if (!it.reviewedAt) p.todo++;
      m.set(k, p);
    }
    // Les personnes connues d'abord (par nombre à valider), « Avant le suivi » à la fin.
    return [...m.entries()].sort((a, b) =>
      a[0] === UNKNOWN ? 1 : b[0] === UNKNOWN ? -1 : b[1].todo - a[1].todo || b[1].total - a[1].total,
    );
  }, [items]);

  const shown = useMemo(
    () =>
      (items ?? []).filter((it) => {
        if (person !== "all" && (it.uploadedBy ?? UNKNOWN) !== person) return false;
        if (status === "todo") return !it.reviewedAt;
        if (status === "done") return !!it.reviewedAt;
        return true;
      }),
    [items, person, status],
  );

  const totalTodo = (items ?? []).filter((it) => !it.reviewedAt).length;
  const shownTodo = shown.filter((it) => !it.reviewedAt);

  const setReviewed = async (ids: string[], validated: boolean) => {
    const r = await fetch("/api/invoices/renamed-review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids, validated }),
    });
    if (!r.ok) {
      const d = (await r.json().catch(() => null)) as { error?: string } | null;
      throw new Error(d?.error ?? `HTTP ${r.status}`);
    }
    const now = new Date().toISOString();
    setItems((prev) =>
      (prev ?? []).map((it) =>
        ids.includes(it.id)
          ? { ...it, reviewedBy: validated ? me : null, reviewedAt: validated ? now : null }
          : it,
      ),
    );
  };

  const toggleOne = async (it: RenamedInvoice) => {
    setBusy((s) => new Set(s).add(it.id));
    try {
      await setReviewed([it.id], !it.reviewedAt);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy((s) => {
        const n = new Set(s);
        n.delete(it.id);
        return n;
      });
    }
  };

  const validateShown = async () => {
    if (shownTodo.length === 0) return;
    setBulkBusy(true);
    try {
      await setReviewed(shownTodo.map((it) => it.id), true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBulkBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Personnes */}
      <div className="flex items-center gap-2 flex-wrap">
        <PersonChip
          active={person === "all"}
          onClick={() => setPerson("all")}
          label="Tout le monde"
          todo={totalTodo}
          total={items?.length ?? 0}
        />
        {people.map(([email, c]) => (
          <PersonChip
            key={email}
            active={person === email}
            onClick={() => setPerson(email)}
            label={personName(email) + (email === me ? " (moi)" : "")}
            todo={c.todo}
            total={c.total}
          />
        ))}
      </div>

      {/* Statut + action groupée */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="inline-flex rounded-full border border-border bg-panel p-1 text-[12px]">
          {(
            [
              ["todo", "À valider"],
              ["done", "Validées"],
              ["all", "Toutes"],
            ] as [StatusFilter, string][]
          ).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setStatus(k)}
              className={cn(
                "px-3 py-1 rounded-full",
                status === k ? "bg-accent text-white" : "text-muted hover:text-text",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        {shownTodo.length > 0 && (
          <button
            onClick={validateShown}
            disabled={bulkBusy}
            className="btn btn-primary disabled:opacity-50"
          >
            {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            Valider les {shownTodo.length} affichée{shownTodo.length > 1 ? "s" : ""}
          </button>
        )}
      </div>

      {error && (
        <div className="card p-3 text-[13px] text-err flex items-center gap-2">
          <AlertCircle size={14} /> {error}
        </div>
      )}

      {items == null ? (
        <div className="card p-12 text-center text-muted text-[13px]">
          <Loader2 size={18} className="animate-spin mx-auto mb-2" /> Chargement…
        </div>
      ) : shown.length === 0 ? (
        <div className="card p-12 text-center">
          <CheckCircle2 size={28} className="text-ok mx-auto mb-3" />
          <div className="text-[15px] font-medium">
            {status === "todo" ? "Rien à valider" : "Aucune facture"}
          </div>
        </div>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-muted border-b border-border">
                <th className="px-4 py-2 font-medium">Ajoutée</th>
                <th className="px-4 py-2 font-medium">Par</th>
                <th className="px-4 py-2 font-medium">Fichier</th>
                <th className="px-4 py-2 font-medium">Fournisseur</th>
                <th className="px-4 py-2 font-medium text-right">Montant</th>
                <th className="px-4 py-2 font-medium">Dossier</th>
                <th className="px-4 py-2 font-medium">Drive</th>
                <th className="px-4 py-2 font-medium text-right">Validation</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((it) => (
                <tr key={it.id} className="border-b border-border last:border-0 align-top">
                  <td className="px-4 py-2.5 whitespace-nowrap text-muted">
                    {formatSwissDate(it.addedAt)}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">{personName(it.uploadedBy)}</td>
                  <td className="px-4 py-2.5">
                    <a
                      href={`/api/invoices/${it.id}/pdf`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1.5 text-accent hover:underline"
                      title="Ouvrir le PDF"
                    >
                      <Eye size={13} /> {it.fileName}
                    </a>
                    <div className="text-[11px] text-muted">{target(it)}</div>
                  </td>
                  <td className="px-4 py-2.5">
                    {it.creditor ?? "—"}
                    {it.finalName && (
                      <div className="text-[11px] text-muted truncate max-w-[260px]" title={it.finalName}>
                        {it.finalName}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">
                    {formatAmount(it.amount, it.currency)}
                  </td>
                  <td className="px-4 py-2.5">{it.folderCode ?? "—"}</td>
                  <td className="px-4 py-2.5">
                    {it.drivePath ? (
                      <span className="badge ok" title={it.drivePath}>OK</span>
                    ) : (
                      <span className="badge warn">Non envoyé</span>
                    )}
                  </td>
                  <td className="px-4 py-2.5 text-right whitespace-nowrap">
                    {it.reviewedAt ? (
                      <div className="inline-flex items-center gap-2">
                        <span className="text-[12px] text-ok inline-flex items-center gap-1">
                          <CheckCircle2 size={13} />
                          {personName(it.reviewedBy)} · {formatSwissDate(it.reviewedAt)}
                        </span>
                        <button
                          onClick={() => toggleOne(it)}
                          disabled={busy.has(it.id)}
                          className="text-muted hover:text-text disabled:opacity-50"
                          title="Retirer la validation"
                        >
                          {busy.has(it.id) ? (
                            <Loader2 size={13} className="animate-spin" />
                          ) : (
                            <RotateCcw size={13} />
                          )}
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => toggleOne(it)}
                        disabled={busy.has(it.id)}
                        className="btn btn-primary !py-1 !px-3 !text-[12px] disabled:opacity-50"
                      >
                        {busy.has(it.id) ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <Check size={13} />
                        )}
                        Valider
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function target(it: RenamedInvoice): string {
  const m = it.invoiceDate?.slice(0, 7);
  const parts: string[] = [];
  if (m) parts.push(`${MONTHS_FR[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`);
  if (it.accountCurrency) parts.push(it.accountCurrency);
  if (it.row != null) parts.push(`ligne ${it.row}`);
  return parts.join(" · ");
}

function PersonChip({
  active,
  onClick,
  label,
  todo,
  total,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  todo: number;
  total: number;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[13px]",
        active ? "border-accent bg-accent/10 text-accent" : "border-border bg-panel hover:bg-panel2",
      )}
    >
      <span className="font-medium">{label}</span>
      <span className="text-[11px] text-muted">{total}</span>
      {todo > 0 && (
        <span className="rounded-full bg-amber-100 text-amber-800 text-[11px] px-1.5">
          {todo} à valider
        </span>
      )}
    </button>
  );
}

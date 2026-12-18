"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Eye,
  HelpCircle,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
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
  "controle-auto": "Contrôle auto",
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

type StatusFilter = "todo" | "problems" | "done" | "all";

/** Bloquée par le double contrôle (pas sur Drive) ou classée mais avec un écart. */
function hasProblem(it: RenamedInvoice): boolean {
  return it.status === "blocked" || it.checkStatus === "problem" || it.checkStatus === "error";
}
/** Peut être validée d'un clic : classée et sans écart connu. */
function canValidate(it: RenamedInvoice): boolean {
  return it.status === "matched" && !hasProblem(it);
}

/**
 * Factures déposées via « Facture (renommée) », par personne.
 * Chaque dépôt passe un double contrôle (Claude compare le PDF à la ligne) :
 * une facture qui ne correspond pas est bloquée en rouge, sans aller sur
 * Drive. Chacun peut valider le travail des autres (et le sien).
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
    const m = new Map<string, { total: number; todo: number; problems: number }>();
    for (const e of ALWAYS_SHOWN) m.set(e, { total: 0, todo: 0, problems: 0 });
    for (const it of items ?? []) {
      const k = it.uploadedBy ?? UNKNOWN;
      const p = m.get(k) ?? { total: 0, todo: 0, problems: 0 };
      p.total++;
      if (!it.reviewedAt) p.todo++;
      if (hasProblem(it)) p.problems++;
      m.set(k, p);
    }
    // Les personnes connues d'abord, « Avant le suivi » à la fin.
    return [...m.entries()].sort((a, b) =>
      a[0] === UNKNOWN ? 1 : b[0] === UNKNOWN ? -1 : b[1].problems - a[1].problems || b[1].todo - a[1].todo,
    );
  }, [items]);

  const mine = useMemo(
    () => (items ?? []).filter((it) => person === "all" || (it.uploadedBy ?? UNKNOWN) === person),
    [items, person],
  );
  const shown = useMemo(
    () =>
      mine
        .filter((it) => {
          if (status === "todo") return !it.reviewedAt;
          if (status === "problems") return hasProblem(it);
          if (status === "done") return !!it.reviewedAt;
          return true;
        })
        // Les problèmes en haut.
        .sort((a, b) => Number(hasProblem(b)) - Number(hasProblem(a))),
    [mine, status],
  );

  const all = items ?? [];
  const shownValidatable = shown.filter((it) => !it.reviewedAt && canValidate(it));

  const withBusy = async (id: string, fn: () => Promise<void>) => {
    setBusy((s) => new Set(s).add(id));
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy((s) => {
        const n = new Set(s);
        n.delete(id);
        return n;
      });
    }
  };

  const post = async (body: unknown) => {
    const r = await fetch("/api/invoices/renamed-review", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const d = (await r.json().catch(() => null)) as { error?: string } | null;
    if (!r.ok) throw new Error(d?.error ?? `HTTP ${r.status}`);
    return d;
  };

  const setReviewed = async (ids: string[], validated: boolean) => {
    await post({ ids, validated });
    const now = new Date().toISOString();
    setItems((prev) =>
      (prev ?? []).map((it) =>
        ids.includes(it.id)
          ? { ...it, reviewedBy: validated ? me : null, reviewedAt: validated ? now : null }
          : it,
      ),
    );
  };

  const validateShown = async () => {
    if (shownValidatable.length === 0) return;
    setBulkBusy(true);
    try {
      await setReviewed(shownValidatable.map((it) => it.id), true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBulkBusy(false);
    }
  };

  // Valider une facture bloquée la classe (ligne + Drive) côté serveur.
  const validateBlocked = (it: RenamedInvoice) =>
    withBusy(it.id, async () => {
      await post({ ids: [it.id], validated: true });
      await load();
    });

  const recheck = (it: RenamedInvoice) =>
    withBusy(it.id, async () => {
      await post({ action: "check", id: it.id });
      await load();
    });

  const remove = (it: RenamedInvoice) =>
    withBusy(it.id, async () => {
      if (!confirm(`Supprimer « ${it.fileName} » ? Elle n'est pas sur Drive ; il faudra la redéposer avec le bon nom.`))
        return;
      const r = await fetch(`/api/invoices/${it.id}`, { method: "DELETE" });
      if (!r.ok) throw new Error(`Suppression refusée (HTTP ${r.status})`);
      await load();
    });

  return (
    <div className="space-y-4">
      {/* Personnes */}
      <div className="flex items-center gap-2 flex-wrap">
        <PersonChip
          active={person === "all"}
          onClick={() => setPerson("all")}
          label="Tout le monde"
          total={all.length}
          todo={all.filter((it) => !it.reviewedAt).length}
          problems={all.filter(hasProblem).length}
        />
        {people.map(([email, c]) => (
          <PersonChip
            key={email}
            active={person === email}
            onClick={() => setPerson(email)}
            label={personName(email) + (email === me ? " (moi)" : "")}
            total={c.total}
            todo={c.todo}
            problems={c.problems}
          />
        ))}
      </div>

      {/* Statut + action groupée */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="inline-flex rounded-full border border-border bg-panel p-1 text-[12px]">
          {(
            [
              ["todo", "À valider"],
              ["problems", `Problèmes (${mine.filter(hasProblem).length})`],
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
        {shownValidatable.length > 0 && (
          <button onClick={validateShown} disabled={bulkBusy} className="btn btn-primary disabled:opacity-50">
            {bulkBusy ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
            Valider les {shownValidatable.length} affichées (hors problèmes)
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
            {status === "todo" ? "Rien à valider" : status === "problems" ? "Aucun problème" : "Aucune facture"}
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
                <th className="px-4 py-2 font-medium">Contrôle</th>
                <th className="px-4 py-2 font-medium">Drive</th>
                <th className="px-4 py-2 font-medium text-right">Validation</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((it) => {
                const problem = hasProblem(it);
                const isBusy = busy.has(it.id);
                return (
                  <tr
                    key={it.id}
                    className={cn(
                      "border-b border-border last:border-0 align-top",
                      problem && "bg-err/10",
                    )}
                  >
                    <td className="px-4 py-2.5 whitespace-nowrap text-muted">{formatSwissDate(it.addedAt)}</td>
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
                        <div className="text-[11px] text-muted truncate max-w-[240px]" title={it.finalName}>
                          {it.finalName}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap tabular-nums">
                      {formatAmount(it.amount, it.currency)}
                    </td>
                    <td className="px-4 py-2.5">{it.folderCode ?? "—"}</td>
                    <td className="px-4 py-2.5 max-w-[320px]">
                      <CheckCell it={it} />
                    </td>
                    <td className="px-4 py-2.5">
                      {it.status === "blocked" ? (
                        <span className="badge err">Bloquée</span>
                      ) : it.drivePath ? (
                        <span className="badge ok" title={it.drivePath}>OK</span>
                      ) : (
                        <span className="badge warn">Non envoyé</span>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {it.status === "blocked" ? (
                        <div className="inline-flex flex-col items-end gap-1.5">
                          <button
                            onClick={() => validateBlocked(it)}
                            disabled={isBusy}
                            className="btn !py-1 !px-3 !text-[12px] disabled:opacity-50"
                            title="Elle est bonne malgré l'écart : la classer sur la ligne et l'envoyer sur Drive"
                          >
                            {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                            Valider
                          </button>
                          <div className="inline-flex items-center gap-3 text-[12px]">
                            <button
                              onClick={() => recheck(it)}
                              disabled={isBusy}
                              className="text-muted hover:text-text inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <RotateCcw size={12} /> Recontrôler
                            </button>
                            <button
                              onClick={() => remove(it)}
                              disabled={isBusy}
                              className="text-err hover:underline inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <Trash2 size={12} /> Supprimer
                            </button>
                          </div>
                        </div>
                      ) : it.reviewedAt ? (
                        <div className="inline-flex items-center gap-2">
                          <span className="text-[12px] text-ok inline-flex items-center gap-1">
                            <CheckCircle2 size={13} />
                            {personName(it.reviewedBy)} · {formatSwissDate(it.reviewedAt)}
                          </span>
                          <button
                            onClick={() => withBusy(it.id, () => setReviewed([it.id], false))}
                            disabled={isBusy}
                            className="text-muted hover:text-text disabled:opacity-50"
                            title="Retirer la validation"
                          >
                            {isBusy ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex flex-col items-end gap-1.5">
                          <button
                            onClick={() => withBusy(it.id, () => setReviewed([it.id], true))}
                            disabled={isBusy}
                            className={cn(
                              "btn !py-1 !px-3 !text-[12px] disabled:opacity-50",
                              !problem && "btn-primary",
                            )}
                          >
                            {isBusy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
                            {problem ? "Valider malgré l'écart" : "Valider"}
                          </button>
                          {!it.checkStatus && (
                            <button
                              onClick={() => recheck(it)}
                              disabled={isBusy}
                              className="text-[12px] text-muted hover:text-text inline-flex items-center gap-1 disabled:opacity-50"
                            >
                              <ShieldCheck size={12} /> Contrôler
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CheckCell({ it }: { it: RenamedInvoice }) {
  if (!it.checkStatus) return <span className="text-[12px] text-muted">Pas contrôlée</span>;
  const inv = it.checkInvoice;
  const invoiceLine =
    inv && (inv.total != null || inv.issuer)
      ? [inv.issuer, inv.date ? formatSwissDate(inv.date) : null, inv.total != null ? `${inv.total} ${inv.currency ?? ""}` : null]
          .filter(Boolean)
          .join(" · ")
      : null;
  const rowLine = [target(it), formatAmount(it.amount, it.currency)].filter(Boolean).join(" · ");

  const explain = (title: string, intro: string | null) => (
    <div className="space-y-2">
      <div className="font-medium">{title}</div>
      {intro && <div className="text-muted">{intro}</div>}
      {it.checkProblems.length > 0 && (
        <ul className="space-y-1">
          {it.checkProblems.map((p, i) => (
            <li key={i}>• {p}</li>
          ))}
        </ul>
      )}
      {invoiceLine && (
        <div>
          <span className="text-muted">Facture lue : </span>
          {invoiceLine}
        </div>
      )}
      <div>
        <span className="text-muted">Ligne du relevé : </span>
        {rowLine}
      </div>
    </div>
  );

  if (it.checkStatus === "ok") {
    return (
      <span className="text-[12px] text-ok inline-flex items-center gap-1">
        <CheckCircle2 size={13} /> Correspond
        <Hint>{explain("La facture correspond à la ligne", null)}</Hint>
      </span>
    );
  }
  if (it.checkStatus === "forced") {
    return (
      <span className="text-[12px] text-warn inline-flex items-center gap-1">
        <AlertTriangle size={13} /> Validée malgré l'écart
        <Hint>
          {explain(
            `Validée par ${personName(it.checkForcedBy)} malgré ce que le contrôle avait trouvé :`,
            null,
          )}
        </Hint>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="badge err">{it.checkStatus === "error" ? "Contrôle impossible" : "À contrôler"}</span>
      <Hint>
        {explain(
          it.checkStatus === "error" ? "Le contrôle n'a pas pu se faire" : "Pourquoi elle est à contrôler",
          it.status === "blocked"
            ? "Elle n'est ni rapprochée ni sur Drive. Si elle est bonne quand même, clique sur Valider : elle sera classée sur la ligne et envoyée sur Drive."
            : null,
        )}
      </Hint>
    </span>
  );
}

/** Petit « ? » : l'explication s'ouvre au survol (en position fixe, pour ne pas être coupée par le tableau). */
function Hint({ children }: { children: React.ReactNode }) {
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  return (
    <span
      className="inline-flex"
      onMouseEnter={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        const width = 340;
        const left = Math.max(8, Math.min(r.left - 12, window.innerWidth - width - 8));
        const below = r.bottom + 6;
        setPos({ top: below + 220 > window.innerHeight ? Math.max(8, r.top - 226) : below, left });
      }}
      onMouseLeave={() => setPos(null)}
    >
      <HelpCircle size={14} className="text-muted hover:text-text cursor-help" />
      {pos &&
        createPortal(
          <div
            style={{ top: pos.top, left: pos.left, width: 340 }}
            className="fixed z-[1000] rounded-xl border border-border bg-panel p-3 text-[12px] leading-snug text-text shadow-xl whitespace-normal text-left font-normal pointer-events-none"
          >
            {children}
          </div>,
          document.body,
        )}
    </span>
  );
}

function target(it: RenamedInvoice): string {
  // Une facture bloquée n'a pas de ligne rapprochée : la cible est dans le nom.
  const m = it.fileName.match(/^\s*([a-zéèûô]+)\s*-\s*([A-Za-z]{3})\s*-\s*(\d+)/i);
  if (it.row == null && m) return `${m[1]} · ${m[2].toUpperCase()} · ligne ${m[3]}`;
  const month = it.invoiceDate?.slice(0, 7);
  const parts: string[] = [];
  if (month) parts.push(`${MONTHS_FR[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`);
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
  problems,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  todo: number;
  total: number;
  problems: number;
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
      {problems > 0 && (
        <span className="rounded-full bg-err/15 text-err text-[11px] px-1.5">
          {problems} problème{problems > 1 ? "s" : ""}
        </span>
      )}
      {todo > 0 && (
        <span className="rounded-full bg-amber-100 text-amber-800 text-[11px] px-1.5">{todo} à valider</span>
      )}
    </button>
  );
}

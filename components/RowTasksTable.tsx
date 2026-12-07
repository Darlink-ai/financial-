"use client";

import { useMemo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { formatSignedAmount } from "@/lib/excel-row-display";

// Tableau de lignes de relevé partagé entre /tasks (tâches d'une personne)
// et /admin (factures à créer). Même rendu dans les deux cas : seules les
// actions à droite changent, via `renderRowActions`.

const TH =
  "px-4 py-2.5 text-left text-[10px] uppercase tracking-wider text-muted font-medium whitespace-nowrap";
const TD = "px-4 py-3";

export type Assignee = "gauthier" | "robin" | "jacqueline" | "a_creer";
export const ASSIGNEES: Assignee[] = ["gauthier", "robin", "jacqueline", "a_creer"];
export const ASSIGNEE_LABEL: Record<Assignee, string> = {
  gauthier: "Gauthier",
  robin: "Robin",
  jacqueline: "Maman",
  a_creer: "À créer",
};

export type Enriched = {
  month: string;
  accountCurrency: string;
  rowNumber: number;
  assignee: Assignee;
  creditorKey: string | null;
  assignedBy: string | null;
  assignedAt: string;
  autoCascaded: boolean;
  problem: boolean;
  description: string;
  label: string;
  amount: number | null;
  date: string;
  matchedCreditor: string | null;
  /** Brouillon déjà généré pour cette ligne, s'il existe. */
  draftId?: string | null;
  /** Surcharges saisies avant création de la facture. */
  selfInvoice?: {
    amount: number | null;
    description: string | null;
    logoB64: string | null;
    logoMime: string | null;
    logoDisabled: boolean;
  } | null;
};

const MONTHS_FR = [
  "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
  "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre",
];

export const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

export function formatMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return `${MONTHS_FR[m - 1]} ${y}`;
}

export function RowTasksTable({
  title,
  subtitle,
  icon,
  items,
  query,
  sendTo = [],
  onAction,
  onAskSend,
  renderRowActions,
  displayAmount,
  selectable,
  emptyLabel = "Aucune tâche pour l’instant.",
}: {
  title: string;
  subtitle: string;
  icon: ReactNode;
  items: Enriched[];
  query: string;
  sendTo?: Assignee[];
  onAction?: (a: Enriched, action: string) => Promise<void>;
  onAskSend?: (a: Enriched, to: Assignee, count: number) => void;
  /** Remplace la colonne d'actions par défaut (select « Action… »). */
  renderRowActions?: (r: Enriched) => ReactNode;
  /** Si fourni, ajoute une colonne « Montant affiché » (montant imprimé
   *  sur la facture, qui peut différer du débit bancaire). */
  displayAmount?: (r: Enriched) => number | null;
  /** Si fourni, ajoute des cases à cocher + « tout sélectionner ». */
  selectable?: {
    selected: Set<string>;
    keyOf: (r: Enriched) => string;
    onToggle: (r: Enriched) => void;
    onToggleAll: (selectAll: boolean) => void;
  };
  emptyLabel?: string;
}) {
  const sameName = useMemo(() => {
    const m = new Map<string, number>();
    for (const it of items) {
      const k = it.label.trim().toLowerCase();
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  }, [items]);

  // Le compte des lignes de même nom (fenêtre « Renvoyer à ») reste fait
  // sur toute la liste ; la recherche ne filtre que l'affichage.
  const visible = useMemo(() => {
    const q = norm(query.trim());
    if (!q) return items;
    return items.filter((it) =>
      norm(
        [
          it.label,
          it.description,
          it.date,
          it.accountCurrency,
          String(it.rowNumber),
          formatSignedAmount(it.amount),
          it.amount != null ? String(Math.abs(it.amount)) : "",
          formatMonth(it.month),
        ].join(" "),
      ).includes(q),
    );
  }, [items, query]);

  const groups = useMemo(() => {
    const map = new Map<string, Enriched[]>();
    for (const it of visible) {
      const arr = map.get(it.month) ?? [];
      arr.push(it);
      map.set(it.month, arr);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [visible]);

  return (
    <section className="card overflow-hidden">
      <div className="px-5 py-3 border-b border-border flex items-center gap-2">
        {selectable && (
          <input
            type="checkbox"
            className="shrink-0 cursor-pointer"
            checked={items.length > 0 && items.every((it) => selectable.selected.has(selectable.keyOf(it)))}
            onChange={(e) => selectable.onToggleAll(e.target.checked)}
            title="Tout sélectionner"
            aria-label="Tout sélectionner"
          />
        )}
        {icon}
        <div className="text-[13px] font-medium">{title}</div>
        <span className="text-[11px] text-muted ml-2">
          {query.trim()
            ? `${visible.length} / ${items.length} ligne${items.length > 1 ? "s" : ""}`
            : `${items.length} ligne${items.length > 1 ? "s" : ""}`}
        </span>
        <span className="text-[11px] text-muted ml-auto">{subtitle}</span>
      </div>
      {visible.length === 0 ? (
        <div className="px-5 py-8 text-center text-muted text-[12px] italic">
          {items.length === 0
            ? emptyLabel
            : `Aucune ligne ne correspond à « ${query.trim()} ».`}
        </div>
      ) : (
        <div className="divide-y divide-border">
          {groups.map(([month, rows]) => (
            <div key={month}>
              <div className="px-5 py-2 bg-panel2/40 text-[11px] uppercase tracking-wider text-muted">
                {formatMonth(month)}
              </div>
              <table className="w-full text-[13px] border-collapse">
                <thead className="border-b border-border">
                  <tr>
                    {selectable && <th className={`${TH} w-10`}></th>}
                    <th className={`${TH} w-16`}>#</th>
                    <th className={`${TH} w-20`}>Compte</th>
                    <th className={`${TH} w-28`}>Date</th>
                    <th className={TH}>Description</th>
                    <th className={`${TH} text-right w-32`}>Montant</th>
                    {displayAmount && (
                      <th className={`${TH} text-right w-36`}>Montant affiché</th>
                    )}
                    <th className={`${TH} w-[190px]`}></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={`${r.accountCurrency}-${r.rowNumber}`}
                      className={
                        "border-b border-border/40 last:border-b-0 " +
                        (r.problem ? "bg-err/5 hover:bg-err/10" : "hover:bg-panel2")
                      }
                    >
                      {selectable && (
                        <td className={`${TD} pr-0`}>
                          <input
                            type="checkbox"
                            className="cursor-pointer"
                            checked={selectable.selected.has(selectable.keyOf(r))}
                            onChange={() => selectable.onToggle(r)}
                            aria-label={`Sélectionner la ligne ${r.rowNumber}`}
                          />
                        </td>
                      )}
                      <td
                        className={
                          `${TD} text-muted tabular-nums border-l-2 ` +
                          (r.problem ? "border-l-err" : "border-l-transparent")
                        }
                      >
                        {r.rowNumber}
                      </td>
                      <td className={`${TD} text-muted font-mono`}>{r.accountCurrency}</td>
                      <td className={`${TD} tabular-nums whitespace-nowrap`}>{r.date}</td>
                      <td className={`${TD} max-w-[420px]`} title={r.description}>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="truncate">{r.label}</span>
                          {r.draftId && <span className="badge warn shrink-0">Brouillon</span>}
                          {r.problem && (
                            <span className="inline-flex items-center gap-1 text-[10px] text-err border border-err/40 bg-err/10 rounded px-1.5 py-0.5 shrink-0">
                              <AlertTriangle size={10} /> Problème
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className={
                          `${TD} text-right tabular-nums whitespace-nowrap font-medium ` +
                          (r.amount != null && r.amount > 0 ? "text-ok" : "")
                        }
                      >
                        {formatSignedAmount(r.amount)}
                      </td>
                      {displayAmount && (
                        <td className={`${TD} text-right tabular-nums whitespace-nowrap`}>
                          {(() => {
                            const shown = displayAmount(r);
                            if (shown == null) {
                              return <span className="text-muted">—</span>;
                            }
                            const bank = r.amount != null ? Math.abs(r.amount) : null;
                            const differs = bank == null || Math.abs(shown - bank) > 0.005;
                            return (
                              <span className={differs ? "font-medium text-accent" : "text-muted"}>
                                {new Intl.NumberFormat("fr-CH", {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                }).format(shown)}
                              </span>
                            );
                          })()}
                        </td>
                      )}
                      <td className={`${TD} text-right`}>
                        {renderRowActions ? (
                          renderRowActions(r)
                        ) : (
                          <select
                            value=""
                            onChange={(e) => {
                              const v = e.target.value;
                              e.target.value = "";
                              if (!v) return;
                              const count =
                                sameName.get(r.label.trim().toLowerCase()) ?? 1;
                              if (v.startsWith("to:") && count > 1) {
                                onAskSend?.(r, v.slice(3) as Assignee, count);
                              } else {
                                void onAction?.(r, v);
                              }
                            }}
                            className="input !py-1 !px-2 text-[12px] !w-[170px]"
                            title="Signaler un problème ou renvoyer la tâche"
                          >
                            <option value="">Action…</option>
                            {r.problem ? (
                              <option value="no-problem">Plus de problème</option>
                            ) : (
                              <option value="problem">Problème</option>
                            )}
                            {sendTo.map((x) => (
                              <option key={x} value={`to:${x}`}>
                                Renvoyer à {ASSIGNEE_LABEL[x]}
                              </option>
                            ))}
                          </select>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

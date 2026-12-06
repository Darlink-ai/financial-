"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import { Modal } from "@/components/admin/Modal";

type AuditOrphan = {
  month: string;
  currency: string;
  row: number;
  date: string;
  label: string;
  amount: number;
};

type AuditSheet = {
  month: string;
  currency: string;
  fileName: string;
  debits: number;
  matched: number;
  tasks: number;
  toCreate: number;
  orphans: AuditOrphan[];
};

type AuditPayload = {
  sheets: AuditSheet[];
  totalOrphans: number;
};

const TH = "px-3 py-2 text-left text-[10px] uppercase tracking-wider text-muted font-medium whitespace-nowrap";
const TD = "px-3 py-2";

const MONTHS_FR = [
  "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
  "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre",
];
function formatMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return `${MONTHS_FR[m - 1]} ${y}`;
}
const money = (n: number) =>
  new Intl.NumberFormat("fr-CH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
    Math.abs(n),
  );

/**
 * Contrôle : les débits du relevé qui n'ont ni facture rapprochée ni tâche
 * attribuée. Ce sont les seuls qui n'apparaissent nulle part dans l'app.
 */
export function AuditDialog({ onClose }: { onClose: () => void }) {
  const [data, setData] = useState<AuditPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/admin/a-creer/audit", { cache: "no-store" });
        const body = (await res.json().catch(() => ({}))) as AuditPayload & {
          message?: string;
        };
        if (cancelled) return;
        if (!res.ok) {
          setError(body.message ?? `Contrôle impossible (HTTP ${res.status}).`);
          return;
        }
        setData(body);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Modal onClose={onClose} maxWidth="max-w-4xl">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[14px] font-medium">Contrôle des lignes</div>
          <div className="text-[11.5px] text-muted mt-0.5">
            Débits du relevé sans facture rapprochée et sans tâche attribuée — ceux qui
            n’apparaissent nulle part.
          </div>
        </div>
        <button onClick={onClose} className="text-muted hover:text-text" title="Fermer">
          <X size={16} />
        </button>
      </div>

      {loading ? (
        <div className="py-8 text-[13px] text-muted flex items-center gap-2">
          <Loader2 size={14} className="animate-spin" /> Analyse des relevés…
        </div>
      ) : error ? (
        <div className="text-[12.5px] text-err border border-err/40 bg-err/10 rounded-lg px-3 py-2">
          {error}
        </div>
      ) : !data || data.sheets.length === 0 ? (
        <div className="py-6 text-[13px] text-muted italic">Aucun relevé importé.</div>
      ) : (
        <div className="space-y-4">
          <div
            className={
              "rounded-lg px-3 py-2 text-[12.5px] flex items-center gap-2 border " +
              (data.totalOrphans > 0
                ? "border-err/40 bg-err/10 text-err"
                : "border-ok/40 bg-ok/10 text-ok")
            }
          >
            {data.totalOrphans > 0 ? <AlertTriangle size={14} /> : <Check size={14} />}
            {data.totalOrphans > 0
              ? `${data.totalOrphans} ligne${data.totalOrphans > 1 ? "s" : ""} sans facture ni tâche.`
              : "Toutes les lignes sont couvertes (facture ou tâche)."}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px] border-collapse">
              <thead className="border-b border-border">
                <tr>
                  <th className={TH}>Relevé</th>
                  <th className={`${TH} text-right`}>Débits</th>
                  <th className={`${TH} text-right`}>Rapprochés</th>
                  <th className={`${TH} text-right`}>Tâches</th>
                  <th className={`${TH} text-right`}>À créer</th>
                  <th className={`${TH} text-right`}>Sans rien</th>
                </tr>
              </thead>
              <tbody>
                {data.sheets.map((s) => (
                  <tr key={`${s.month}-${s.currency}`} className="border-b border-border/40">
                    <td className={TD}>
                      {formatMonth(s.month)}{" "}
                      <span className="text-muted font-mono text-[11px]">{s.currency}</span>
                    </td>
                    <td className={`${TD} text-right tabular-nums`}>{s.debits}</td>
                    <td className={`${TD} text-right tabular-nums`}>{s.matched}</td>
                    <td className={`${TD} text-right tabular-nums`}>{s.tasks}</td>
                    <td className={`${TD} text-right tabular-nums`}>{s.toCreate}</td>
                    <td
                      className={
                        `${TD} text-right tabular-nums font-medium ` +
                        (s.orphans.length > 0 ? "text-err" : "text-muted")
                      }
                    >
                      {s.orphans.length}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {data.sheets
            .filter((s) => s.orphans.length > 0)
            .map((s) => (
              <div key={`o-${s.month}-${s.currency}`} className="space-y-1">
                <div className="text-[11px] uppercase tracking-wider text-muted">
                  {formatMonth(s.month)} · {s.currency} · orphelines
                </div>
                <div className="divide-y divide-border/40 border border-border rounded-lg overflow-hidden">
                  {s.orphans.map((o) => (
                    <div
                      key={`${o.month}-${o.currency}-${o.row}`}
                      className="flex items-center gap-3 px-3 py-1.5 text-[12.5px] hover:bg-panel2"
                    >
                      <span className="text-muted tabular-nums w-10">{o.row}</span>
                      <span className="text-muted tabular-nums w-20">{o.date}</span>
                      <span className="flex-1 truncate" title={o.label}>
                        {o.label}
                      </span>
                      <span className="tabular-nums font-medium">{money(o.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
        </div>
      )}
    </Modal>
  );
}

"use client";

import { useEffect, useState } from "react";
import { ListTodo, PlusCircle, Loader2, Search } from "lucide-react";
import {
  ASSIGNEES,
  ASSIGNEE_LABEL,
  RowTasksTable,
  type Assignee,
  type Enriched,
} from "@/components/RowTasksTable";

// Le tableau des lignes est partagé avec la page /admin (factures à créer) :
// voir components/RowTasksTable.tsx.

type TasksPayload = {
  me: Assignee;
  mine: Enriched[];
  /** null : la section « À créer » n'est pas pour ce compte. */
  toCreate: Enriched[] | null;
};

const MONTHS_FR = [
  "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
  "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre",
];
const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

function formatMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  if (!y || !m) return ym;
  return `${MONTHS_FR[m - 1]} ${y}`;
}

const rowRef = (a: Enriched) => ({
  month: a.month,
  currency: a.accountCurrency,
  row: a.rowNumber,
});

export default function TasksPage() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TasksPayload | null>(null);

  async function reload() {
    setError(null);
    try {
      const r = await fetch("/api/tasks", { cache: "no-store" });
      if (r.status === 403) {
        setError("Tu n'as pas de tâches sur ce compte.");
        setData(null);
        return;
      }
      if (!r.ok) {
        setError(`Chargement impossible (HTTP ${r.status}).`);
        setData(null);
        return;
      }
      setData((await r.json()) as TasksPayload);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  const [pending, setPending] = useState<{ row: Enriched; to: Assignee; count: number } | null>(null);
  const [query, setQuery] = useState("");

  async function act(a: Enriched, action: string, sameCreditor = false) {
    if (action === "problem" || action === "no-problem") {
      await fetch(`/api/row-assignments`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...rowRef(a), problem: action === "problem" }),
      });
    } else if (action.startsWith("to:")) {
      await fetch(`/api/row-assignments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...rowRef(a), assignee: action.slice(3), cascade: false, sameCreditor }),
      });
    }
    await reload();
  }

  if (loading) {
    return (
      <div className="px-8 py-10 text-muted text-[13px] flex items-center gap-2">
        <Loader2 size={14} className="animate-spin" /> Chargement…
      </div>
    );
  }
  if (error) {
    return <div className="px-8 py-10 text-[13px] text-err">{error}</div>;
  }
  if (!data) return null;

  return (
    <div className="px-8 py-6 space-y-6 max-w-[1200px]">
      <div className="card !rounded-full px-4 py-2 flex items-center gap-2 max-w-md transition-shadow focus-within:!border-accent focus-within:ring-[3px] focus-within:ring-accent/15">
        <Search size={14} className="text-muted shrink-0" />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Rechercher une ligne (nom, montant, date…)"
          className="flex-1 min-w-0 bg-transparent !outline-none text-[13px] placeholder:text-muted"
          aria-label="Rechercher dans les tâches"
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
      <RowTasksTable
        title={`Pour ${ASSIGNEE_LABEL[data.me]}`}
        subtitle="Lignes du relevé à justifier. Dès qu'une facture est rapprochée, la ligne disparaît."
        icon={<ListTodo size={16} className="text-accent" />}
        items={data.mine}
        query={query}
        sendTo={ASSIGNEES.filter((x) => x !== data.me)}
        onAction={act}
        onAskSend={(row, to, count) => setPending({ row, to, count })}
      />
      {data.toCreate && (
      <RowTasksTable
        title="À créer"
        subtitle="Factures à créer."
        icon={<PlusCircle size={16} className="text-sky-400" />}
        items={data.toCreate}
        query={query}
        sendTo={ASSIGNEES.filter((x) => x !== "a_creer")}
        onAction={act}
        onAskSend={(row, to, count) => setPending({ row, to, count })}
      />
      )}
      {pending && (
        <SendDialog
          label={pending.row.label}
          to={ASSIGNEE_LABEL[pending.to]}
          count={pending.count}
          onCancel={() => setPending(null)}
          onChoose={async (all) => {
            const p = pending;
            setPending(null);
            await act(p.row, `to:${p.to}`, all);
          }}
        />
      )}
    </div>
  );
}

function SendDialog({
  label,
  to,
  count,
  onCancel,
  onChoose,
}: {
  label: string;
  to: string;
  count: number;
  onCancel: () => void;
  onChoose: (all: boolean) => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="card w-full max-w-md p-5 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="text-[14px] font-medium">Renvoyer à {to}</div>
        <div className="text-[13px] text-muted">
          Il y a {count} lignes « {label} ». On renvoie lesquelles ?
        </div>
        <div className="flex flex-col gap-2">
          <button className="btn btn-primary justify-center" onClick={() => onChoose(true)}>
            Toutes les lignes « {label} » ({count})
          </button>
          <button className="btn justify-center" onClick={() => onChoose(false)}>
            Seulement cette ligne
          </button>
          <button className="text-[12px] text-muted hover:text-text py-1" onClick={onCancel}>
            Annuler
          </button>
        </div>
      </div>
    </div>
  );
}

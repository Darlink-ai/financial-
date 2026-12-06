import { NextResponse } from "next/server";
import {
  listAllRowAssignments,
  listExcelSheets,
  listMatchedRowKeys,
  type RowAssignment,
} from "@/lib/db";
import { sheetColumns, rowAmount, rowDescription, formatShortDate } from "@/lib/excel-row-display";
import { isAdmin } from "@/lib/require-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export type AuditOrphan = {
  month: string;
  currency: string;
  row: number;
  date: string;
  label: string;
  amount: number;
};

export type AuditSheet = {
  month: string;
  currency: string;
  fileName: string;
  debits: number;
  matched: number;
  tasks: number;
  toCreate: number;
  orphans: AuditOrphan[];
};

/**
 * GET /api/admin/a-creer/audit?from=YYYY-MM&to=YYYY-MM
 *
 * Contrôle : pour chaque relevé importé, compte les débits et repère ceux
 * qui n'ont **ni facture rapprochée, ni attribution de tâche** — donc
 * invisibles partout (ni dans une tâche, ni dans « À créer »).
 */
export async function GET(req: Request) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const url = new URL(req.url);
  const monthRe = /^\d{4}-\d{2}$/;
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");
  const sinceMonth = from && monthRe.test(from) ? from : "2000-01";
  const untilMonth = to && monthRe.test(to) ? to : "9999-12";

  try {
    const [sheets, matched, assignments] = await Promise.all([
      listExcelSheets({ sinceMonth }),
      listMatchedRowKeys(),
      listAllRowAssignments({}),
    ]);

    const matchedSet = new Set(
      matched.map((m) => `${m.month}|${m.accountCurrency}|${m.row}`),
    );
    const assignBy = new Map<string, RowAssignment["assignee"]>(
      assignments.map((a) => [
        `${a.month}|${a.accountCurrency}|${a.rowNumber}`,
        a.assignee,
      ]),
    );

    const out: AuditSheet[] = [];
    for (const sheet of sheets) {
      if (sheet.month > untilMonth) continue;
      const cols = sheetColumns({ headers: sheet.headers, rows: sheet.rows });
      let debits = 0;
      let done = 0;
      let tasks = 0;
      let toCreate = 0;
      const orphans: AuditOrphan[] = [];

      sheet.rows.forEach((row, i) => {
        if (i < cols.dataStartRow) return;
        const amt = rowAmount(row, cols);
        if (amt == null || amt >= 0) return; // crédits / lignes vides ignorées
        debits++;
        const rowNumber = i + 2;
        const key = `${sheet.month}|${sheet.accountCurrency}|${rowNumber}`;
        if (matchedSet.has(key)) {
          done++;
          return;
        }
        const who = assignBy.get(key);
        if (who === "a_creer") {
          toCreate++;
          return;
        }
        if (who) {
          tasks++;
          return;
        }
        orphans.push({
          month: sheet.month,
          currency: sheet.accountCurrency,
          row: rowNumber,
          date: formatShortDate(cols.idxDate >= 0 ? row[cols.idxDate] : null),
          label: rowDescription(row, cols),
          amount: amt,
        });
      });

      out.push({
        month: sheet.month,
        currency: sheet.accountCurrency,
        fileName: sheet.fileName,
        debits,
        matched: done,
        tasks,
        toCreate,
        orphans,
      });
    }

    out.sort((a, b) => (a.month === b.month ? a.currency.localeCompare(b.currency) : b.month.localeCompare(a.month)));

    return NextResponse.json({
      from: sinceMonth,
      to: untilMonth,
      sheets: out,
      totalOrphans: out.reduce((n, s) => n + s.orphans.length, 0),
    });
  } catch (e) {
    console.error("GET /api/admin/a-creer/audit failed", e);
    return NextResponse.json(
      { error: "audit_failed", message: (e as Error).message },
      { status: 500 },
    );
  }
}

import Link from "next/link";
import { formatINR } from "@/lib/money";
import { buildLedgerUrl } from "@/lib/ledger-url";

/** Format YYYY-MM-DD to short form: 06 DEC */
function shortDate(dateStr: string): string {
  const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
  const parts = dateStr.split("-");
  const day = parts[2] ?? "01";
  const monthIdx = parseInt(parts[1] ?? "01", 10) - 1;
  return `${day} ${months[monthIdx] ?? "JAN"}`;
}

/** One of the three biggest single entries for a period. `date` is YYYY-MM-DD. */
export type TopExpenseRow = {
  id: string;
  amountPaise: number;
  note: string | null;
  date: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryEmoji: string | null;
};

/** Where the row opens: its own month, its category, and the note as the
 * search text — so the ledger lands on that entry rather than the whole month. */
function rowHref(row: TopExpenseRow): string {
  return buildLedgerUrl({
    month: row.date.slice(0, 7),
    categoryId: row.categoryId ?? undefined,
    uncategorized: !row.categoryId,
    q: row.note ?? undefined,
  });
}

function TopList({ rows, emptyLabel }: { rows: TopExpenseRow[]; emptyLabel: string }) {
  if (rows.length === 0) {
    return <p className="text-xs text-muted-foreground">{emptyLabel}</p>;
  }
    return (
    <ol className="space-y-1.5">
      {rows.map((row, i) => (
        <li key={row.id}>
          <Link
            href={rowHref(row)}
            className="flex items-center gap-2 text-xs transition-colors hover:text-foreground"
          >
            <span className="w-3 shrink-0 tabular-nums text-muted-foreground">{i + 1}.</span>
            <span className="whitespace-normal">{row.categoryEmoji ? `${row.categoryEmoji} ` : ""}{row.note || row.categoryName || "Uncategorized"} ({shortDate(row.date)})</span>
            <span className="shrink-0 font-medium tabular-nums ml-2">{formatINR(row.amountPaise)}</span>
          </Link>
        </li>
      ))}</ol>
  );
}

/**
 * Owner request — the three biggest single expenses of the viewed month, and
 * the three biggest of the calendar year up to the end of that same month.
 * Both lists are SQL-sorted in the dashboard's cached query, so this renders
 * straight from the aggregate result.
 */
export function TopExpenses({
  monthRows,
  yearRows,
  yearLabel,
}: {
  monthRows: TopExpenseRow[];
  yearRows: TopExpenseRow[];
  yearLabel: string;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">This month</p>
        <TopList rows={monthRows} emptyLabel="No expenses yet this month." />
      </div>
      <div className="space-y-1.5">
        <p className="text-[11px] font-medium text-muted-foreground">{yearLabel}</p>
        <TopList rows={yearRows} emptyLabel="No expenses yet this year." />
      </div>
    </div>
  );
}

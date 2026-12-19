import { useState } from "react";
import { useT } from "@/lib/i18n";
import { cn } from "@/components/ui";

export interface Sheet {
  name: string;
  rows: string[][];
  /** Rows or columns were cut off (very big sheets). */
  truncated?: boolean;
}

export const MAX_ROWS = 3000;
export const MAX_COLS = 200;

const colName = (i: number) => {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

/** Spreadsheets and CSV: A/B/C header and row numbers stay visible while scrolling, sheets as tabs below. */
export function TableView({ sheets, scale = 1 }: { sheets: Sheet[]; scale?: number }) {
  const { t } = useT();
  const [active, setActive] = useState(0);
  const sheet = sheets[Math.min(active, sheets.length - 1)];
  if (!sheet) return <p className="p-6 text-center text-[14.5px] text-muted">{t("viewer.emptyFile")}</p>;
  const cols = Math.max(1, ...sheet.rows.map((r) => r.length));

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto bg-surface">
        {sheet.rows.length === 0 ? (
          <p className="p-6 text-center text-[14.5px] text-muted">{t("viewer.emptySheet")}</p>
        ) : (
          <table className="border-separate border-spacing-0 tabular-nums" style={{ fontSize: `${13 * scale}px` }}>
            <thead>
              <tr>
                <th className="sticky top-0 left-0 z-20 border-r border-b border-line bg-surface-2" />
                {Array.from({ length: cols }, (_, i) => (
                  <th key={i} className="sticky top-0 z-10 min-w-16 border-r border-b border-line bg-surface-2 px-2 py-1 text-center font-semibold text-subtle">
                    {colName(i)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sheet.rows.map((r, ri) => (
                <tr key={ri}>
                  <th className="sticky left-0 z-10 border-r border-b border-line bg-surface-2 px-2 py-1 text-right font-semibold text-subtle">{ri + 1}</th>
                  {Array.from({ length: cols }, (_, ci) => {
                    const v = r[ci] ?? "";
                    return (
                      <td
                        key={ci}
                        title={v.length > 60 ? v : undefined}
                        className={cn(
                          "max-w-[28rem] truncate border-r border-b border-line px-2 py-1 whitespace-pre",
                          /^-?[\d.,]+\s*(%|€|\$)?$/.test(v) && "text-right",
                        )}
                      >
                        {v}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {sheet.truncated && <p className="p-3 text-[13px] text-muted">{t("viewer.truncatedSheet", { rows: MAX_ROWS, cols: MAX_COLS })}</p>}
      </div>
      {sheets.length > 1 && (
        <div className="flex shrink-0 gap-1 overflow-x-auto border-t border-line bg-surface-2 py-1.5 pr-48 pl-2 pb-[max(6px,env(safe-area-inset-bottom))]">
          {sheets.map((s, i) => (
            <button
              key={i}
              onClick={() => setActive(i)}
              className={cn(
                "shrink-0 rounded-lg px-3 py-1.5 text-[13.5px] font-semibold",
                i === active ? "bg-surface text-accent shadow-sm" : "text-muted hover:bg-surface",
              )}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** CSV/TSV with quotes; the separator is guessed from the first lines when not given (; , tab |). */
export function parseCsv(text: string, sep?: string): Sheet {
  const sample = text.slice(0, 5000);
  const d =
    sep ??
    ([";", ",", "\t", "|"].map((c) => [c, sample.split(c).length] as const).sort((a, b) => b[1] - a[1])[0]?.[0] ?? ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === d) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row.slice(0, MAX_COLS));
      if (row.length > MAX_COLS) truncated = true;
      row = [];
      cell = "";
      if (rows.length >= MAX_ROWS) {
        truncated = i < text.length - 1;
        break;
      }
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row.slice(0, MAX_COLS));
  }
  return { name: "CSV", rows, truncated };
}

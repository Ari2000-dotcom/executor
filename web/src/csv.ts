// A table as a CSV file saved by the browser.
// a spreadsheet must never run a cell as a formula; a plain negative number is not one
const cell = (v: unknown) => {
  const s = String(v ?? "");
  const risky = /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+(\.\d+)?$/.test(s);
  return `"${(risky ? "'" + s : s).replace(/"/g, '""')}"`;
};

export function saveCsv(name: string, head: string[], rows: unknown[][]) {
  const text = "﻿" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const day = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }).format(Date.now()).replace(/ /g, "-");
  Object.assign(document.createElement("a"), { href: url, download: `${name}-${day}.csv` }).click();
  URL.revokeObjectURL(url);
}

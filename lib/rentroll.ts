import ExcelJS from "exceljs";
import { folderPath } from "./config";
import { Storage } from "./storage/types";

/** Bradley's rent roll exports live here (a subfolder, so the master suite workbook stays the only .xlsx in CONFIG). */
export const RENT_ROLL_FOLDER = "Rent Roll";
export const rentRollPath = () => `${folderPath("config")}/${RENT_ROLL_FOLDER}`;

export interface RentRollRow {
  units: string[];
  unitLabel: string;
  tenant: string;
  leaseFrom: string;
  leaseTo: string;
  deposit: number;
}

export interface RentRoll {
  fileName: string;
  asOf: string; // "11/30/2026" from the report header, when present
  rows: RentRollRow[];
}

const text = (v: ExcelJS.CellValue): string => {
  if (v == null) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    if ("result" in v) return text((v as { result?: ExcelJS.CellValue }).result ?? null);
    if ("richText" in v) return (v as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join("");
    if ("text" in v) return String((v as { text: unknown }).text);
    return "";
  }
  return String(v);
};
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Most recent rent roll in CONFIG/Rent Roll (newest by modified date, else by name). */
export async function readLatestRentRoll(storage: Storage): Promise<RentRoll | null> {
  let files;
  try {
    files = (await storage.list(rentRollPath())).files;
  } catch {
    return null;
  }
  const xlsx = files.filter((f) => /\.xlsx$/i.test(f.name) && !f.name.startsWith("~$"));
  if (!xlsx.length) return null;
  xlsx.sort((a, b) => (b.modified || "").localeCompare(a.modified || "") || b.name.localeCompare(a.name));
  const pick = xlsx[0];
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await storage.download(pick.path)) as unknown as ArrayBuffer);
  const ws = wb.worksheets[0];
  if (!ws) return null;

  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: true }, (row, n) => {
    const vals: string[] = [];
    row.eachCell({ includeEmpty: true }, (c, col) => (vals[col - 1] = norm(text(c.value))));
    rows[n - 1] = vals;
  });

  let asOf = "";
  let hdr = -1;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const r = rows[i] || [];
    const joined = r.join(" ");
    const m = /From Date:\s*([\d/]+)/i.exec(joined);
    if (m) asOf = m[1];
    if (hdr < 0 && r.some((c) => /^unit/i.test(c)) && r.some((c) => /security/i.test(c))) hdr = i;
  }
  if (hdr < 0) return { fileName: pick.name, asOf, rows: [] };
  const h = rows[hdr];
  const col = (re: RegExp) => h.findIndex((c) => re.test(c || ""));
  const ci = { unit: col(/^unit/i), tenant: col(/^lease$/i), from: col(/lease from/i), to: col(/lease to/i), dep: col(/security/i) };

  const out: RentRollRow[] = [];
  for (let i = hdr + 1; i < rows.length; i++) {
    const r = rows[i] || [];
    const unitLabel = r[ci.unit] || "";
    if (!/^\d/.test(unitLabel)) continue;
    out.push({
      units: unitLabel.split(/[,\s]+/).filter((u) => /^\d/.test(u)).map((u) => u.toUpperCase()),
      unitLabel,
      tenant: ci.tenant >= 0 ? r[ci.tenant] || "" : "",
      leaseFrom: ci.from >= 0 ? (r[ci.from] || "").slice(0, 10) : "",
      leaseTo: ci.to >= 0 ? (r[ci.to] || "").slice(0, 10) : "",
      deposit: Number(String(r[ci.dep] ?? "").replace(/[^\d.-]/g, "")) || 0,
    });
  }
  return { fileName: pick.name, asOf, rows: out };
}

/** Row for a suite ("3550, 3552, 3554" matches on any of its units). */
export function findRentRollRow(rr: RentRoll, suite: string): RentRollRow | null {
  const want = suite.split(/[,\s]+/).filter((u) => /^\d/.test(u)).map((u) => u.toUpperCase());
  return rr.rows.find((row) => want.some((u) => row.units.includes(u))) || null;
}

/**
 * Name / unit checks: does a lease document really belong to the tenant and unit its file name
 * (or the deal, or the master sheet) says? Used when extracting a lease in Step 2 and before
 * filing a signed copy, so a lease saved under the wrong name is caught.
 */

const STOP = new Set([
  "llc", "inc", "co", "ltd", "corp", "corporation", "company", "the", "dba", "and", "of", "a", "an",
  "pllc", "lp", "llp", "incorporated", "limited", "us", "u", "s", "usa", "group",
]);

export function nameTokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/\b(d\s*\/?\s*b\s*\/?\s*a)\b/g, " ")
    .replace(/\./g, "")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t.length > 1 && !STOP.has(t));
}

const tokMatch = (a: string, b: string) =>
  a === b ||
  (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) ||
  (a.length >= 6 && b.length >= 6 && a.slice(0, 6) === b.slice(0, 6));

/** True when two tenant names plausibly refer to the same tenant ("WINDMILL PLUMB" ~ "Windmill Plumbing, LLC"). */
export function namesMatch(a?: string, b?: string): boolean {
  const A = nameTokens(a || "");
  const B = nameTokens(b || "");
  if (!A.length || !B.length) return true; // nothing to compare
  const [short, long] = A.length <= B.length ? [A, B] : [B, A];
  const hits = short.filter((t) => long.some((u) => tokMatch(t, u))).length;
  return hits / short.length >= 0.5;
}

/** Suite numbers in a string: "Unit 3506, 3508A - …" -> ["3506", "3508A"]. Years (19xx/20xx) are ignored. */
export function unitsIn(s?: string): string[] {
  const found = (s || "").match(/\b\d{4}[A-Za-z]?\b/g) || [];
  return [...new Set(found.map((u) => u.toUpperCase()).filter((u) => !/^(19|20)\d\d$/.test(u)))];
}

const baseUnit = (u: string) => u.replace(/[A-Z]$/, "");
function unitsOverlap(a: string[], b: string[]): boolean {
  return a.some((x) => b.some((y) => x === y || baseUnit(x) === baseUnit(y)));
}

/** "Unit 3506, 3508A - Donkey LLC - Executed Lease (2025).pdf" -> { units, tenant: "Donkey LLC" } */
export function parseLeaseFileName(name: string): { units: string[]; tenant: string } {
  const base = name.replace(/\.[a-z0-9]+$/i, "");
  const parts = base.split(/\s+-\s+/);
  if (/^unit\s/i.test(parts[0]) && parts.length >= 2) {
    return { units: unitsIn(parts[0]), tenant: parts[1].trim() };
  }
  const units = unitsIn(base);
  const tenant = base
    .replace(/\b\d{4}[A-Za-z]?\b/g, " ")
    .replace(/\b(unit|suite|fx|executed|lease|signed|draft|v\d+|completed|docusign|amendment|first|second|third|copy|final|scan|pdf)\b/gi, " ")
    .replace(/[()[\]_,-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { units, tenant };
}

export interface Identity {
  tenant?: string;
  units?: string[];
}

/**
 * Compare what a document says (found) with what we expected (from its file name, the deal or the
 * master sheet). Returns a plain-English warning, or null when they agree.
 */
export function identityWarning(label: string, expected: Identity, found: Identity): string | null {
  const fu = (found.units || []).map((u) => u.toUpperCase());
  const eu = (expected.units || []).map((u) => u.toUpperCase());
  const foundDesc = `${found.tenant || "another tenant"}${fu.length ? ` (Unit ${fu.join(", ")})` : ""}`;
  const expDesc = `${expected.tenant || "the expected tenant"}${eu.length ? ` (Unit ${eu.join(", ")})` : ""}`;
  if (found.tenant && expected.tenant && !namesMatch(found.tenant, expected.tenant)) {
    return `${label} is actually the lease for ${foundDesc}, not ${expDesc}.`;
  }
  if (fu.length && eu.length && !unitsOverlap(fu, eu)) {
    return `${label} is for Unit ${fu.join(", ")}, not Unit ${eu.join(", ")}${found.tenant ? ` (tenant in the document: ${found.tenant})` : ""}.`;
  }
  return null;
}

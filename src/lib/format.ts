/** Local calendar date as YYYY-MM-DD (not UTC, so "today" matches the user's clock). */
export function ymd(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function parseYmd(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(s: string, n: number): string {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}

export function dayLabel(s: string): string {
  const today = ymd();
  if (s === today) return "Today";
  if (s === addDays(today, -1)) return "Yesterday";
  if (s === addDays(today, 1)) return "Tomorrow";
  return parseYmd(s).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

export function shortDate(s: string): string {
  return parseYmd(s).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

/** 135 -> "135", 27.5 -> "27.5" */
export function num(n: number, digits = 1): string {
  const f = Math.pow(10, digits);
  return String(Math.round(n * f) / f);
}

export function repRange(min: number, max: number | null, toFailure: boolean): string {
  if (toFailure) return `${min}–failure`;
  if (max == null || max === min) return String(min);
  return `${min}–${max}`;
}

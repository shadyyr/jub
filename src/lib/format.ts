/** Local calendar date as YYYY-MM-DD (not UTC, so "today" matches the user's clock). */
export function ymd(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** A date that is really on the calendar: "2026-02-30" is not. */
export const isYmd = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && ymd(parseYmd(s)) === s;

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

/** "Dec 28", where there is no room for the weekday. */
export function monthDay(s: string): string {
  return parseYmd(s).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** What a number box accepts while typing. Some keypads only offer a decimal comma, and recipes use "1 1/2". */
export const numberChars = (s: string) => s.replace(/[^\d.,/ ]/g, "");

/** Reads a typed number: "1.5", "1,5" and "1 1/2" are one and a half, "1,000" is a thousand. NaN if it is not a number. */
export function typedNumber(s: string): number {
  const t = s.trim();
  if (t === "") return NaN;
  const fraction = t.match(/^(?:(\d+)\s+)?(\d+)\s*\/\s*([1-9]\d*)$/);
  if (fraction) return Number(fraction[1] ?? 0) + Number(fraction[2]) / Number(fraction[3]);
  if (/^[1-9]\d{0,2}(,\d{3})+(\.\d*)?$/.test(t)) return Number(t.replace(/,/g, ""));
  return Number(t.replace(",", "."));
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

/** "Dec 8 – 14", or "Dec 29 – Jan 4" across a month. Short enough for a phone header. */
export function dateRange(from: string, to: string): string {
  const a = parseYmd(from);
  const b = parseYmd(to);
  const month = (d: Date) => d.toLocaleDateString(undefined, { month: "short" });
  return month(a) === month(b)
    ? `${month(a)} ${a.getDate()} – ${b.getDate()}`
    : `${month(a)} ${a.getDate()} – ${month(b)} ${b.getDate()}`;
}

/** Which week a date falls in, where week 1 is the seven days from `start`. */
export function weekNumber(start: string, date: string): number {
  return Math.floor(Math.round((parseYmd(date).getTime() - parseYmd(start).getTime()) / 86_400_000) / 7) + 1;
}

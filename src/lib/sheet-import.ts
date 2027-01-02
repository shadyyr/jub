import { addDays, parseYmd, typedNumber, ymd } from "./format";

// Turns a workout spreadsheet (as a grid of cell text) into a split plus logged sessions.
// Expected shape, as in a typical lifting sheet:
//   push                |          | week 1  | week 2  | ...
//   flat dumbbell press | 2 x 8-12 | 35 x 12 | 40 x 12 | ...
// A row with only a name starts a new day. Further headings lower down with other weeks carry on
// the same days, and a "Day" column beside the exercise names works too. The grid can come from pasted cells or
// from a screenshot; both go through the same reading rules.

export type Grid = string[][];

export type Target = { sets: number; repMin: number; repMax: number | null; toFailure: boolean };

export type LoggedSet = { weight: number; reps: number };

/** What weights without a unit are in. Everything is saved in pounds. */
export type Unit = "lb" | "kg";

export type CellRead =
  | { kind: "empty" }
  | { kind: "sets"; sets: LoggedSet[]; plates: boolean }
  | { kind: "injury" }
  | { kind: "unreadable" };

/**
 * What a row is. "more" is further sets for the exercise above it, "heading" is a row of column
 * titles and never shown, and "ignored" rows are shown but not imported.
 */
export type Role = "day" | "exercise" | "more" | "rest" | "ignored" | "heading";

export type Week = {
  /** The heading as written in the sheet. */
  label: string;
  /** The week's own number, which decides its order and dates. */
  number: number;
  /** The date in the heading, YYYY-MM-DD, when the columns are dated. */
  date: string | null;
};

/**
 * A sheet laid out the same way whatever it looked like: column 0 is the name, column 1 the
 * target (empty if the sheet had none), and column 2 onwards the weeks, earliest first.
 */
export type Sheet = {
  cells: Grid;
  /** One per row, decided when the sheet is first read and only changed by the user after that. */
  roles: Role[];
  weeks: Week[];
  unit: Unit;
  /** The sheet says it is in this unit, so it was not just assumed. */
  unitSaid: boolean;
  /** Sets are written "8 x 135", reps before the weight. */
  repsFirst: boolean;
  /** Said on the review when the columns are not labelled as weeks or dates and were taken as weeks. */
  unsure: string | null;
  /** The headings are dates with no year, which had to be worked out. */
  yearGuessed: boolean;
  /** Names of columns that are not brought in. */
  droppedCols: string[];
};

export const WEEK_COL = 2;

// --- Reading pasted text --------------------------------------------------------

/** Reads the quoted cell starting at `i`, or null when the quote is just a character in the text. */
function quotedCell(text: string, i: number, sep: string): { value: string; end: number } | null {
  let value = "";
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] !== '"') {
      value += text[j];
    } else if (text[j + 1] === '"') {
      value += '"';
      j++;
    } else {
      let end = j + 1;
      while (text[end] === " ") end++;
      return end >= text.length || text[end] === sep || text[end] === "\n" ? { value, end } : null;
    }
  }
  return null;
}

/**
 * Text copied from Google Sheets or Excel is tab-separated, a CSV file uses commas or semicolons.
 * Cells holding the separator, a line break or a quote come wrapped in quotes.
 */
export function parsePasted(raw: string): Grid {
  const text = raw.replace(/\r\n?/g, "\n");
  const count = (line: string, c: string) => line.replace(/"[^"]*"/g, "").split(c).length - 1;
  const first = text.split("\n").find((l) => count(l, ",") + count(l, ";") > 0) ?? "";
  const sep = text.includes("\t") ? "\t" : count(first, ";") > count(first, ",") ? ";" : ",";

  const rows: Grid = [[]];
  for (let i = 0; i <= text.length; ) {
    const quoted = text[i] === '"' ? quotedCell(text, i, sep) : null;
    let end = quoted?.end ?? i;
    if (!quoted) while (end < text.length && text[end] !== sep && text[end] !== "\n") end++;
    rows[rows.length - 1].push((quoted ? quoted.value : text.slice(i, end)).trim());
    if (text[end] === "\n") rows.push([]);
    i = end + 1;
  }
  while (rows.length && rows[rows.length - 1].every((c) => c === "")) rows.pop();
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
}

// --- Reading one cell -------------------------------------------------------------

const clean = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[×✕]/g, "x")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ");

export function parseTarget(raw: string): Target | null {
  const m = clean(raw).match(/^(\d+)\s*x\s*(\d+)(?:\s*(?:-|to)\s*(\d+|fai\w*|f))?$/);
  if (!m) return null;
  const sets = Number(m[1]);
  const first = Number(m[2]);
  if (sets < 1 || sets > 20 || first < 1 || first > 200) return null;
  const toFailure = !!m[3] && !/^\d+$/.test(m[3]);
  const second = m[3] && !toFailure ? Number(m[3]) : null;
  if (second != null && (second < 1 || second > 200)) return null;
  return {
    sets,
    repMin: second == null ? first : Math.min(first, second),
    repMax: second == null ? null : Math.max(first, second),
    toFailure,
  };
}

const LB_PER_KG = 2.20462;

type ReadSet = LoggedSet & {
  plates: boolean;
  /** A small whole number with no unit, so "3 x 10" could as well mean three sets of ten. */
  small: number | null;
};

/** Reads one set: a weight, "x", then the reps. Anything else is null rather than a guess. */
function parseSet(text: string, plateLb: number, unit: Unit): ReadSet | null {
  const parts = clean(text)
    .split("x")
    .map((p) => p.trim());
  // "3p x 25 x 12" is three plates plus 25. Any other three-part cell could mean several things.
  if (parts.length === 3 && /^\d+(?:[.,]\d+)?\s*p$/.test(parts[0]) && /^\d+(?:[.,]\d+)?$/.test(parts[1])) {
    parts.splice(0, 2, `${parts[0]}+${parts[1]}`);
  }
  if (parts.length !== 2) return null;
  const repText = parts[1].match(/^(\d+)(?:\s*reps?)?$/);
  if (!repText) return null;
  const reps = Number(repText[1]);
  let lb = 0;
  let kg = 0;
  let plates = false;
  for (const term of parts[0].split("+").map((t) => t.trim())) {
    if (/^(bw|bodyweight|body weight)$/.test(term)) continue;
    const m = term.match(/^(\d[\d.,]*|\.\d+)\s*(p|lbs?|kgs?)?$/);
    const n = m ? typedNumber(m[1]) : NaN;
    if (!Number.isFinite(n)) return null;
    if (m![2] === "p") {
      lb += n * plateLb;
      plates = true;
    } else if (m![2] ? m![2].startsWith("kg") : unit === "kg") kg += n;
    else lb += n;
  }
  const weight = kg ? Math.round((kg * LB_PER_KG + lb) * 2) / 2 : lb;
  if (reps > 200 || weight > 5000) return null;
  return { weight, reps, plates, small: /^[1-5]$/.test(parts[0]) ? Number(parts[0]) : null };
}

/** Turns "8 x 135, 8 x 140" around into "135 x 8, 140 x 8", for sheets that put the reps first. */
const weightFirst = (cell: string) =>
  cell.replace(
    /(\d+)[ \t]*(?:reps?)?[ \t]*[x×✕][ \t]*((?:bw|body ?weight|\d+(?:[.,]\d+(?!\d*[ \t]*[x×✕]))?[ \t]*(?:lbs?|kgs?|p\b)?)(?:[ \t]*\+[ \t]*\d+(?:\.\d+)?[ \t]*(?:lbs?|kgs?|p\b)?)*)/gi,
    "$2 x $1",
  );

/** The two plain numbers of a set like "8 x 135", when that is all there is to go on. */
const plainPairs = (cell: string) =>
  cell
    .split(/[\n;,]/)
    .map((part) => part.match(/^\s*(\d+(?:\.\d+)?)\s*[x×✕]\s*(\d+(?:\.\d+)?)\s*$/i))
    .filter((m) => m != null)
    .map((m) => [Number(m[1]), Number(m[2])] as const);

/**
 * Whether a sheet seems to write its sets reps first. What tells is a number that can only be a
 * weight, being more than anyone's usual reps or far more than the row aims for. "10 x 15" may be
 * either, so which of its numbers is larger only tips the scale, and never decides alone.
 */
function looksRepsFirst(sheet: Pick<Sheet, "cells" | "roles">): boolean {
  let turned = 0;
  let straight = 0;
  let sure = false;
  const heavy = new Set<number>();
  let all = 0;
  let target: Target | null = null;
  sheet.cells.forEach((row, r) => {
    if (sheet.roles[r] !== "exercise" && sheet.roles[r] !== "more") return;
    target = parseTarget(row[1]) ?? (sheet.roles[r] === "more" ? target : null);
    const aim = target;
    const fits = (n: number) => !!aim && n >= aim.repMin - 2 && n <= (aim.repMax ?? aim.repMin) + 2;
    // A few more reps than planned is a good day, not a weight.
    const isWeight = (n: number, reps: number) => reps % 1 === 0 && reps <= 30 && n > reps && (n > 30 || (fits(reps) && n > (aim!.repMax ?? aim!.repMin) + 7));
    for (const [a, b] of row.slice(WEEK_COL).flatMap(plainPairs)) {
      all++;
      if (isWeight(b, a)) {
        turned++;
        // Over 30 may be one exercise done for very high reps, such as calves. Over 60, or on a second exercise, it isn't.
        if (b > 60 || b <= 30) sure = true;
        heavy.add(r);
      }
      else if (isWeight(a, b)) straight++;
      else if (b > a) turned += 0.5;
      else if (a > b) straight += 0.5;
    }
  });
  return (sure || heavy.size > 1) && all > 1 && turned / (turned + straight) > 0.6;
}

/**
 * Reads one logged cell such as "35 x 12", "1p + 25 x 12", "BW x 10" or "injury". A cell may hold
 * several sets, split by line breaks, semicolons or commas. `plateLb` is what one "p" counts for,
 * and `target` what the row aims for, since a cell repeating it is a plan and not a logged set.
 */
export function parseCell(written: string, plateLb: number, unit: Unit = "lb", target: Target | null = null, repsFirst = false): CellRead {
  const raw = repsFirst ? weightFirst(written) : written;
  const s = clean(written);
  // A lone dash is how people write "nothing here".
  if (s === "" || s === "-") return { kind: "empty" };
  if (/^(injury|injured|hurt)$/.test(s)) return { kind: "injury" };
  const plan = target && parseTarget(s);
  if (plan && plan.sets === target.sets && (plan.repMin === target.repMin || plan.repMin === target.repMax)) return { kind: "unreadable" };
  const sets: LoggedSet[] = [];
  let plates = false;
  for (const line of raw.split(/[\n;]/)) {
    // A comma ends a set only once the set has its reps, so the one in "27,5 x 10" is a decimal.
    let pending = "";
    for (const piece of line.split(",")) {
      pending = pending ? `${pending},${piece}` : piece;
      if (!/x\s*\d+(\s*reps?)?\s*$/.test(clean(pending))) continue;
      const set = parseSet(pending, plateLb, unit);
      // With a target of three sets, "5 x 12" can only be a weight.
      if (!set || (set.small != null && (!target || target.sets === set.small))) return { kind: "unreadable" };
      sets.push({ weight: set.weight, reps: set.reps });
      plates ||= set.plates;
      pending = "";
    }
    if (pending.trim() !== "") return { kind: "unreadable" };
  }
  return sets.length ? { kind: "sets", sets, plates } : { kind: "unreadable" };
}

// --- Reading headings -------------------------------------------------------------

/** A heading without the unit it may carry, as in "Week 3 (kg)". */
const heading = (s: string) => clean(s).replace(/[\s,-]*\(?\b(?:kgs?|lbs?|kilos?|pounds?)\b\)?\s*$/, "");

/** "Week 3", "wk 3", "W3" or "Week 3 (Jan 5)". */
function weekHeading(s: string): { number: number; rest: string } | null {
  const m = heading(s).match(/^(?:week|wk|w)\.?\s*#?(\d{1,3})(?![\da-z/])(.*)$/);
  // "Week 1-4" is a stretch of weeks, which begins with the first.
  return m ? { number: Number(m[1]), rest: m[2].replace(/^\s*(?:-|to)\s*\d{1,3}$/, "").replace(/^[\s:(-]+|[\s)]+$/g, "") } : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?\\.?";

/** A date as written: one or two readings of it, since 5/1 is May 1 in some places and 5 January in others. */
type DateText = { year: number | null; readings: { month: number; day: number }[]; monthFirst: boolean };

function dateHeading(s: string): DateText | null {
  const text = heading(s)
    .replace(/^(?:(?:week|wk|w)\s*(?:of|starting|beginning|commencing|from)|w\/c|starting)[\s:]+/, "")
    .replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/, "")
    // "Jan 5 - Jan 11" is the week that starts on Jan 5.
    .replace(/\s+(-|to)\s+.*$/, "");
  const year = (y?: string) => (y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null);
  const one = (y: number | null, month: number, day: number): DateText | null =>
    month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { year: y, readings: [{ month, day }], monthFirst: true } : null;
  let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return one(Number(m[1]), Number(m[2]), Number(m[3]));
  m = text.match(new RegExp(`^${MONTH}[\\s-]*(\\d{1,2})(?:st|nd|rd|th)?(?:-\\d{1,2})?(?:,?\\s*(\\d{4}))?$`));
  if (m) return one(year(m[3]), MONTHS.indexOf(m[1]) + 1, Number(m[2]));
  m = text.match(new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*${MONTH}(?:[,\\s-]*(\\d{4}|\\d{2}))?$`));
  if (m) return one(year(m[3]), MONTHS.indexOf(m[2]) + 1, Number(m[1]));
  m = text.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?:-\d{1,2}\/\d{1,2})?$/) ?? text.match(/^(\d{1,2})[-.](\d{1,2})[-.](\d{4})$/);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a < 1 || b < 1 || a > 31 || b > 31 || (a > 12 && b > 12)) return null;
  const readings = [];
  if (a <= 12) readings.push({ month: a, day: b });
  if (b <= 12 && a !== b) readings.push({ month: b, day: a });
  return { year: year(m[3]), readings, monthFirst: a <= 12 };
}

export const daysBetween = (a: string, b: string) => Math.round((parseYmd(b).getTime() - parseYmd(a).getTime()) / 86_400_000);

/**
 * Works out the real dates of date headings, filling in the year where none is written. `logged`
 * says which of them have sets, and so are in the past.
 */
function resolveDates(heads: DateText[], today: string, logged: boolean[]): string[] {
  const at = (year: number, r: { month: number; day: number }) => ymd(new Date(year, r.month - 1, r.day));
  const thisYear = Number(today.slice(0, 4));
  const known = heads.findIndex((h) => h.year);
  const read = (dayFirst: boolean) => {
    const parts = heads.map((h) => (dayFirst && h.monthFirst ? h.readings[1] : undefined) ?? h.readings[0]);
    // Starting from a date that has its year, each of the others is the one nearest to its neighbour.
    const from = Math.max(0, known);
    const fill = (first: number) => {
      const out: string[] = Array(heads.length).fill("");
      const one = (i: number, near: string) => {
        const year = heads[i].year;
        const years = year ? [year] : near ? [-1, 0, 1].map((n) => Number(near.slice(0, 4)) + n) : [first];
        const options = years.map((y) => at(y, parts[i]));
        out[i] = near ? options.reduce((a, b) => (Math.abs(daysBetween(near, b)) < Math.abs(daysBetween(near, a)) ? b : a)) : options[0];
      };
      for (let i = from; i < heads.length; i++) one(i, i === from ? "" : out[i - 1]);
      for (let i = from - 1; i >= 0; i--) one(i, out[i + 1]);
      return out;
    };
    if (known >= 0) return fill(thisYear);
    // With no year anywhere, it is the latest one that puts nothing logged after today. A few weeks
    // past it are let through: people fill in the numbers they are aiming for, and those are left out.
    const ahead = addDays(today, 21);
    for (let year = thisYear + 1; ; year--) {
      const out = fill(year);
      const done = out.filter((_, i) => logged[i] || !logged.includes(true)).sort();
      if ((done[0] <= today && (!logged.includes(true) || done[done.length - 1] <= ahead)) || year < thisYear - 2) return out;
    }
  };
  /** The usual number of days between one heading and the next. */
  const gap = (ds: string[]) => ds.slice(1).map((d, i) => Math.abs(daysBetween(ds[i], d))).sort((a, b) => a - b)[Math.floor((ds.length - 1) / 2)] ?? 0;
  const usual = read(false);
  if (heads.some((h) => h.readings.length < 2 && !h.monthFirst)) return read(true);
  if (!heads.every((h) => h.readings.length === 2 || h.readings[0].month === h.readings[0].day)) return usual;
  // Workouts are days or weeks apart, so 1/12, 8/12, 15/12 only makes sense read day first.
  const other = read(true);
  return gap(usual) > 14 && gap(other) > 1 && gap(other) <= 14 ? other : usual;
}

/** Splits a name such as "12/1/2026 Push" or "Push - 12/1" into the date and the rest. */
function datedName(name: string): { date: string; rest: string } | null {
  const words = name.trim().split(/\s+/);
  const trim = (x: string[]) => x.join(" ").replace(/^[\s\-–—:,|(]+|[\s\-–—:,|(]+$/g, "");
  for (let n = Math.min(4, words.length - 1); n > 0; n--) {
    for (const [date, rest] of [
      [trim(words.slice(0, n)).replace(/\)$/, ""), trim(words.slice(n))],
      [trim(words.slice(-n)).replace(/\)$/, ""), trim(words.slice(0, -n))],
    ]) {
      if (/[a-z]/i.test(rest) && dateHeading(date)) return { date, rest };
    }
  }
  return null;
}

// --- Laying the sheet out ---------------------------------------------------------

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const WEEKDAY = "(?:sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)";

/** The weekday a day is named after, as in "Monday - Push" or "Push (Mon)", 0 for Sunday. */
export function weekdayOf(name: string): number | null {
  const s = clean(name);
  const found = [
    ...(s.match(new RegExp(`^${WEEKDAY}\\b`)) ?? []),
    ...(s.match(new RegExp(`\\(${WEEKDAY}\\)`)) ?? []),
    ...(s.match(new RegExp(`\\b(?:${WEEKDAYS.join("|")})\\b`, "g")) ?? []),
  ].map((x) => WEEKDAYS.findIndex((d) => d.startsWith(x.replace(/\W/g, "").slice(0, 3))));
  return found[0] ?? null;
}

/** "Mon/Thu": one day of the split for two days of the week. */
const TWO_WEEKDAYS = new RegExp(`^${WEEKDAY}\\s*(?:[/&+,]|and)\\s*${WEEKDAY}\\b`);
/** A day known only by its place, such as "Tuesday" or "Day 2", with the name of it maybe on the next row. */
const LABEL = new RegExp(`^(?:${WEEKDAY}|day\\s*\\d+)[:.]?$`);
/** A round of weeks that starts counting from 1 again. */
const ROUND = /^(?:meso)?(?:cycle|block|phase)\s*[\divx]+\b/;

const REST = new RegExp(`^(?:(?:${WEEKDAY}|day\\s*\\d+)[\\s\\-:,.(]*)?(?:rest|off|day off)(?:\\s*days?)?\\)?(?:\\s*[-:(/](?!.*(?:\\d|between|sets?\\b)).*)?$`);
/** Words that title a column and are never the name of a day or exercise. */
const TITLE = /^(exercises?|movements?|lifts?|names?|workouts?|days?|date|weeks?)$/;
const COLUMN = /^(#|sets?|reps?|rep range|sets?\s*[x/&]\s*reps?|sets and reps|target|goal|weight|load|notes?|rpe|rir)$/;
/** Titles of a column that says which day, week or date the exercises beside it belong to. */
const GROUP_TITLE = /^(?:(?:training|workout)\s*)?(?:days?|workouts?|splits?|sessions?|routines?|dates?|weeks?|wks?)$/;
/** What an exercise works, which is only its day when nothing else says which day it is. */
const MUSCLE_TITLE = /^(?:(?:target\s*)?muscles?(?:\s*groups?)?|groups?|body\s*parts?|area|category|type)$/;
const EXERCISE_TITLE = /^(exercises?|movements?|lifts?)(\s*names?)?$/;
/** A remark among the exercises rather than the start of a day. */
const REMARK = /^[(*"]|^(?:super ?sets?|giant ?sets?|tri ?sets?|circuit|warm[- ]?up|cool ?down|notes?|tips?|finisher|rest)\b/;
/** Rows kept beside the workouts that are not exercises. */
const MEASURE = /^(?:body ?weight|bw|total|volume|notes?|comments?|rpe|duration|time|calories|sleep|average|avg)\b(?!.*\b(?:squats?|dips?|rows?|lunges?))/;
/** An exercise by its name, for one that was listed but never logged. */
const LIFT = /^(?!.*(?:\bday\b| - |:)).+\s(?:press|curls?|raises?|rows?|squats?|deadlifts?|pull-?ups?|chin-?ups?|push-?ups?|pulldowns?|pushdowns?|fl(?:y|ies|yes)|extensions?|dips?|lunges?|crunch(?:es)?|planks?|shrugs?|thrusts?|kickbacks?|face pulls?)$|^face pulls?$/;
/** A day that says which one it is. */
const NUMBERED = new RegExp(`^(?:${WEEKDAY}|day\\s*\\d+)\\b`);
/** Something done on a day of its own that is rarely logged as sets. */
const ACTIVITY = new RegExp(`^(?:${WEEKDAY}\\b|day\\s*\\d+|cardio|conditioning|mobility|stretch|yoga|pilates|hiit|run|walk|swim|bike|cycl|row(?:ing)?\\b|hike|sports?|active)`);
const setHeading = (s: string) => /^set\s*#?\s*\d+$/.test(heading(s));
const isSets = (s: string) => {
  const read = parseCell(s, 45);
  return read.kind === "sets" || !!parseTarget(s);
};

/** The spreadsheet's own letter for a column. */
const letter = (c: number): string => (c >= 26 ? letter(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + (c % 26));

/**
 * Puts the exercise names first. Columns before them, such as "Day" or "Week", are said once and
 * hold for the rows below, so each new value becomes a row of its own. `from` is where each
 * remaining column was in the sheet, and `dropped` names columns of something else, like an order.
 */
function namesFirst(grid: Grid): { rows: Grid; from: number[]; dropped: string[] } {
  const width = Math.max(0, ...grid.map((r) => r.length));
  const used = Array.from({ length: width }, (_, c) => c).filter((c) => grid.some((r) => (r[c] ?? "").trim() !== ""));
  const titled = grid.findIndex((r) => r.some((c) => EXERCISE_TITLE.test(heading(c))));
  const named = titled >= 0 && !grid.slice(0, titled).some((r) => r.some(isSets)) ? grid[titled].findIndex((c) => EXERCISE_TITLE.test(heading(c))) : -1;
  const nameCol = named >= 0 ? named : (used[0] ?? 0);
  const left = used.filter((c) => c < nameCol);
  const titleOf = (c: number) => heading(grid[titled][c] ?? "");
  const alone = (r: number, c: number) => r > titled && (grid[r][c] ?? "").trim() !== "" && used.every((x) => x === c || (grid[r][x] ?? "").trim() === "");
  const groups = left.filter((c) => {
    if (titleOf(c)) return GROUP_TITLE.test(titleOf(c));
    return grid.slice(titled + 1).some((r) => /[a-z]{3}/i.test(r[c] ?? "") || dateHeading(r[c] ?? ""));
  });
  const muscles = left.filter((c) => MUSCLE_TITLE.test(titleOf(c)) && !grid.some((_, r) => alone(r, c)));
  const before = groups.length ? groups : muscles;
  const dropped = left.filter((c) => !before.includes(c)).map((c) => (grid[titled][c] ?? "").trim() || `column ${letter(c)}`);
  const from = [nameCol, ...used.filter((c) => c > nameCol)];
  const rows: Grid = [];
  const now = new Map<number, string>();
  grid.forEach((row, r) => {
    const at = (c: number) => (row[c] ?? "").trim();
    let day = "";
    // The name of a day may stand alone in a column that is otherwise left out.
    const lone = left.find((c) => !before.includes(c) && alone(r, c));
    if (lone !== undefined) rows.push([at(lone), ...from.slice(1).map(() => "")]);
    for (const c of before) {
      const value = at(c);
      if (r <= titled || value === "") {
        // A title above the table may sit in one of these columns.
        if (r < titled && value && !at(nameCol)) rows.push([value, ...from.slice(1).map(() => "")]);
        continue;
      }
      if (EXERCISE_TITLE.test(heading(at(nameCol))) || clean(value) === now.get(c)) continue;
      now.set(c, clean(value));
      before.filter((x) => x > c).forEach((x) => now.delete(x));
      const counted = /^\d+$/.test(value) ? (/^(week|wk)s?$/.test(titleOf(c)) ? "Week " : "Day ") : "";
      rows.push([counted + value, ...from.slice(1).map(() => "")]);
      day = value;
    }
    // "Tuesday" beside "Rest" is one rest day and not a day with a rest day after it.
    if (day && REST.test(clean(at(nameCol)))) rows[rows.length - 1][0] = `${day} - ${at(nameCol)}`;
    else rows.push(from.map(at));
  });
  return { rows, from, dropped };
}

/** Puts a weight and its reps together where the sheet has a column for each. */
function joinWeightAndReps(grid: Grid, unit: Unit): Grid {
  const isWeight = (s: string) => /^(?:weight|load|kgs?|lbs?)(?:\s*\(?(?:kgs?|lbs?)\)?)?$/.test(clean(s));
  const head = grid.findIndex((row) => row.some((c, i) => i > 0 && isWeight(c) && /^reps?$/.test(clean(row[i + 1] ?? ""))));
  // "Sets, Weight, Reps" is a count of equal sets, which is for the user to spell out.
  if (head < 0 || grid[head].some((c) => clean(c) === "sets")) return grid;
  const pairs = grid[head].map((_, i) => i).filter((i) => i > 0 && isWeight(grid[head][i]) && /^reps?$/.test(clean(grid[head][i + 1] ?? "")));
  return grid.map((row, r) => {
    if (r < head) return row;
    const out = [...row];
    for (const c of pairs) {
      const [weight, reps] = [row[c], row[c + 1]];
      // With a column of its own there is no doubt that "5" is a weight.
      const sure = /^[1-5]$/.test(weight) ? `${weight} ${unit}` : weight;
      out[c] = r === head ? "" : weight && reps ? `${sure} x ${reps}` : weight || reps;
      out[c + 1] = "";
    }
    return out;
  });
}

/**
 * Gives "Tuesday" or "Day 2" the name on the row below it, as in "Day 2" over "Push" or "Tuesday"
 * over "Rest", so that they are one day. Where days are labelled like that, any other names among
 * the exercises are parts of the day. Their rows are in `parts`.
 */
function joinLabels(grid: Grid): { rows: Grid; parts: Set<number> } {
  const nameOnly = (r: number) => grid[r][0] !== "" && grid[r].slice(1).every((c) => c === "");
  const isLabel = (r: number) => LABEL.test(clean(grid[r][0])) && !grid[r].some(isSets);
  const isMark = (r: number) => isLabel(r) || (nameOnly(r) && (NUMBERED.test(clean(grid[r][0])) || !!weekHeading(grid[r][0]) || !!dateHeading(grid[r][0]) || ROUND.test(clean(grid[r][0]))));
  const labels = grid.map((_, r) => r).filter(isLabel);
  const names = new Map<number, string>();
  const gone = new Set<number>();
  const marked = new Set<number>();
  for (const label of labels) {
    let next = label + 1;
    while (next < grid.length && grid[next].every((c) => c === "")) next++;
    const others: number[] = [];
    for (let r = next; r < grid.length && !isMark(r); r++) {
      if (!nameOnly(r)) continue;
      if (REST.test(clean(grid[r][0]))) {
        if (r === next) others.push(r);
        break;
      }
      if (!REMARK.test(clean(grid[r][0]))) others.push(r);
    }
    if (others[0] === next && (others.length === 1 || ACTIVITY.test(clean(grid[next][0])))) {
      names.set(label, `${grid[label][0].replace(/[:.]$/, "")} - ${grid[next][0]}`);
      gone.add(next);
      others.shift();
    }
    if (labels.length > 1) others.filter((r) => !LIFT.test(clean(grid[r][0]))).forEach((r) => marked.add(r));
  }
  const rows: Grid = [];
  const parts = new Set<number>();
  grid.forEach((row, r) => {
    if (gone.has(r)) return;
    if (marked.has(r)) parts.add(rows.length);
    rows.push(names.has(r) ? [names.get(r)!, ...row.slice(1)] : row);
  });
  return { rows, parts };
}

/** Gives the date or week in a name a row of its own: "Push - 12/1" is a workout on 12/1 called Push. */
function datesFirst(grid: Grid): Grid {
  const across = grid.some((row) => !row.some(isSets) && row.slice(1).some((c) => weekHeading(c) || dateHeading(c)));
  if (across) return grid;
  return grid.flatMap((row) => {
    if (!row[0] || row.slice(1).some((c) => c !== "")) return [row];
    const only = (name: string) => [name, ...row.slice(1)];
    const week = weekHeading(row[0]);
    if (week) {
      const name = !week.rest || dateHeading(week.rest) ? "" : row[0].replace(/^\s*\S*?\s*#?\d+[\s:\-–—]*/, "");
      return /^[a-z]/i.test(name) ? [only(`Week ${week.number}`), only(name)] : [row];
    }
    const dated = dateHeading(row[0]) ? null : datedName(row[0]);
    return dated ? [only(dated.date), only(dated.rest)] : [row];
  });
}

/** Which week each group of columns holds, from one heading row until the next. */
type Columns = { week: number; cols: number[] }[];
type Row = { role: Role; name: string; target: string; logged: Map<number, string>; part: number };
/** A day, or the rows before the first one. */
type Block = { weeks: Set<number>; rows: Row[] };

/** Finds the weeks, the targets and the names in a grid, and decides what each row is. */
export function readSheet(raw: Grid, today: string = ymd()): Sheet {
  const { rows: named, from, dropped } = namesFirst(raw);
  const said = unitOf(named);
  const { rows: grid, parts } = joinLabels(datesFirst(joinWeightAndReps(named, said ?? "lb")));
  const at = (r: number, c: number) => grid[r]?.[c] ?? "";
  const cols = from.map((_, c) => c).slice(1);
  const rowsWhere = (test: (r: number) => boolean) => grid.map((_, r) => r).filter(test);
  const hasSets = grid.map((_, r) => cols.some((c) => isSets(at(r, c))));
  const firstSets = hasSets.includes(true) ? hasSets.indexOf(true) : grid.length;
  const blank = (r: number) => cols.every((c) => at(r, c) === "");

  // --- Which rows are headings, and for which weeks.
  type Entry = { col: number; label: string; number: number | null; date: DateText | null };
  const entriesOf = (r: number): Entry[] =>
    hasSets[r]
      ? []
      : cols.flatMap((col) => {
          const week = weekHeading(at(r, col));
          const date = dateHeading(week ? week.rest : at(r, col));
          return week || date ? [{ col, label: at(r, col), number: week?.number ?? null, date }] : [];
        });
  const all = grid.map((_, r) => entriesOf(r));
  const numbered = all.some((es) => es.some((e) => e.number != null));
  const heads = new Map<number, Entry[]>();
  let headings = rowsWhere((r) => all[r].some((e) => (numbered ? e.number != null : e.date)));
  if (numbered) headings.forEach((r) => heads.set(r, all[r].filter((e) => e.number != null)));
  else {
    headings = headings.filter((r) => {
      if (r < firstSets) return true;
      // Lower down, every cell under a dated column has to be a date: "12/10" can also be reps.
      const first = headings[0] < firstSets ? all[headings[0]] : [];
      return first.length > 0 && all[r].length * 2 >= first.length && cols.every((c) => at(r, c) === "" || all[r].some((e) => e.col === c) || COLUMN.test(heading(at(r, c))));
    });
    headings.forEach((r) => heads.set(r, all[r]));
  }
  // Above the table, a title may hold a date too. The real headings are the fullest row.
  const top = headings.filter((r) => r < firstSets);
  const fullest = Math.max(0, ...top.map((r) => heads.get(r)!.length));
  for (const r of top) if (heads.get(r)!.length < fullest) heads.delete(r);
  if (top.length > 1 && fullest === 1) top.slice(0, -1).forEach((r) => !grid[r][0] || blank(r) || heads.delete(r));
  headings = headings.filter((r) => heads.has(r));
  const dateRows = new Set<number>();
  if (numbered) {
    // "Week 1, Week 2" with a row of dates right under or over it.
    for (const r of headings) {
      for (const near of [r + 1, r - 1]) {
        const own = heads.get(r)!;
        const dates = own.map((e) => all[near]?.find((x) => x.col === e.col && x.number == null)?.date ?? null);
        if (own.every((e) => !e.date) && dates.every((d) => d)) {
          heads.set(r, own.map((e, i) => ({ ...e, date: dates[i] })));
          dateRows.add(near);
        }
      }
    }
  }

  // With no weeks across the top they may run down the side, or the columns may be plain 1, 2, 3.
  const subheading = (r: number) => !blank(r) && cols.every((c) => at(r, c) === "" || setHeading(at(r, c)) || COLUMN.test(heading(at(r, c))) || TITLE.test(heading(at(r, c))));
  const side = new Map<number, Entry>();
  let plain = -1;
  if (!headings.length) {
    for (const r of rowsWhere((x) => (blank(x) || subheading(x)) && at(x, 0) !== "")) {
      const week = weekHeading(at(r, 0));
      const date = dateHeading(week ? week.rest : at(r, 0));
      if (week || date) side.set(r, { col: 0, label: at(r, 0), number: week?.number ?? null, date });
    }
    if ([...side.values()].some((e) => e.number != null)) for (const [r, e] of side) if (e.number == null) side.delete(r);
    if (!side.size) {
      plain = grid.slice(0, firstSets).findIndex((_, r) => {
        const nums = cols.filter((c) => /^\d{1,2}$/.test(at(r, c)));
        return nums.length > 1 && nums.every((c, i) => Number(at(r, c)) === i + 1);
      });
    }
  }
  const titles = grid.findIndex((_, r) => subheading(r));
  const setRow = grid.findIndex((_, r) => cols.some((c) => setHeading(at(r, c))) && subheading(r));
  // Headings of some other kind, like "Session 1", have to be taken as weeks, and the review says so.
  const other = headings.length || side.size || plain >= 0 || titles >= 0 ? -1 : grid.findIndex((_, r) => r < firstSets && !blank(r) && !cols.some((c) => /^[\d.,\s]+$/.test(at(r, c))));
  const titleRow = headings[0] ?? (plain >= 0 ? plain : titles >= 0 ? titles : other);
  const title = (c: number) => (titleRow >= 0 ? heading(at(titleRow, c)) : "");

  // --- The target: the column outside the weeks that reads most like "3 x 8-12". There may be none.
  const inWeeks = new Set([...headings.flatMap((r) => heads.get(r)!.map((e) => e.col)), ...(plain >= 0 ? cols.filter((c) => /^\d{1,2}$/.test(at(plain, c))) : [])]);
  const spare = cols.filter((c) => !inWeeks.has(c) && !(setRow >= 0 && setHeading(at(setRow, c))));
  const saysTarget = (c: number) => /\b(sets|reps?|target|goal)\b/.test(title(c));
  const score = (c: number) => {
    const sets = grid.map((_, r) => parseTarget(at(r, c))?.sets).filter((n) => n != null);
    // Without a heading, "10 x 12, 15 x 12" is light weights and not ten or fifteen sets.
    return saysTarget(c) || (Math.max(0, ...sets) <= 6 && new Set(sets).size < 4) ? sets.length : 0;
  };
  const setsCol = spare.find((c) => title(c) === "sets") ?? -1;
  const repsCol = spare.find((c) => /^rep(s|etitions)?( range)?$/.test(title(c))) ?? -1;
  const splitTarget = setsCol >= 0 && repsCol >= 0;
  let targetCol = -1;
  if (inWeeks.size) {
    for (const c of spare) if (score(c) > (targetCol < 0 ? 0 : score(targetCol))) targetCol = c;
    if (targetCol < 0) targetCol = spare.find(saysTarget) ?? -1;
  } else if (spare.length && (score(spare[0]) * 2 > grid.filter((_, r) => at(r, spare[0]) !== "" && r !== titleRow).length || saysTarget(spare[0]))) {
    targetCol = spare[0];
  }
  const isTarget = (c: number) => (splitTarget ? c === setsCol || c === repsCol : c === targetCol);
  const targetOf = (r: number) => {
    if (!splitTarget) return targetCol < 0 ? "" : at(r, targetCol);
    return at(r, setsCol) && at(r, repsCol) ? `${at(r, setsCol)} x ${at(r, repsCol)}` : at(r, setsCol) || at(r, repsCol);
  };

  // --- Every week in the sheet, and the columns that hold it from each heading row on.
  const weeks: Week[] = [];
  const sections = new Map<number, Columns>();
  const droppedCols: string[] = [...dropped];
  const kept = new Set<number>();
  const addWeek = (week: Week) => {
    const same = weeks.findIndex((w) => (week.date && w.date ? w.date === week.date : w.number === week.number));
    return same >= 0 ? same : weeks.push(week) - 1;
  };
  // "Cycle 2" starts counting its weeks from 1 again, after those of the first.
  const rounds = rowsWhere((r) => blank(r) && ROUND.test(clean(at(r, 0))));
  if (rounds.length > 1) {
    const length = Math.max(0, ...[...heads.values(), ...[...side.values()].map((e) => [e])].flat().map((e) => e.number ?? 0));
    const later = (r: number, e: Entry): Entry => {
      const round = rounds.findLast((x) => x < r);
      const before = round === undefined ? 0 : rounds.indexOf(round);
      return before && e.number != null ? { ...e, number: e.number + before * length, label: `${e.label} (${at(round!, 0)})` } : e;
    };
    for (const [r, es] of heads) heads.set(r, es.map((e) => later(r, e)));
    for (const [r, e] of side) side.set(r, later(r, e));
  }
  // Weeks of the calendar go back to 1 after New Year, and come after week 52 all the same.
  const pastNewYear = (es: Entry[]) => {
    let before = 0;
    return es.map((e, i) => {
      const last = es[i - 1]?.number ?? 0;
      if (e.number === 1 && (last === 52 || last === 53)) before = last;
      return before && e.number != null ? { ...e, number: e.number + before } : e;
    });
  };
  for (const [r, es] of heads) heads.set(r, pastNewYear(es));
  const down = [...side.keys()];
  pastNewYear([...side.values()]).forEach((e, i) => side.set(down[i], e));
  const marked = headings.length ? headings.flatMap((r) => heads.get(r)!) : [...side.values()];
  const starts = headings.length ? headings : [...side.keys()];
  const hasLogged = starts.flatMap((r, i) => {
    const below = grid.slice(r + 1, starts[i + 1] ?? grid.length);
    return side.has(r) ? [below.some((row) => row.slice(1).some(isSets))] : heads.get(r)!.map((e) => below.some((row) => isSets(row[e.col])));
  });
  const dated = marked.length > 0 && marked.every((e) => e.date);
  const dates = dated ? resolveDates(marked.map((e) => e.date!), today, hasLogged) : [];
  const weekOf = (e: Entry) => addWeek({ label: e.label.replace(/\s*\n\s*/g, " "), number: e.number ?? marked.indexOf(e) + 1, date: dated ? dates[marked.indexOf(e)] : null });
  const setCols = cols.filter((c) => !isTarget(c) && (setRow < 0 ? grid.some((_, r) => isSets(at(r, c))) : setHeading(at(setRow, c))));
  for (const r of headings) {
    const own: Columns = [];
    const end = headings[headings.indexOf(r) + 1] ?? grid.length;
    for (const e of heads.get(r)!) {
      const week = weekOf(e);
      if (own.some((x) => x.week === week)) {
        droppedCols.push(`the second ${e.label}`);
        kept.add(e.col);
        continue;
      }
      const group = [e.col];
      // An unlabelled column of sets to the right of a week holds more sets of that week.
      // Every week has as many, so one more after the last is something else, like a best set.
      const all = heads.get(r)!;
      const room = all.length > 1 ? all[1].col - all[0].col : cols.length;
      for (let i = cols.indexOf(e.col) + 1; i < cols.indexOf(e.col) + room && i < cols.length; i++) {
        const c = cols[i];
        const more = (at(r, c) === "" || setHeading(at(r, c))) && !isTarget(c) && !all.some((x) => x.col === c);
        if (!more || !grid.slice(r, end).some((row) => isSets(row[c]))) break;
        group.push(c);
      }
      group.forEach((c) => kept.add(c));
      own.push({ week, cols: group });
    }
    sections.set(r, own);
  }
  for (const [r, e] of side) sections.set(r, [{ week: weekOf(e), cols: setCols }]);
  if (!sections.size) {
    const week = (i: number, own = "") => addWeek({ label: own || `Week ${i + 1}`, number: i + 1, date: null });
    // "Set 1, Set 2, Set 3" are the sets of one workout. With no headings at all, every column is taken as a week.
    const groups = plain >= 0 ? [...inWeeks].map((c) => [c]) : setRow >= 0 ? [setCols] : spare.filter((c) => !isTarget(c) && !COLUMN.test(title(c))).map((c) => [c]);
    sections.set(-1, groups.map((g, i) => ({ week: week(i, other >= 0 ? at(other, g[0]) : ""), cols: g })));
  }
  if (!headings.length) for (const s of sections.values()) s.forEach((x) => x.cols.forEach((c) => kept.add(c)));
  for (const c of cols) if (!kept.has(c) && !isTarget(c) && grid.some((_, r) => at(r, c) !== "")) droppedCols.push((titleRow >= 0 && at(titleRow, c)) || `column ${letter(from[c])}`);

  let unsure: string | null = null;
  if (!headings.length && !side.size && plain < 0 && setRow < 0 && weeks.length > 1) {
    unsure = `${other >= 0 ? `The column headings (${weeks.map((w) => w.label).join(", ")}) aren't weeks or dates` : "The columns have no week headings"}, so each one was taken as a week. Check the dates in the table.`;
  }

  // A day's name may stand on the row above its headings, so the headings count from there.
  const startsAt = new Map<number, number>();
  for (const r of sections.keys()) {
    let up = r - 1;
    while (up >= 0 && at(up, 0) === "" && blank(up)) up--;
    const generic = !side.has(r) && r >= 0 && (at(r, 0) === "" || TITLE.test(heading(at(r, 0))));
    startsAt.set(generic && hasSets[r + 1] && up >= 0 && blank(up) && !sections.has(up) ? up : r, r);
  }

  // --- The rows, gathered under their days.
  // Line breaks inside a cell would be lost in a text box, so several sets are shown with commas.
  const oneLine = (s: string, glue: string) => s.split("\n").map((x) => x.trim()).filter(Boolean).join(glue);
  const blocks: Block[] = [{ weeks: new Set(), rows: [] }];
  let block = blocks[0];
  let part = 0;
  let columns = sections.get(-1) ?? sections.values().next().value!;
  const seen = new Set<number>();
  /** The same day further down, under headings for other weeks, is the same day and not a new one. */
  const startDay = (role: Role, name: string) => {
    const now = columns.map((x) => x.week);
    const same = now.length ? blocks.find((b) => b.rows[0]?.role === role && clean(b.rows[0].name) === clean(name) && !now.some((w) => b.weeks.has(w))) : undefined;
    if (!same) blocks.push({ weeks: new Set(), rows: [{ role, name, target: "", logged: new Map(), part }] });
    block = same ?? blocks[blocks.length - 1];
    now.forEach((w) => block.weeks.add(w));
  };
  const key = (row: Row) => `${row.role} ${clean(row.name)}`;
  let last: Row | null = null;

  grid.forEach((_, r) => {
    const starts = startsAt.get(r);
    if (starts !== undefined && !seen.has(starts)) {
      seen.add(starts);
      const next = sections.get(starts)!;
      // Exercises right under headings for other weeks belong to the first day again.
      if (part > 0 && next.some((x) => !columns.some((y) => y.week === x.week))) block = blocks[0];
      columns = next;
      part++;
      last = null;
    }
    const name = oneLine(at(r, 0), " ");
    const shown = columns.map((x) => x.cols);
    const isHead = sections.has(r) || dateRows.has(r) || r === plain || r === other || subheading(r);
    if (side.has(r)) return;
    const filled = shown.flat().map((c) => at(r, c)).filter((c) => c !== "");
    const target = isHead ? "" : oneLine(targetOf(r), " ");
    const row: Row = { role: "exercise", name, target, logged: new Map(), part };
    if (!isHead) columns.forEach((x) => row.logged.set(x.week, x.cols.map((c) => oneLine(at(r, c), ", ")).filter(Boolean).join(", ")));
    const nameOnly = isHead || (!filled.length && !parseTarget(target) && !/\d\s*(x|sets?|reps?)/.test(clean(target)));

    if (nameOnly && EXERCISE_TITLE.test(heading(name))) return;
    if (isHead && (!name || TITLE.test(heading(name)) || dateRows.has(r))) return;
    if (!name && nameOnly && !target) return;
    if (!name && nameOnly) row.role = "ignored";
    else if (!name) row.role = last && (last.role === "exercise" || last.role === "more") ? "more" : "exercise";
    else if (REST.test(clean(name)) && !target && filled.every((c) => !/\d/.test(c))) row.role = "rest";
    // Anything else over the first headings is the sheet's own title.
    else if (!isHead && !nameOnly && r < titleRow && !hasSets[r]) row.role = "ignored";
    else if (!hasSets[r] && !isHead && MEASURE.test(clean(name))) row.role = "ignored";
    else if (nameOnly) {
      // An exercise between two others that was never logged.
      const unlogged = !isHead && LIFT.test(clean(name)) && !!hasSets[r - 1] && !!hasSets[r + 1];
      row.role = unlogged ? "exercise" : parts.has(r) || rounds.includes(r) || REMARK.test(clean(name)) ? "ignored" : "day";
    }

    if (row.role === "day" || row.role === "rest") {
      startDay(row.role, name);
      last = null;
      return;
    }
    if (row.role === "ignored") {
      if (!block.rows.some((x) => x.role === "ignored" && x.name === name)) block.rows.push(row);
      return;
    }
    if (block === blocks[0]) startDay("day", "Day 1");
    // Under later headings, an exercise already listed for this day carries on in the same row.
    const old: Row | undefined =
      row.role === "more"
        ? ((next) => (next?.role === "more" && next.part < part ? next : undefined))(block.rows[block.rows.indexOf(last!) + 1])
        : block.rows.find((x) => x.part < part && key(x) === key(row));
    if (old) {
      row.logged.forEach((text, week) => old.logged.set(week, text));
      if (row.target) old.target = row.target;
      old.part = part;
      last = old;
    } else {
      if (row.role === "more") block.rows.splice(block.rows.indexOf(last!) + 1, 0, row);
      else block.rows.push(row);
      last = row;
    }
  });

  // --- A name with nothing under it is a title or a remark, unless it plainly is a day of its own.
  const isReal = (b: Block) => b.rows.some((x) => x.role === "exercise" || x.role === "more" || x.role === "rest");
  const firstReal = blocks.findIndex((b) => b.rows[0]?.role === "day" && isReal(b));
  const lastReal = blocks.findLastIndex(isReal);
  blocks.forEach((b, i) => {
    if (b.rows[0]?.role !== "day" || isReal(b)) return;
    const before = blocks[i - 1]?.rows[0];
    const ownDay = ACTIVITY.test(clean(b.rows[0].name)) || before?.role === "rest" || (before?.role === "day" && !isReal(blocks[i - 1]));
    if (i < firstReal ? !ACTIVITY.test(clean(b.rows[0].name)) : i > lastReal ? !NUMBERED.test(clean(b.rows[0].name)) : !ownDay) b.rows[0].role = "ignored";
  });
  fillWeek(blocks);

  const order = weeks.map((_, i) => i).sort((a, b) => (dated ? weeks[a].date!.localeCompare(weeks[b].date!) : weeks[a].number - weeks[b].number));
  const rows = blocks.flatMap((b) => b.rows);
  const cells = rows.map((x) => [x.name, x.target, ...order.map((w) => x.logged.get(w) ?? "")]);
  const roles = rows.map((x) => x.role);
  return {
    cells,
    roles,
    repsFirst: looksRepsFirst({ cells, roles }),
    weeks: order.map((w) => weeks[w]),
    unit: said ?? "lb",
    unitSaid: said !== null,
    unsure,
    yearGuessed: dated && marked.every((e) => !e.date!.year),
    droppedCols: [...new Set(droppedCols)],
  };
}

/**
 * Days named after weekdays only stay on them if the split is a full week. So the days between
 * them that the sheet leaves unsaid are added as rest days, and rest said where there is no day
 * for it is left out.
 */
function fillWeek(blocks: Block[]) {
  const days = blocks.filter((b) => b.rows[0]?.role === "day" || b.rows[0]?.role === "rest");
  const named = days.filter((b) => weekdayOf(b.rows[0].name) != null);
  if (named.length < 2 || named.some((b) => TWO_WEEKDAYS.test(clean(b.rows[0].name)))) return;
  const first = weekdayOf(named[0].rows[0].name)!;
  const places = named.map((b) => (weekdayOf(b.rows[0].name)! - first + 7) % 7);
  if (places.some((p, i) => i > 0 && p <= places[i - 1])) return;
  const between = named.map((b, i) => days.slice(days.indexOf(b) + 1, named[i + 1] ? days.indexOf(named[i + 1]) : days.length));
  const room = places.map((p, i) => (places[i + 1] ?? 7) - p - 1);
  if (days[0] !== named[0] || between.some((list, i) => list.slice(room[i]).some((b) => b.rows.length > 1))) return;
  named.forEach((b, i) => {
    between[i].slice(room[i]).forEach((x) => (x.rows[0].role = "ignored"));
    const last = between[i].slice(0, room[i]).pop() ?? b;
    const missing = Math.max(0, room[i] - between[i].length);
    const rest = (): Block => ({ weeks: new Set(), rows: [{ role: "rest", name: "Rest", target: "", logged: new Map(), part: 0 }] });
    blocks.splice(blocks.indexOf(last) + 1, 0, ...Array.from({ length: missing }, rest));
  });
}

/**
 * The unit the sheet says it is in, in a heading, a title or a cell of its own. A number with a
 * unit says nothing about the rest, and neither does the name of an exercise.
 */
function unitOf(grid: Grid): Unit | null {
  const firstSets = grid.findIndex((row) => row.some(isSets));
  const text = grid
    .flatMap((row, r) => {
      if (row.some(isSets)) return [];
      const titles = row.slice(1).filter((c) => weekHeading(c) || dateHeading(c) || setHeading(c) || COLUMN.test(heading(c)) || /^\(?(?:in )?(?:kgs?|lbs?)\)?$/.test(clean(c)));
      const nameSays = r < firstSets || titles.length > 0 || TITLE.test(heading(row[0]));
      return r < firstSets ? row : nameSays ? [row[0], ...titles] : titles;
    })
    .join(" ; ")
    .toLowerCase()
    .replace(/\d\s*(?:kgs?|kilos?|lbs?|pounds?)\b/g, "");
  const kg = /\b(?:kgs?|kilos?|kilograms?)\b/.test(text);
  const lb = /\b(?:lbs?|pounds?)\b/.test(text);
  return kg === lb ? null : kg ? "kg" : "lb";
}

// --- Making sense of the rows -------------------------------------------------------

export type SheetExercise = {
  /** The name ignoring case, which is how exercises are told apart. */
  key: string;
  name: string;
  target: Target;
  /** Every row that holds sets for it, in order. */
  rows: number[];
};
export type SheetDay = { row: number; name: string; rest: boolean; exercises: SheetExercise[] };

export type Analysis = {
  days: SheetDay[];
  usesPlates: boolean;
  /** "row:col" of cells with text that could not be understood. */
  unreadable: Set<string>;
  /** Rows that need a name. */
  unnamed: number[];
  /** Rows with sets but no day, or no exercise, above them. */
  orphans: number[];
};

const tidyName = (s: string) => {
  const t = s.trim().replace(/\s+/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export function analyze(sheet: Sheet, plateLb: number): Analysis {
  const days: SheetDay[] = [];
  const unreadable = new Set<string>();
  const unnamed: number[] = [];
  const orphans: number[] = [];
  const stated = new Map<SheetExercise, Target[]>();
  let usesPlates = false;
  let exercise: SheetExercise | null = null;
  // Further sets of an exercise go by the target on its first row.
  let above: Target | null = null;

  sheet.roles.forEach((role, r) => {
    if (role === "ignored" || role === "heading") return;
    const row = sheet.cells[r];
    const name = tidyName(row[0]);
    if (!name && role !== "more") unnamed.push(r);
    if (role === "day" || role === "rest") {
      days.push({ row: r, name, rest: role === "rest", exercises: [] });
      exercise = null;
      return;
    }
    const target = parseTarget(row[1]);
    if (role === "exercise") above = null;
    if (row[1].trim() !== "" && !target) unreadable.add(`${r}:1`);
    sheet.weeks.forEach((_, w) => {
      const read = parseCell(row[WEEK_COL + w], plateLb, sheet.unit, target ?? above, sheet.repsFirst);
      if (read.kind === "unreadable") unreadable.add(`${r}:${WEEK_COL + w}`);
      if (read.kind === "sets" && read.plates) usesPlates = true;
    });
    if (target) above = target;
    const day = days[days.length - 1];
    if (!day || day.rest || (role === "more" && !exercise)) {
      orphans.push(r);
      return;
    }
    if (role === "exercise") {
      // The same exercise on several rows of a day is one exercise with more sets.
      const key = name ? name.toLowerCase() : `row ${r}`;
      exercise = day.exercises.find((e) => e.key === key) ?? null;
      if (!exercise) {
        exercise = { key, name, target: { sets: 2, repMin: 8, repMax: 12, toFailure: false }, rows: [] };
        day.exercises.push(exercise);
        stated.set(exercise, []);
      }
    }
    exercise!.rows.push(r);
    if (target) stated.get(exercise!)!.push(target);
  });

  for (const [ex, targets] of stated) {
    // Without a stated target, go by the most sets done in any one week.
    const done = sheet.weeks.map((_, w) => loggedSets(sheet, ex, w, plateLb).sets.length);
    const sets = targets.length ? Math.max(...targets.map((t) => t.sets)) : Math.max(ex.target.sets, ...done);
    ex.target = { ...(targets[0] ?? ex.target), sets: Math.min(20, Math.max(ex.rows.length, sets)) };
  }
  return { days, usesPlates, unreadable, unnamed, orphans };
}

/** What was logged for an exercise in one week, over all of its rows. */
export function loggedSets(sheet: Sheet, ex: SheetExercise, week: number, plateLb: number): { sets: LoggedSet[]; injury: boolean } {
  let target: Target | null = null;
  const reads = ex.rows.map((r) => {
    target = parseTarget(sheet.cells[r][1]) ?? (sheet.roles[r] === "more" ? target : null);
    return parseCell(sheet.cells[r][WEEK_COL + week], plateLb, sheet.unit, target, sheet.repsFirst);
  });
  return { sets: reads.flatMap((x) => (x.kind === "sets" ? x.sets : [])), injury: reads.some((x) => x.kind === "injury") };
}

// --- Screenshot reading -------------------------------------------------------

export type OcrWord = { text: string; x0: number; y0: number; x1: number; y1: number };

/**
 * Undoes what screenshot reading commonly gets slightly wrong in a logged cell: stray marks at the
 * edges, "x" seen as "%" or missed between two numbers, and "1p" seen as "lp". The corrected text
 * is what the review shows.
 */
export function tidyOcrCell(raw: string): string {
  return raw
    .replace(/\s+/g, " ")
    .replace(/^[|\]\[.,:;'"\s]+|[|\]\[.,:;'"\s]+$/g, "")
    .replace(/(\d)\s*%\s*(?=\d)/g, "$1 x ")
    .replace(/^(\d+(?:\.\d+)?)\s+(\d+)$/, "$1 x $2")
    .replace(/(^|[\s+])[lI|]p\b/g, "$11p");
}

/**
 * The week numbers read from a screenshot's headings, left to right. Digits get misread, so unless
 * they already run in order, the numbering that agrees with most of them is used.
 */
function orderedWeeks(read: (number | null)[]): number[] {
  const nums = read.filter((n): n is number => n != null);
  const runs = (dir: number) => read.every((n, i) => n != null && (i === 0 || (n - read[i - 1]!) * dir > 0));
  if (nums.length === read.length && (runs(1) || runs(-1))) return nums;
  let best = read.map((_, i) => i + 1);
  let most = 0;
  for (const dir of [1, -1]) {
    for (const base of read.map((n, i) => (n == null ? null : n - dir * i))) {
      if (base == null || base + Math.min(0, dir * (read.length - 1)) < 1) continue;
      const agree = read.filter((n, i) => n === base + dir * i).length;
      if (agree > most) [best, most] = [read.map((_, i) => base + dir * i), agree];
    }
  }
  return best;
}

/**
 * The spreadsheet's own row numbers, which a screenshot shows down its left side. They count up by
 * one and share a narrow column of their own, which tells them from a name like "1 arm row".
 */
function rowNumbers(lines: OcrWord[][]): Set<OcrWord> {
  const first = lines.flatMap((line) => {
    const w = line.reduce<OcrWord | null>((a, b) => (a && a.x0 <= b.x0 ? a : b), null);
    return w && line.length ? [w] : [];
  });
  const isNumber = (w: OcrWord) => /^\d{1,4}$/.test(w.text.trim());
  const numbers = first.filter(isNumber);
  const inOrder = numbers.filter((w, i) => i > 0 && Number(w.text) - Number(numbers[i - 1].text) === 1).length;
  if (numbers.length < 3 || numbers.length < first.length * 0.6 || inOrder < (numbers.length - 1) * 0.6) return new Set();
  const edge = Math.max(...numbers.map((w) => w.x1));
  // One misread as a letter still sits in that column. A name would reach well past it.
  return new Set(first.filter((w) => isNumber(w) || w.x1 <= edge));
}

/**
 * Rebuilds the table from words and their positions. The week or date headings give the
 * column positions; everything left of the first one is the exercise name and its target.
 */
export function wordsToGrid(words: OcrWord[]): Grid {
  const usable = words.filter((w) => w.text.trim() !== "");
  if (usable.length === 0) throw new Error("No text was found in that image.");

  // Group words into lines by vertical position.
  const heights = usable.map((w) => w.y1 - w.y0).sort((a, b) => a - b);
  const typical = heights[Math.floor(heights.length / 2)] || 10;
  const middle = (w: OcrWord) => (w.x0 + w.x1) / 2;
  const sorted = [...usable].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2);
  const lines: OcrWord[][] = [];
  let lineY = -Infinity;
  for (const w of sorted) {
    const y = (w.y0 + w.y1) / 2;
    if (y - lineY > typical * 0.7) {
      lines.push([]);
      lineY = y;
    }
    const line = lines[lines.length - 1];
    line.push(w);
    lineY = line.reduce((s, x) => s + (x.y0 + x.y1) / 2, 0) / line.length;
  }
  for (const line of lines) line.sort((a, b) => a.x0 - b.x0);

  // Find the heading line: the one with the most week headings, or dates if there are none.
  type Heading = { text: string; x0: number; x1: number };
  const startsWeek = (t: string) => /^(week|wk)\s*\d*$/i.test(t);
  const headingsOf = (line: OcrWord[]) => {
    const out: Heading[] = [];
    for (const w of line) {
      const text = w.text.trim().replace(/^[|\]\[]+|[|\]\[]+$/g, "");
      if (!text) continue;
      const prev = out[out.length - 1];
      if (prev && !startsWeek(text) && w.x0 - prev.x1 < typical * 1.3) {
        prev.text += ` ${text}`;
        prev.x1 = w.x1;
      } else out.push({ text, x0: w.x0, x1: w.x1 });
    }
    return out;
  };
  const isWeek = (h: Heading) => startsWeek(h.text) || !!weekHeading(h.text);
  let header: OcrWord[] = [];
  let headings: Heading[] = [];
  for (const test of [isWeek, (h: Heading) => !!dateHeading(h.text)]) {
    for (const line of lines) {
      const all = headingsOf(line);
      const n = all.filter(test).length;
      if (n < 2 || n <= headings.filter(test).length) continue;
      header = line;
      // Anything between or after the weeks, such as "Deload", is a column of its own.
      headings = all.slice(all.findIndex(test));
    }
    if (headings.length) break;
  }
  if (headings.length < 2) {
    throw new Error(
      "The week headings could not be found. Include the row that says week 1, week 2 and so on in the screenshot, or paste the cells instead.",
    );
  }
  const weekAt = headings.map(isWeek);
  const numbers = orderedWeeks(headings.filter(isWeek).map((h) => weekHeading(h.text)?.number ?? null));
  const labels = headings.map((h, i) => (weekAt[i] ? `week ${numbers[weekAt.slice(0, i).filter(Boolean).length]}` : h.text));
  const centers = headings.map((h) => (h.x0 + h.x1) / 2);
  const gap = Math.min(...centers.slice(1).map((c, i) => c - centers[i]));
  const leftEdge = centers[0] - gap / 2;
  const rightEdge = centers[centers.length - 1] + gap / 2;
  const headerY = header.reduce((sum, w) => sum + (w.y0 + w.y1) / 2, 0) / header.length;
  const column = (x: number) => centers.reduce((best, c, i) => (Math.abs(c - x) < Math.abs(centers[best] - x) ? i : best), 0);

  const targetAtEnd = /(\d+\s*[x×]\s*\d+(?:\s*-\s*(?:\d+|fai\w*))?)$/i;
  const grid: Grid = [];
  const numbered = rowNumbers(lines.slice(lines.indexOf(header)).map((line) => line.filter((w) => middle(w) < leftEdge)));
  for (const line of lines) {
    // Anything above the headings is the sheet's own column letters, not data.
    if (line !== header && line.reduce((sum, w) => sum + (w.y0 + w.y1) / 2, 0) / line.length < headerY) continue;
    const left = line.filter((w) => middle(w) < leftEdge && !numbered.has(w)).map((w) => w.text.trim());
    const cells: string[] = Array(centers.length).fill("");
    for (const w of line) {
      const x = middle(w);
      if (x < leftEdge || x > rightEdge) continue;
      const c = column(x);
      cells[c] = cells[c] ? `${cells[c]} ${w.text.trim()}` : w.text.trim();
    }
    for (let c = 0; c < cells.length; c++) cells[c] = tidyOcrCell(cells[c]);
    const leftText = left.join(" ").replace(/\s+/g, " ").replace(/^[|\]\[\s]+|[|\]\[\s]+$/g, "");
    if (!leftText && cells.every((c) => c === "")) continue;
    const m = leftText.match(targetAtEnd);
    // The title over the targets sits beside the first day's name, and is no part of it.
    const name = m
      ? leftText.slice(0, m.index).trim()
      : line === header
        ? leftText.replace(/\s+(?:sets?\s*(?:[x×&+/]+|and)+\s*reps?|targets?|goals?)$/i, "")
        : leftText;
    grid.push([name, m ? m[1] : "", ...(line === header ? labels : cells)]);
  }
  return grid;
}

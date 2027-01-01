import { parseYmd, typedNumber, ymd } from "./format";

// Turns a workout spreadsheet (as a grid of cell text) into a split plus logged sessions.
// Expected shape, as in a typical lifting sheet:
//   push                |          | week 1  | week 2  | ...
//   flat dumbbell press | 2 x 8-12 | 35 x 12 | 40 x 12 | ...
// A row with only a name starts a new day. The grid can come from pasted cells or
// from a screenshot; both go through the same reading rules.

export type Grid = string[][];

export type Target = { sets: number; repMin: number; repMax: number | null; toFailure: boolean };

export type LoggedSet = { weight: number; reps: number };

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
  /** One per row: a day's own dates, week by week, where its heading row gives them. */
  ownDates: ((string | null)[] | null)[];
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

/** Reads one set: a weight, "x", then the reps. Anything else is null rather than a guess. */
function parseSet(text: string, plateLb: number): (LoggedSet & { plates: boolean }) | null {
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
  let weight = 0;
  let plates = false;
  for (const term of parts[0].split("+").map((t) => t.trim())) {
    if (/^(bw|bodyweight|body weight)$/.test(term)) continue;
    const m = term.match(/^(\d[\d.,]*|\.\d+)\s*(p|lbs?)?$/);
    const n = m ? typedNumber(m[1]) : NaN;
    if (!Number.isFinite(n)) return null;
    weight += m![2] === "p" ? n * plateLb : n;
    if (m![2] === "p") plates = true;
  }
  if (reps > 200 || weight > 5000) return null;
  return { weight, reps, plates };
}

/**
 * Reads one logged cell such as "35 x 12", "1p + 25 x 12", "BW x 10" or "injury". A cell may hold
 * several sets, split by line breaks, semicolons or commas. `plateLb` is what one "p" counts for.
 */
export function parseCell(raw: string, plateLb: number): CellRead {
  const s = clean(raw);
  // A lone dash is how people write "nothing here".
  if (s === "" || s === "-") return { kind: "empty" };
  if (/^(injury|injured|hurt)$/.test(s)) return { kind: "injury" };
  const sets: LoggedSet[] = [];
  let plates = false;
  for (const line of raw.split(/[\n;]/)) {
    // A comma ends a set only once the set has its reps, so the one in "27,5 x 10" is a decimal.
    let pending = "";
    for (const piece of line.split(",")) {
      pending = pending ? `${pending},${piece}` : piece;
      if (!/x\s*\d+(\s*reps?)?\s*$/.test(clean(pending))) continue;
      const set = parseSet(pending, plateLb);
      if (!set) return { kind: "unreadable" };
      sets.push({ weight: set.weight, reps: set.reps });
      plates ||= set.plates;
      pending = "";
    }
    if (pending.trim() !== "") return { kind: "unreadable" };
  }
  return sets.length ? { kind: "sets", sets, plates } : { kind: "unreadable" };
}

// --- Reading headings -------------------------------------------------------------

/** "Week 3", "wk 3", "W3" or "Week 3 (Jan 5)". */
function weekHeading(s: string): { number: number; rest: string } | null {
  const m = clean(s).match(/^(?:week|wk|w)\.?\s*#?(\d{1,3})(?![\d/]|\s*-\s*\d)(.*)$/);
  return m ? { number: Number(m[1]), rest: m[2].replace(/^[\s:(-]+|[\s)]+$/g, "") } : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|e|y|ust|t|tember|ober|ember)?\\.?";

/** A date as written: one or two readings of it, since 5/1 is May 1 in some places and 5 January in others. */
type DateText = { year: number | null; readings: { month: number; day: number }[]; monthFirst: boolean };

function dateHeading(s: string): DateText | null {
  const text = clean(s)
    .replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/, "")
    // "Jan 5 - Jan 11" is the week that starts on Jan 5.
    .replace(/\s+(-|to)\s+.*$/, "");
  const year = (y?: string) => (y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : null);
  const one = (y: number | null, month: number, day: number): DateText | null =>
    month >= 1 && month <= 12 && day >= 1 && day <= 31 ? { year: y, readings: [{ month, day }], monthFirst: true } : null;
  let m = text.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return one(Number(m[1]), Number(m[2]), Number(m[3]));
  m = text.match(new RegExp(`^${MONTH}[\\s-]*(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?$`));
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

/** Works out the real dates of a row of date headings, filling in the year where none is written. */
function resolveDates(heads: DateText[], today: string): string[] {
  const at = (year: number, r: { month: number; day: number }) => ymd(new Date(year, r.month - 1, r.day));
  const thisYear = Number(today.slice(0, 4));
  const read = (dayFirst: boolean) => {
    const out: string[] = [];
    for (const h of heads) {
      const r = (dayFirst && h.monthFirst ? h.readings[1] : undefined) ?? h.readings[0];
      if (h.year) {
        out.push(at(h.year, r));
        continue;
      }
      // With no year written, each date is taken as the one nearest to its neighbour.
      const near = out[out.length - 1];
      const years = near ? [-1, 0, 1].map((n) => Number(near.slice(0, 4)) + n) : [thisYear];
      const options = years.map((y) => at(y, r));
      out.push(near ? options.reduce((a, b) => (Math.abs(daysBetween(near, b)) < Math.abs(daysBetween(near, a)) ? b : a)) : options[0]);
    }
    // The sheet is a record of the past, so it starts on or before today.
    if (heads.every((h) => !h.year)) {
      const firstDate = out.reduce((a, b) => (a < b ? a : b));
      if (firstDate > today) return out.map((d) => at(Number(d.slice(0, 4)) - 1, { month: Number(d.slice(5, 7)), day: Number(d.slice(8)) }));
    }
    return out;
  };
  const span = (ds: string[]) => Math.abs(daysBetween(ds.reduce((a, b) => (a < b ? a : b)), ds.reduce((a, b) => (a > b ? a : b))));
  const usual = read(false);
  // Headings are days or weeks apart, so 1/5, 8/5, 15/5 only makes sense read day first.
  if (heads.some((h) => h.readings.length < 2 && !h.monthFirst)) return read(true);
  if (!heads.every((h) => h.readings.length === 2 || h.readings[0].month === h.readings[0].day)) return usual;
  const other = read(true);
  return span(other) < span(usual) ? other : usual;
}

// --- Laying the sheet out ---------------------------------------------------------

const REST = /^(?:day\s*\d+\s*[-:]?\s*)?(?:rest|off|day off)(?:\s*days?)?(?:\s*[-:(/].*)?$/;
const TITLE = /^(exercises?|movements?|lifts?|names?|workouts?|days?|date|weeks?)$/;
const isSets = (s: string) => parseCell(s, 45).kind === "sets";

/** The spreadsheet's own letter for a column. */
const letter = (c: number): string => (c >= 26 ? letter(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + (c % 26));

/** Finds the weeks, the target and the names in a grid, and decides what each row is. */
export function readSheet(grid: Grid, today: string = ymd()): Sheet {
  const width = Math.max(0, ...grid.map((r) => r.length));
  const at = (r: number, c: number) => (grid[r]?.[c] ?? "").trim();
  const used = (c: number) => grid.some((_, r) => at(r, c) !== "");
  const nameCol = Math.max(0, Array.from({ length: width }, (_, c) => c).findIndex(used));
  const cols = Array.from({ length: width }, (_, c) => c).filter((c) => c > nameCol && used(c));

  // The heading row is the one that labels the most weeks. With no week headings it may hold dates,
  // or plain 1, 2, 3, but only above the first logged set.
  let headRow = -1;
  let found: { col: number; week: Week }[] = [];
  const droppedCols: string[] = [];
  const weekCols = grid.map((_, r) => cols.filter((c) => weekHeading(at(r, c))));
  const most = Math.max(0, ...weekCols.map((x) => x.length));
  if (most > 0) {
    headRow = weekCols.findIndex((x) => x.length === most);
    const heads = weekCols[headRow].map((c) => ({ col: c, ...weekHeading(at(headRow, c))! }));
    const dated = heads.map((h) => dateHeading(h.rest));
    const dates = dated.every((d) => d) ? resolveDates(dated as DateText[], today) : null;
    found = heads.map((h, i) => ({ col: h.col, week: { label: at(headRow, h.col), number: h.number, date: dates?.[i] ?? null } }));
  } else {
    for (let r = 0; r < grid.length && !cols.some((c) => isSets(at(r, c)) || parseTarget(at(r, c))); r++) {
      const dateCols = cols.filter((c) => dateHeading(at(r, c)));
      const plain = cols.filter((c) => /^\d{1,2}$/.test(at(r, c)));
      if (dateCols.length) {
        const dates = resolveDates(dateCols.map((c) => dateHeading(at(r, c))!), today);
        found = dateCols.map((c, i) => ({ col: c, week: { label: at(r, c), number: i + 1, date: dates[i] } }));
      } else if (plain.length > 1 && plain.every((c, i) => Number(at(r, c)) === i + 1)) {
        found = plain.map((c, i) => ({ col: c, week: { label: `Week ${i + 1}`, number: i + 1, date: null } }));
      } else continue;
      headRow = r;
      break;
    }
  }
  const title = (c: number) => (headRow >= 0 ? clean(at(headRow, c)) : "");

  // The target is the remaining column that reads most like "3 x 8-12". A sheet may have none.
  const weekSet = new Set(found.map((f) => f.col));
  const spare = cols.filter((c) => !weekSet.has(c));
  const score = (c: number) => grid.filter((_, r) => parseTarget(at(r, c))).length;
  const setsCol = spare.find((c) => /^sets?$/.test(title(c))) ?? -1;
  const repsCol = spare.find((c) => /^rep(s|etitions)?( range)?$/.test(title(c))) ?? -1;
  let targetCol = -1;
  if (found.length) {
    for (const c of spare) if (score(c) > (targetCol < 0 ? 0 : score(targetCol))) targetCol = c;
    if (targetCol < 0) targetCol = spare.find((c) => /\b(sets?|reps?|target|goal)\b/.test(title(c))) ?? -1;
  } else if (spare.length && score(spare[0]) * 2 >= grid.filter((_, r) => at(r, spare[0]) !== "").length) {
    targetCol = spare[0];
  }
  const splitTarget = setsCol >= 0 && repsCol >= 0;
  const targetOf = (r: number) => {
    if (!splitTarget) return targetCol < 0 ? "" : at(r, targetCol);
    return at(r, setsCol) && at(r, repsCol) ? `${at(r, setsCol)} x ${at(r, repsCol)}` : at(r, setsCol) || at(r, repsCol);
  };
  const isTarget = (c: number) => (splitTarget ? c === setsCol || c === repsCol : c === targetCol);

  // With no headings at all, every other column is taken as a week, in order.
  if (headRow < 0) {
    found = spare.filter((c) => !isTarget(c)).map((c, i) => ({ col: c, week: { label: `Week ${i + 1}`, number: i + 1, date: null } }));
  }
  const byDate = found.every((f) => f.week.date);
  found.sort((a, b) => (byDate ? a.week.date!.localeCompare(b.week.date!) : a.week.number - b.week.number) || a.col - b.col);
  // Two columns for one week would land on the same dates, so only the first is a week.
  const weeks = found.filter((f, i) => i === 0 || (byDate ? f.week.date !== found[i - 1].week.date : f.week.number !== found[i - 1].week.number));
  // An unlabelled column of sets to the right of a week holds more sets of that week.
  const extra = (c: number) => headRow >= 0 && at(headRow, c) === "" && !isTarget(c) && grid.some((_, r) => isSets(at(r, c)));
  const colsOf = weeks.map((w) => {
    const own = [w.col];
    for (let i = cols.indexOf(w.col) + 1; i < cols.length && extra(cols[i]); i++) own.push(cols[i]);
    return own;
  });
  for (const c of headRow < 0 ? [] : cols) {
    if (isTarget(c) || colsOf.some((own) => own.includes(c))) continue;
    const repeat = found.some((f) => f.col === c);
    droppedCols.push(repeat ? `the second ${at(headRow, c)}` : at(headRow, c) || `column ${letter(c)}`);
  }

  // Headings repeated further down, as above each day, are not logged sets either. Each day of a
  // dated sheet may carry its own dates, a few days on from the first day's.
  const ownDate = (r: number, w: (typeof weeks)[number]) => {
    const d = w.week.date ? dateHeading(at(r, w.col)) : null;
    if (!d) return null;
    const date = resolveDates([dateHeading(w.week.date!)!, d], today)[1];
    return Math.abs(daysBetween(w.week.date!, date)) < 7 ? date : null;
  };
  const isHeading = (r: number) => {
    if (r === headRow) return true;
    if (headRow < 0) return false;
    const filled = weeks.filter((w) => at(r, w.col) !== "");
    return filled.length > 0 && filled.every((w) => weekHeading(at(r, w.col)) || clean(at(r, w.col)) === clean(w.week.label) || ownDate(r, w));
  };

  const cells: Grid = [];
  const roles: Role[] = [];
  const ownDates: Sheet["ownDates"] = [];
  // Line breaks inside a cell would be lost in a text box, so several sets are shown with commas.
  const oneLine = (s: string, glue: string) => s.split("\n").map((x) => x.trim()).filter(Boolean).join(glue);
  grid.forEach((_, r) => {
    const name = oneLine(at(r, nameCol), " ");
    const heading = isHeading(r);
    const logged = colsOf.map((own) => (heading ? "" : own.map((c) => oneLine(at(r, c), ", ")).filter(Boolean).join(", ")));
    const target = heading ? "" : oneLine(targetOf(r), " ");
    const filled = logged.filter((c) => c !== "");
    const above = roles.findLast((x) => x !== "ignored" && x !== "heading");
    let role: Role;
    if (heading) role = name && !TITLE.test(clean(name)) ? (REST.test(clean(name)) ? "rest" : "day") : "heading";
    else if (!name && !filled.length) role = target ? "ignored" : "heading";
    else if (!name) role = above === "exercise" || above === "more" ? "more" : "exercise";
    else if (REST.test(clean(name)) && !target && filled.every((c) => !/\d/.test(c))) role = "rest";
    else if (filled.length || parseTarget(target) || /\d\s*(x|sets?|reps?)/.test(clean(target))) role = "exercise";
    else role = "day";
    cells.push([name, target, ...logged]);
    roles.push(role);
    ownDates.push(heading && r !== headRow ? weeks.map((w) => ownDate(r, w)) : null);
  });

  // A name with no exercises under it is a title or a note, not a day.
  roles.forEach((role, r) => {
    if (role !== "day") return;
    const next = roles.slice(r + 1).find((x) => x !== "ignored" && x !== "heading");
    if (next !== "exercise" && next !== "more") roles[r] = "ignored";
  });
  // A sheet that starts straight with exercises is a single unnamed day.
  const first = roles.findIndex((x) => x === "day" || x === "exercise");
  if (first >= 0 && roles[first] === "exercise") {
    cells.splice(first, 0, ["Day 1", "", ...weeks.map(() => "")]);
    roles.splice(first, 0, "day");
    ownDates.splice(first, 0, null);
  }
  return { cells, roles, weeks: weeks.map((w) => w.week), ownDates, droppedCols };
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
    if (row[1].trim() !== "" && !target) unreadable.add(`${r}:1`);
    sheet.weeks.forEach((_, w) => {
      const read = parseCell(row[WEEK_COL + w], plateLb);
      if (read.kind === "unreadable") unreadable.add(`${r}:${WEEK_COL + w}`);
      if (read.kind === "sets" && read.plates) usesPlates = true;
    });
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
  const reads = ex.rows.map((r) => parseCell(sheet.cells[r][WEEK_COL + week], plateLb));
  return { sets: reads.flatMap((x) => (x.kind === "sets" ? x.sets : [])), injury: reads.some((x) => x.kind === "injury") };
}

/** The date a day lands on in a week, counted in days from the first day of the first week. */
export function dayOffset(sheet: Sheet, days: SheetDay[], week: number, day: number, oneDayPerDate: boolean): number {
  const [first, own] = [sheet.weeks[0], sheet.weeks[week]];
  const exact = sheet.ownDates[days[day].row]?.[week];
  if (exact && first.date) return daysBetween(first.date, exact);
  if (own.date && first.date) return daysBetween(first.date, own.date) + (oneDayPerDate ? 0 : day);
  // A split longer than seven days takes longer than a week to get through.
  return (own.number - first.number) * Math.max(7, days.length) + day;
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
  for (const line of lines) {
    // Anything above the headings is the sheet's own column letters, not data.
    if (line !== header && line.reduce((sum, w) => sum + (w.y0 + w.y1) / 2, 0) / line.length < headerY) continue;
    const left = line.filter((w) => middle(w) < leftEdge).map((w) => w.text.trim());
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
    const name = m ? leftText.slice(0, m.index).trim() : leftText;
    grid.push([name, m ? m[1] : "", ...(line === header ? labels : cells)]);
  }
  return grid;
}

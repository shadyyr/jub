// Turns a workout spreadsheet (as a grid of cell text) into a split plus logged sessions.
// Expected shape, as in a typical lifting sheet:
//   push                |          | week 1  | week 2  | ...
//   flat dumbbell press | 2 x 8-12 | 35 x 12 | 40 x 12 | ...
// A row with only a name starts a new day. The grid can come from pasted cells or
// from a screenshot; both go through the same reading rules.

export type Grid = string[][];

export type Target = { sets: number; repMin: number; repMax: number | null; toFailure: boolean };

export type CellRead =
  | { kind: "empty" }
  | { kind: "set"; weight: number; reps: number; plates: boolean }
  | { kind: "injury" }
  | { kind: "unreadable" };

export type ImportExercise = { name: string; target: Target; row: number };
/** `row` is the grid row holding the day name, or null when the sheet had no day heading. */
export type ImportDay = { name: string; row: number | null; exercises: ImportExercise[] };

export type Analysis = {
  /** Column index of each week, in order. */
  weekCols: number[];
  days: ImportDay[];
  usesPlates: boolean;
  /** [row, col] of cells with text that could not be understood. */
  unreadable: [number, number][];
  entries: number;
};

/** Text copied from Google Sheets or Excel is tab-separated, one line per row. */
export function parsePasted(text: string): Grid {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  // A file exported as CSV has commas and no tabs.
  const sep = lines.some((l) => l.includes("\t")) ? "\t" : ",";
  const rows = lines.map((l) => l.split(sep).map((c) => c.trim().replace(/^"(.*)"$/, "$1")));
  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => [...r, ...Array(width - r.length).fill("")]);
}

const clean = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[×✕]/g, "x")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ");

export function parseTarget(raw: string): Target | null {
  const m = clean(raw).match(/^(\d+)\s*x\s*(\d+)(?:\s*-\s*(\d+|fai\w*|f))?$/);
  if (!m) return null;
  const sets = Number(m[1]);
  const repMin = Number(m[2]);
  if (sets < 1 || sets > 20 || repMin < 1) return null;
  const toFailure = !!m[3] && !/^\d+$/.test(m[3]);
  const repMax = m[3] && !toFailure ? Math.max(repMin, Number(m[3])) : null;
  return { sets, repMin, repMax, toFailure };
}

/**
 * Reads one logged cell such as "35 x 12", "60.5 x 13", "1p x 8", "1p + 25 x 12" or "injury".
 * `plateLb` is what one "p" counts for.
 */
export function parseCell(raw: string, plateLb: number): CellRead {
  // Tolerate what screenshot reading gets slightly wrong: stray edge marks, "x" seen as "%",
  // and a missing "x" between two numbers.
  let s = clean(raw)
    .replace(/^[|\]\[.,:;'"\s]+|[|\]\[.,:;'"\s]+$/g, "")
    .replace(/%/g, "x")
    .replace(/^(\d+(?:\.\d+)?)\s+(\d+)$/, "$1 x $2");
  if (s === "") return { kind: "empty" };
  if (/^(injury|injured|hurt)$/.test(s)) return { kind: "injury" };
  // Screenshot reading often sees "1p" as "lp" or "Ip".
  s = s.replace(/(^|[\s+])[li|]p\b/g, "$11p");
  const parts = s.split("x").map((p) => p.trim());
  if (parts.length < 2) return { kind: "unreadable" };
  const reps = Number(parts[parts.length - 1]);
  if (!Number.isInteger(reps) || reps < 0 || reps > 200) return { kind: "unreadable" };
  // "3p x 25 x 12" is read as three plates plus 25.
  const weightText = parts.slice(0, -1).join("+");
  let weight = 0;
  let plates = false;
  for (const term of weightText.split("+").map((t) => t.trim())) {
    const plate = term.match(/^(\d+(?:\.\d+)?)\s*p$/);
    if (plate) {
      weight += Number(plate[1]) * plateLb;
      plates = true;
    } else if (/^\d+(?:\.\d+)?$/.test(term)) {
      weight += Number(term);
    } else {
      return { kind: "unreadable" };
    }
  }
  if (weight > 5000) return { kind: "unreadable" };
  return { kind: "set", weight, reps, plates };
}

const weekNumber = (s: string) => {
  const m = clean(s).match(/^(?:week|wk|w)\s*(\d+)$/);
  return m ? Number(m[1]) : null;
};

export function analyze(grid: Grid, plateLb: number): Analysis {
  const width = Math.max(0, ...grid.map((r) => r.length));

  // Week columns come from the first row that labels them; otherwise every column after the first two.
  let weekCols: number[] = [];
  for (const row of grid) {
    const cols = row.map((c, i) => (weekNumber(c) != null ? i : -1)).filter((i) => i >= 0);
    if (cols.length >= 1) {
      weekCols = cols;
      break;
    }
  }
  if (weekCols.length === 0) weekCols = Array.from({ length: Math.max(0, width - 2) }, (_, i) => i + 2);
  const firstWeek = weekCols[0] ?? 2;

  const days: ImportDay[] = [];
  const unreadable: [number, number][] = [];
  let usesPlates = false;
  let entries = 0;

  grid.forEach((row, r) => {
    const name = (row[0] ?? "").trim();
    if (!name) return;
    // The target sits between the name and the first week column.
    const targetText = row.slice(1, firstWeek).find((c) => c.trim() !== "") ?? "";
    const target = parseTarget(targetText);
    const hasData = weekCols.some((c) => {
      const k = parseCell(row[c] ?? "", plateLb).kind;
      return k === "set" || k === "injury";
    });

    if (!target && !hasData) {
      // A name on its own line starts a day.
      days.push({ name: name.charAt(0).toUpperCase() + name.slice(1), row: r, exercises: [] });
      return;
    }
    if (days.length === 0) days.push({ name: "Day 1", row: null, exercises: [] });
    days[days.length - 1].exercises.push({
      name: name.charAt(0).toUpperCase() + name.slice(1),
      target: target ?? { sets: 2, repMin: 8, repMax: 12, toFailure: false },
      row: r,
    });
    if (targetText.trim() !== "" && !target) unreadable.push([r, row.indexOf(targetText)]);
    for (const c of weekCols) {
      const read = parseCell(row[c] ?? "", plateLb);
      if (read.kind === "unreadable") unreadable.push([r, c]);
      if (read.kind === "set" || read.kind === "injury") entries++;
      if (read.kind === "set" && read.plates) usesPlates = true;
    }
  });

  return { weekCols, days: days.filter((d) => d.exercises.length > 0), usesPlates, unreadable, entries };
}

// --- Screenshot reading -------------------------------------------------------

export type OcrWord = { text: string; x0: number; y0: number; x1: number; y1: number };

/**
 * Rebuilds the table from words and their positions. The "week N" headings give the
 * column positions; everything left of week 1 is the exercise name and its target.
 */
export function wordsToGrid(words: OcrWord[]): Grid {
  const usable = words.filter((w) => w.text.trim() !== "");
  if (usable.length === 0) throw new Error("No text was found in that image.");

  // Group words into lines by vertical position.
  const heights = usable.map((w) => w.y1 - w.y0).sort((a, b) => a - b);
  const typical = heights[Math.floor(heights.length / 2)] || 10;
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

  // Find the heading line: the one with the most "week" words.
  let header: OcrWord[] = [];
  for (const line of lines) {
    const n = line.filter((w) => /^(week|wk)$/i.test(w.text.trim())).length;
    if (n > header.filter((w) => /^(week|wk)$/i.test(w.text.trim())).length) header = line;
  }
  const centers: number[] = [];
  header.forEach((w, i) => {
    if (!/^(week|wk)$/i.test(w.text.trim())) return;
    const num = header[i + 1];
    const right = num && /^\d+$/.test(num.text.trim()) && num.x0 - w.x1 < (w.x1 - w.x0) * 1.5 ? num.x1 : w.x1;
    centers.push((w.x0 + right) / 2);
  });
  if (centers.length < 2) {
    throw new Error(
      "The week headings could not be found. Include the row that says week 1, week 2 and so on in the screenshot, or paste the cells instead.",
    );
  }
  const gap = (centers[centers.length - 1] - centers[0]) / (centers.length - 1);
  const leftEdge = centers[0] - gap / 2;
  const rightEdge = centers[centers.length - 1] + gap / 2;
  const headerY = header.reduce((sum, w) => sum + (w.y0 + w.y1) / 2, 0) / header.length;
  const tidy = (t: string) => t.replace(/^[|\]\[]+\s*|\s*[|\]\[]+$/g, "").trim();
  const column = (x: number) => Math.min(centers.length - 1, Math.max(0, Math.round((x - centers[0]) / gap)));

  const targetAtEnd = /(\d+\s*[x×]\s*\d+(?:\s*-\s*(?:\d+|fai\w*))?)$/i;
  const grid: Grid = [];
  for (const line of lines) {
    // Anything above the headings is the sheet's own column letters, not data.
    if (line !== header && line.reduce((sum, w) => sum + (w.y0 + w.y1) / 2, 0) / line.length < headerY) continue;
    const left = line.filter((w) => (w.x0 + w.x1) / 2 < leftEdge).map((w) => w.text.trim());
    const cells: string[] = Array(centers.length).fill("");
    for (const w of line) {
      const x = (w.x0 + w.x1) / 2;
      if (x < leftEdge || x > rightEdge) continue;
      const c = column(x);
      cells[c] = cells[c] ? `${cells[c]} ${w.text.trim()}` : w.text.trim();
    }
    for (let c = 0; c < cells.length; c++) cells[c] = tidy(cells[c]);
    const leftText = left.join(" ").replace(/\s+/g, " ").trim();
    if (!leftText && cells.every((c) => c === "")) continue;
    const m = leftText.match(targetAtEnd);
    const name = m ? leftText.slice(0, m.index).trim() : leftText;
    grid.push([name, m ? m[1] : "", ...(line === header ? centers.map((_, i) => `week ${i + 1}`) : cells)]);
  }
  return grid;
}

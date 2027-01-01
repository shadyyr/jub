import { addDays, parseYmd } from "./format";
import { analyze, daysBetween, loggedSets, WEEK_COL, weekdayOf, type Analysis, type LoggedSet, type Sheet, type SheetDay, type SheetExercise } from "./sheet-import";
import { hasUnsaved } from "./unsaved";

/** A workout already in the log, with just enough to tell a real one from a missed day. */
export type ExistingWorkout = {
  id: string;
  session_date: string;
  set_logs: { id: string }[];
  session_exercise_status: { exercise_id: string; status: string }[];
};

export type PlanOptions = {
  /** Date of the first day of the first week, YYYY-MM-DD. */
  startDate: string;
  plateLb: number;
  /** How many weeks to bring in, counting from the earliest. */
  weeks: number;
  today: string;
  existing: ExistingWorkout[];
};

/** Why a day with sets in the sheet is not brought in. */
export type LeftOut = "future" | "taken" | "clash";

export type PlannedSession = {
  week: number;
  day: number;
  date: string;
  sets: { exercise: SheetExercise; list: LoggedSet[] }[];
  injuries: SheetExercise[];
};

export type ImportPlan = {
  analysis: Analysis;
  sessions: PlannedSession[];
  setCount: number;
  leftOut: { week: number; day: number; date: string; why: LeftOut }[];
  /** Ids of missed or empty days that an imported workout takes the place of. */
  replaces: string[];
  /** The date of each day in each week, as dates[week][day]. Null where the sheet can't say. */
  dates: (string | null)[][];
};

/** Nothing done on it: a missed day the app marked by itself, or a workout with nothing in it at all. */
export const isEmptyDay = (w: ExistingWorkout) =>
  w.set_logs.length === 0 && w.session_exercise_status.every((x) => x.status === "skipped") && !hasUnsaved(w.id);

export const isDate = (s: string) => /^(19|20)\d{2}-\d{2}-\d{2}$/.test(s);

/**
 * The date of each day in each week, as dates[week][day]. `filled` says which days hold anything.
 * Null where a dated column says nothing about a day.
 */
function datesOf(sheet: Sheet, days: SheetDay[], startDate: string, filled: boolean[][]): (string | null)[][] {
  const { weeks } = sheet;
  // Where each column begins, counted in days from the first. A split longer than seven days
  // takes longer than a week to get through.
  const length = days.some((d) => weekdayOf(d.name) != null) ? 7 : Math.max(7, days.length);
  const begins = weeks.map((w) => (w.date && weeks[0].date ? daysBetween(weeks[0].date, w.date) : (w.number - weeks[0].number) * length));
  const single = filled.map((week) => week.filter(Boolean).length <= 1);
  const gap = (w: number) => (begins[w + 1] ?? Infinity) - begins[w];
  const close = weeks.map((_, w) => gap(w) < 7 || (w > 0 && gap(w - 1) < 7));
  // Dated columns are either weeks, with the split's days following on from the heading, or single
  // workouts on their own dates. Headings a few days apart are single workouts, unless nearly every
  // column holds a whole split that fits in the gap.
  const perWorkout =
    !!weeks[0]?.date &&
    (single.every(Boolean) ||
      (close.some(Boolean) && (weeks.some((_, w) => gap(w) < days.length) || single.filter(Boolean).length * 2 >= weeks.length)));

  const weekdays = days.map((d) => weekdayOf(d.name));
  return weeks.map((_, w) => {
    const start = addDays(startDate, begins[w]);
    if (perWorkout && (single[w] || close[w])) return days.map((_, d) => (filled[w][d] ? start : null));
    const first = parseYmd(start).getDay();
    let place = -1;
    return weekdays.map((weekday) => {
      // A day named after a weekday lands on it, and any other day follows the one before.
      const own = weekday == null ? -1 : (weekday - first + 7) % 7;
      place = own >= 0 ? own : place + 1;
      return addDays(start, place);
    });
  });
}

/** Everything an import would write, so that what the review shows and what is saved can't differ. */
export function planImport(sheet: Sheet, opts: PlanOptions): ImportPlan {
  const analysis = analyze(sheet, opts.plateLb);
  const { days } = analysis;
  const logged = sheet.weeks.map((_, week) =>
    days.map((day) => {
      const reads = day.exercises.map((exercise) => ({ exercise, ...loggedSets(sheet, exercise, week, opts.plateLb) }));
      return {
        sets: reads.filter((x) => x.sets.length).map((x) => ({ exercise: x.exercise, list: x.sets })),
        injuries: reads.filter((x) => x.injury).map((x) => x.exercise),
      };
    }),
  );
  const filled = logged.map((week) => week.map((d) => d.sets.length + d.injuries.length > 0));
  const plan: ImportPlan = {
    analysis,
    sessions: [],
    setCount: 0,
    leftOut: [],
    replaces: [],
    dates: isDate(opts.startDate) ? datesOf(sheet, days, opts.startDate, filled) : sheet.weeks.map(() => days.map(() => null)),
  };
  const planned = new Set<string>();
  sheet.weeks.forEach((_, week) => {
    if (week >= opts.weeks) return;
    days.forEach((_, day) => {
      const date = plan.dates[week][day];
      if (!date || !filled[week][day]) return;
      const there = opts.existing.filter((w) => w.session_date === date);
      const why: LeftOut | null =
        date > opts.today ? "future" : there.some((w) => !isEmptyDay(w)) ? "taken" : planned.has(date) ? "clash" : null;
      if (why) {
        plan.leftOut.push({ week, day, date, why });
        return;
      }
      planned.add(date);
      plan.replaces.push(...there.map((w) => w.id));
      plan.sessions.push({ week, day, date, ...logged[week][day] });
      plan.setCount += logged[week][day].sets.reduce((n, s) => n + s.list.length, 0);
    });
  });
  plan.sessions.sort((a, b) => a.date.localeCompare(b.date));
  return plan;
}

/**
 * A guess at the last week that was really trained. Sheets often carry numbers
 * forward into future weeks, which shows up as a sharp drop in filled cells. With dated
 * columns there is no need to guess, as anything after today is left out by its date.
 */
export function likelyLastWeek(sheet: Sheet, plateLb: number): number {
  const { days } = analyze(sheet, plateLb);
  const filled = sheet.weeks.map((_, week) => days.flatMap((d) => d.exercises).filter((ex) => ex.rows.some((r) => sheet.cells[r][WEEK_COL + week].trim() !== "")).length);
  const most = sheet.weeks.every((w) => w.date) ? 1 : Math.max(0, ...filled);
  let last = filled.length;
  while (last > 1 && filled[last - 1] < most * 0.5) last--;
  return last;
}

/** The start date read from the headings, or else the one that puts the last imported workout on today. */
export function defaultStart(sheet: Sheet, plateLb: number, weeks: number, today: string): string {
  if (sheet.weeks[0]?.date) return sheet.weeks[0].date;
  const days = analyze(sheet, plateLb).days;
  const weekday = days.length ? weekdayOf(days[0].name) : null;
  const start = weekday == null ? today : addDays(today, -((parseYmd(today).getDay() - weekday + 7) % 7));
  const fromHere = planImport(sheet, { startDate: start, plateLb, weeks, today: "9999-12-31", existing: [] }).sessions;
  const over = fromHere.length ? daysBetween(today, fromHere[fromHere.length - 1].date) : 0;
  // Days named after weekdays have to stay on them, so those only move by whole weeks.
  const fixed = days.some((d) => weekdayOf(d.name) != null);
  return addDays(start, fixed ? -7 * Math.ceil(over / 7) : -over);
}

/** The first and last dates an import could write to, which is where logged workouts need looking up. */
export function dateSpan(sheet: Sheet, opts: Omit<PlanOptions, "existing">): { from: string; to: string } | null {
  const { sessions } = planImport(sheet, { ...opts, existing: [] });
  return sessions.length ? { from: sessions[0].date, to: sessions[sessions.length - 1].date } : null;
}

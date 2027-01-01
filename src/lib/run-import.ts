import { addDays, parseYmd } from "./format";
import { analyze, daysBetween, loggedSets, weekdayOf, type Analysis, type LoggedSet, type Sheet, type SheetDay, type SheetExercise } from "./sheet-import";
import { supabase } from "./supabase";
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
const isEmptyDay = (w: ExistingWorkout) =>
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
  const begins = weeks.map((w) => (w.date && weeks[0].date ? daysBetween(weeks[0].date, w.date) : (w.number - weeks[0].number) * Math.max(7, days.length)));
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
  const filled = sheet.weeks.map(
    (_, week) => days.flatMap((d) => d.exercises).filter((ex) => loggedSets(sheet, ex, week, plateLb).sets.length > 0).length,
  );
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

// --- Writing ------------------------------------------------------------------------

const PAGE = 1000;

type Reply<T> = { data: T | null; error: { message: string } | null };

const check = <T,>(res: Reply<T>): T => {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
};

/** Reads every row of a query, however many pages that takes. */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<Reply<unknown>>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const got = check(await page(rows.length, rows.length + PAGE - 1)) as T[];
    rows.push(...got);
    if (got.length < PAGE) return rows;
  }
}

/** Workouts already logged between two dates, both included. */
export const fetchExisting = (from: string, to: string) =>
  readAll<ExistingWorkout>((a, b) =>
    supabase
      .from("workout_sessions")
      .select("id,session_date,set_logs(id),session_exercise_status(exercise_id,status)")
      .gte("session_date", from)
      .lte("session_date", to)
      .order("id")
      .range(a, b),
  );

/** A request on a dying connection can hang for minutes, with the import seeming to run all along. */
const timeout = () => AbortSignal.timeout(30_000);

/** Saves rows under ids chosen here, so sending the same ones again changes nothing. */
async function save(table: string, rows: object[], onConflict = "id") {
  for (let i = 0; i < rows.length; i += 400) check(await supabase.from(table).upsert(rows.slice(i, i + 400), { onConflict }).abortSignal(timeout()));
}

async function removeSessions(ids: string[]) {
  for (let i = 0; i < ids.length; i += 100) {
    check(await supabase.from("workout_sessions").delete().in("id", ids.slice(i, i + 100)).abortSignal(timeout()));
  }
}

/** What it takes to put things back as they were before an import that didn't finish. */
export type Undo = {
  routineId: string;
  sessionIds: string[];
  /** Missed days taken out to make room, to put back. */
  missed: { sessions: object[]; statuses: object[] } | null;
  /** The splits that were in use before the switch. */
  wasActive: string[] | null;
};

/** Takes back whatever a failed try saved. Deleting workouts and the split removes their rows too. */
export async function undoImport(u: Undo) {
  // The old split comes first: it matters most if the connection drops again part way.
  if (u.wasActive?.length) check(await supabase.from("routines").update({ is_active: true }).in("id", u.wasActive).abortSignal(timeout()));
  await removeSessions(u.sessionIds);
  check(await supabase.from("routines").delete().eq("id", u.routineId).abortSignal(timeout()));
  if (u.missed) {
    await save("workout_sessions", u.missed.sessions);
    await save("session_exercise_status", u.missed.statuses, "session_id,exercise_id");
  }
}

/** Where an import keeps its `Undo` until it has succeeded or been taken back. */
export type Journal = {
  read: () => Undo | null;
  write: (undo: Undo | null) => void;
  /** Throws once the account the import belongs to is no longer the one signed in. */
  sameUser: () => void;
};

const reason = (e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  return /fetch|network|load failed|connection|abort|timed? ?out/i.test(message) ? "The connection dropped." : `Something went wrong (${message}).`;
};

const LEFTOVERS =
  "Part of this import may still be saved. It is cleared as soon as you have signal, or when you press Import again, so nothing is added twice.";

export type RunOptions = Omit<PlanOptions, "existing"> & { routineName: string; makeActive: boolean };

/** Which workouts a plan writes, for telling whether two plans come to the same thing. */
const outline = (p: ImportPlan) => p.sessions.map((s) => `${s.week}:${s.day}:${s.date}`).join();

/**
 * Writes the split and every past workout, exactly as in `shown`, the plan on the screen. The split
 * in use is only switched once everything else is saved, and a failure puts things back as they were.
 */
export async function runImport(sheet: Sheet, opts: RunOptions, shown: ImportPlan, ids: Map<string, string>, journal: Journal): Promise<void> {
  try {
    const left = journal.read();
    if (left) await undoImport(left);
    journal.write(null);
  } catch (e) {
    throw new Error(`${reason(e)} ${LEFTOVERS}`);
  }

  // The same ids are used if this import is tried again, so a late request can't add a second copy.
  const idFor = (key: string) => {
    if (!ids.has(key)) ids.set(key, crypto.randomUUID());
    return ids.get(key)!;
  };
  let plan: ImportPlan;
  let known: { id: string; name: string }[];
  try {
    const span = dateSpan(sheet, opts);
    plan = planImport(sheet, { ...opts, existing: span ? await fetchExisting(span.from, span.to) : [] });
    known = await readAll((a, b) => supabase.from("exercises").select("id,name").order("id").range(a, b));
  } catch (e) {
    throw new Error(`${reason(e)} Nothing was imported.`);
  }
  if (outline(plan) !== outline(shown)) {
    throw new Error("Your logged workouts have changed since this page checked them. Look over the numbers, then press Import again. Nothing was imported yet.");
  }

  const { days } = plan.analysis;
  const routineId = idFor("routine");
  const sessionId = (s: PlannedSession) => idFor(`session ${s.week} ${days[s.day].row}`);
  const undo: Undo = { routineId, sessionIds: plan.sessions.map(sessionId), missed: null, wasActive: null };
  // Written down before the first change, so even a closed tab can be cleared up after.
  journal.write(undo);
  const write = (table: string, rows: object[], onConflict?: string) => {
    journal.sameUser();
    return save(table, rows, onConflict);
  };

  try {
    // Exercises are shared by name, so an imported "Lat pulldown" joins an existing one.
    const byName = new Map(known.map((e) => [e.name.trim().toLowerCase(), e.id]));
    const fresh: { id: string; name: string }[] = [];
    for (const ex of days.flatMap((d) => d.exercises)) {
      if (byName.has(ex.key)) continue;
      const id = idFor(`exercise ${ex.key}`);
      byName.set(ex.key, id);
      fresh.push({ id, name: ex.name });
    }
    await write("exercises", fresh);

    const dayId = (day: number) => idFor(`day ${days[day].row}`);
    await write("routines", [{ id: routineId, name: opts.routineName, is_active: false }]);
    await write(
      "routine_days",
      days.map((d, i) => ({ id: dayId(i), routine_id: routineId, name: d.name, position: i, is_rest: d.rest })),
    );
    await write(
      "routine_day_exercises",
      days.flatMap((d, i) =>
        d.exercises.map((ex, position) => ({
          id: idFor(`slot ${d.row} ${ex.key}`),
          routine_day_id: dayId(i),
          exercise_id: byName.get(ex.key),
          position,
          target_sets: ex.target.sets,
          rep_min: ex.target.repMin,
          rep_max: ex.target.repMax,
          to_failure: ex.target.toFailure,
        })),
      ),
    );

    // Noon, or right now if it is not noon yet: a workout can't have started later than it was imported.
    const now = Date.now();
    await write(
      "workout_sessions",
      plan.sessions.map((s) => {
        const at = new Date(Math.min(now, new Date(`${s.date}T12:00:00`).getTime())).toISOString();
        return { id: sessionId(s), routine_day_id: dayId(s.day), day_name: days[s.day].name, session_date: s.date, started_at: at, completed_at: at };
      }),
    );
    await write(
      "set_logs",
      plan.sessions.flatMap((s) =>
        s.sets.flatMap(({ exercise, list }) =>
          list.map((set, i) => ({
            id: idFor(`set ${sessionId(s)} ${exercise.key} ${i}`),
            session_id: sessionId(s),
            exercise_id: byName.get(exercise.key),
            set_number: i + 1,
            weight: set.weight,
            reps: set.reps,
          })),
        ),
      ),
    );
    await write(
      "session_exercise_status",
      plan.sessions.flatMap((s) => s.injuries.map((ex) => ({ session_id: sessionId(s), exercise_id: byName.get(ex.key), status: "injury" }))),
      "session_id,exercise_id",
    );

    const replaced = plan.replaces;
    if (replaced.length) {
      const missed: { sessions: object[]; statuses: object[] } = { sessions: [], statuses: [] };
      for (let i = 0; i < replaced.length; i += 100) {
        const rows = check(await supabase.from("workout_sessions").select("*,session_exercise_status(*)").in("id", replaced.slice(i, i + 100))) as ({
          session_exercise_status: object[];
        } & Record<string, unknown>)[];
        for (const { session_exercise_status, ...row } of rows) {
          missed.sessions.push(row);
          missed.statuses.push(...session_exercise_status);
        }
      }
      undo.missed = missed;
      journal.write(undo);
      journal.sameUser();
      await removeSessions(replaced);
    }

    if (opts.makeActive) {
      const before = check(await supabase.from("routines").select("id").eq("is_active", true)) as { id: string }[];
      undo.wasActive = before.map((r) => r.id);
      journal.write(undo);
      journal.sameUser();
      // On before off, so there is a split in use at every moment.
      check(await supabase.from("routines").update({ is_active: true, schedule_from: opts.today }).eq("id", routineId).abortSignal(timeout()));
      check(await supabase.from("routines").update({ is_active: false }).eq("is_active", true).neq("id", routineId).abortSignal(timeout()));
    }
    journal.write(null);
  } catch (e) {
    try {
      journal.sameUser();
      await undoImport(undo);
      journal.write(null);
    } catch {
      throw new Error(`${reason(e)} ${LEFTOVERS}`);
    }
    throw new Error(`${reason(e)} Nothing was imported, so you can try again.`);
  }
}

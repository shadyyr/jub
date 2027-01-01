import { addDays } from "./format";
import { analyze, dayOffset, daysBetween, loggedSets, type Analysis, type LoggedSet, type Sheet, type SheetExercise } from "./sheet-import";
import { supabase } from "./supabase";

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
  /** Ids of missed days that an imported workout takes the place of. */
  replaces: string[];
  /** The date of each day in each week, as dates[week][day]. Null where the sheet can't say. */
  dates: (string | null)[][];
};

/** A day the app marked as missed by itself: nothing logged and every exercise skipped. */
const isMissedDay = (w: ExistingWorkout) =>
  w.set_logs.length === 0 && w.session_exercise_status.length > 0 && w.session_exercise_status.every((x) => x.status === "skipped");

export const isDate = (s: string) => /^(19|20)\d{2}-\d{2}-\d{2}$/.test(s);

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
  const hasData = logged.map((week) => week.map((d) => d.sets.length + d.injuries.length > 0));
  // When each dated column holds a single workout, its heading is that workout's own date.
  const oneDayPerDate = sheet.weeks.every((w) => w.date) && hasData.every((week) => week.filter(Boolean).length <= 1);

  const plan: ImportPlan = { analysis, sessions: [], setCount: 0, leftOut: [], replaces: [], dates: [] };
  const valid = isDate(opts.startDate);
  const planned = new Set<string>();
  sheet.weeks.forEach((_, week) => {
    plan.dates.push(
      days.map((_, day) =>
        !valid || (oneDayPerDate && !hasData[week][day]) ? null : addDays(opts.startDate, dayOffset(sheet, days, week, day, oneDayPerDate)),
      ),
    );
    if (week >= opts.weeks) return;
    days.forEach((_, day) => {
      const date = plan.dates[week][day];
      if (!date || !hasData[week][day]) return;
      const there = opts.existing.filter((w) => w.session_date === date);
      const why: LeftOut | null =
        date > opts.today ? "future" : there.some((w) => !isMissedDay(w)) ? "taken" : planned.has(date) ? "clash" : null;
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
  const fromToday = planImport(sheet, { startDate: today, plateLb, weeks, today: "9999-12-31", existing: [] }).sessions;
  return fromToday.length ? addDays(today, -daysBetween(today, fromToday[fromToday.length - 1].date)) : today;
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

/** Saves rows under ids chosen here, so sending the same ones again changes nothing. */
async function save(table: string, rows: object[], onConflict = "id") {
  for (let i = 0; i < rows.length; i += 400) check(await supabase.from(table).upsert(rows.slice(i, i + 400), { onConflict }));
}

async function removeSessions(ids: string[]) {
  for (let i = 0; i < ids.length; i += 100) check(await supabase.from("workout_sessions").delete().in("id", ids.slice(i, i + 100)));
}

/**
 * One import, kept until it succeeds. It remembers the ids it uses and what it changed, so a
 * failed try can be undone later and pressing Import again can't save anything twice.
 */
export type ImportAttempt = {
  ids: Map<string, string>;
  /** Set while there may be something of a failed try to clear up. */
  undo: {
    routineId: string;
    sessionIds: string[];
    /** Missed days taken out to make room, to put back. */
    missed: { sessions: object[]; statuses: object[] } | null;
    /** The splits that were in use before the switch. */
    wasActive: string[] | null;
  } | null;
};

export const newAttempt = (): ImportAttempt => ({ ids: new Map(), undo: null });

/** Takes back whatever a failed try saved. Deleting workouts and the split removes their rows too. */
async function undoAttempt(attempt: ImportAttempt) {
  const u = attempt.undo;
  if (!u) return;
  // The old split comes first: it matters most if the connection drops again part way.
  if (u.wasActive?.length) check(await supabase.from("routines").update({ is_active: true }).in("id", u.wasActive));
  await removeSessions(u.sessionIds);
  check(await supabase.from("routines").delete().eq("id", u.routineId));
  if (u.missed) {
    await save("workout_sessions", u.missed.sessions);
    await save("session_exercise_status", u.missed.statuses, "session_id,exercise_id");
  }
  attempt.undo = null;
}

const reason = (e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  return /fetch|network|load failed|connection/i.test(message) ? "The connection dropped." : `Something went wrong (${message}).`;
};

const LEFTOVERS =
  "Part of this import may still be saved. Press Import again when you have signal: that is cleared first, so nothing is added twice.";

export type RunOptions = Omit<PlanOptions, "existing"> & { routineName: string; makeActive: boolean };

/** Which workouts a plan writes, for telling whether two plans come to the same thing. */
const outline = (p: ImportPlan) => p.sessions.map((s) => `${s.week}:${s.day}:${s.date}`).join();

/**
 * Writes the split and every past workout, exactly as in `shown`, the plan on the screen. The split
 * in use is only switched once everything else is saved, and a failure puts things back as they were.
 */
export async function runImport(sheet: Sheet, opts: RunOptions, shown: ImportPlan, attempt: ImportAttempt): Promise<void> {
  try {
    await undoAttempt(attempt);
  } catch (e) {
    throw new Error(`${reason(e)} ${LEFTOVERS}`);
  }

  const idFor = (key: string) => {
    if (!attempt.ids.has(key)) attempt.ids.set(key, crypto.randomUUID());
    return attempt.ids.get(key)!;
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
  const undo: NonNullable<ImportAttempt["undo"]> = { routineId, sessionIds: plan.sessions.map(sessionId), missed: null, wasActive: null };
  attempt.undo = undo;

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
    await save("exercises", fresh);

    const dayId = (day: number) => idFor(`day ${days[day].row}`);
    await save("routines", [{ id: routineId, name: opts.routineName, is_active: false }]);
    await save(
      "routine_days",
      days.map((d, i) => ({ id: dayId(i), routine_id: routineId, name: d.name, position: i, is_rest: d.rest })),
    );
    await save(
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
    await save(
      "workout_sessions",
      plan.sessions.map((s) => {
        const at = new Date(Math.min(now, new Date(`${s.date}T12:00:00`).getTime())).toISOString();
        return { id: sessionId(s), routine_day_id: dayId(s.day), day_name: days[s.day].name, session_date: s.date, started_at: at, completed_at: at };
      }),
    );
    await save(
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
    await save(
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
      await removeSessions(replaced);
    }

    if (opts.makeActive) {
      const before = check(await supabase.from("routines").select("id").eq("is_active", true)) as { id: string }[];
      undo.wasActive = before.map((r) => r.id);
      // On before off, so there is a split in use at every moment.
      check(await supabase.from("routines").update({ is_active: true, schedule_from: opts.today }).eq("id", routineId));
      check(await supabase.from("routines").update({ is_active: false }).eq("is_active", true).neq("id", routineId));
    }
    attempt.undo = null;
  } catch (e) {
    try {
      await undoAttempt(attempt);
    } catch {
      throw new Error(`${reason(e)} ${LEFTOVERS}`);
    }
    throw new Error(`${reason(e)} Nothing was imported, so you can try again.`);
  }
}

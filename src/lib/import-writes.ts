import { dateSpan, isEmptyDay, planImport, type ExistingWorkout, type ImportPlan, type PlannedSession, type PlanOptions } from "./run-import";
import { weekdayOf, type Sheet } from "./sheet-import";
import { addDays, parseYmd } from "./format";
import { supabase } from "./supabase";
import { hasUnsaved } from "./unsaved";

// How an import reaches the database. The split is saved first under a working name and not in use,
// then its workouts. One last change gives the split its name and puts it into use. So whatever
// happens part way, the name says how far it got: until then everything is the import's own and can
// be taken back, and from then on it is the user's and only ever gets finished.

const PAGE = 1000;

type Reply<T> = { data: T | null; error: { message: string } | null; status: number };

/** The database answered, and said no. Asking again would get the same answer. */
class Refused extends Error {}

export function check<T>({ data, error, status }: Reply<T>): T {
  if (!error) return data as T;
  // No answer, a struggling server, or a sign-in being renewed are worth trying again later.
  if (!status || status >= 500 || status === 401 || status === 408 || status === 429) throw new Error(error.message);
  throw new Refused(error.message);
}

/** A request on a dying connection can hang for minutes, with the import seeming to run all along. */
const timeout = () => AbortSignal.timeout(30_000);

/** Reads every row of a query, however many pages that takes. */
async function readAll<T>(page: (from: number, to: number) => PromiseLike<Reply<unknown>>): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const got = check(await page(rows.length, rows.length + PAGE - 1)) as T[];
    rows.push(...got);
    if (got.length < PAGE) return rows;
  }
}

/** Does something for a list of ids, a few at a time so the address of the request stays short. */
async function inParts<T>(ids: string[], work: (part: string[]) => PromiseLike<Reply<unknown>>): Promise<T[]> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 100) rows.push(...((check(await work(ids.slice(i, i + 100))) ?? []) as T[]));
  return rows;
}

const WORKOUT = "id,session_date,set_logs(id),session_exercise_status(exercise_id,status)";

/** Workouts already logged between two dates, both included. */
export const fetchExisting = (from: string, to: string) =>
  readAll<ExistingWorkout>((a, b) =>
    supabase.from("workout_sessions").select(WORKOUT).gte("session_date", from).lte("session_date", to).order("id").range(a, b).abortSignal(timeout()),
  );

// --- What is remembered while an import runs --------------------------------------------

/** Everything an import is about to write, kept on the device until it has all landed or been taken back. */
export type ImportRecord = {
  version: 2;
  /** When it was started. */
  at: number;
  routineId: string;
  name: string;
  exercises: string[];
  /** Sets as "exercise:number:weight:reps" and injuries as "exercise", where exercise is a place in the list above. */
  workouts: { id: string; date: string; sets: string[]; injuries: number[] }[];
  /** Missed days that the import takes the place of. */
  missed: string[];
  /** The splits in use before this one, which go out of use with it. Empty if it is not to be used. */
  wasActive: string[];
  /** Set once taking it back has begun. */
  clearing?: boolean;
};

/** Where an import keeps its record. */
export type Journal = {
  read: () => ImportRecord | null;
  write: (record: ImportRecord | null) => void;
  /** Throws once the account the import belongs to is no longer the one signed in. */
  sameUser: () => void;
};

/** A cell can hold a page of text, and a name can't. */
const short = (name: string) => name.slice(0, 200);

const workingName = (record: ImportRecord) => `${record.name} (importing…)`;

// --- After an import that was cut off ---------------------------------------------------

/** "done" when all of it had landed after all, "kept" when some was left because it has been used since. */
export type Settled = "done" | "cleared" | "kept";

type OwnWorkout = {
  id: string;
  session_date: string;
  set_logs: { exercise_id: string; set_number: number; weight: number; reps: number }[];
  session_exercise_status: { exercise_id: string; status: string }[];
};

/** Whether a workout holds nothing but what the import wrote, or the part of it that arrived. */
function untouched(now: OwnWorkout, record: ImportRecord): boolean {
  const planned = record.workouts.find((w) => w.id === now.id);
  if (!planned || planned.date !== now.session_date) return false;
  const place = (id: string) => record.exercises.indexOf(id);
  const sets = new Set(planned.sets);
  return (
    now.set_logs.every((s) => sets.has(`${place(s.exercise_id)}:${s.set_number}:${Number(s.weight)}:${s.reps}`)) &&
    now.session_exercise_status.every((x) => x.status === "injury" && planned.injuries.includes(place(x.exercise_id)))
  );
}

/** The last steps, once the import is the user's: the old split goes out of use and replaced missed days go. */
async function finish(record: ImportRecord, active: boolean, journal: Journal) {
  // If another split has been chosen since, that choice stands.
  if (active && record.wasActive.length) {
    journal.sameUser();
    check(await supabase.from("routines").update({ is_active: false }).in("id", record.wasActive).eq("is_active", true).abortSignal(timeout()));
  }
  const missed = await inParts<ExistingWorkout>(record.missed, (part) => supabase.from("workout_sessions").select(WORKOUT).in("id", part).abortSignal(timeout()));
  const empty = missed.filter(isEmptyDay).map((w) => w.id);
  journal.sameUser();
  await inParts(empty, (part) => supabase.from("workout_sessions").delete().in("id", part).abortSignal(timeout()));
}

/**
 * Brings an import that was cut off to an end. It looks at what is there now and never touches
 * anything the user has changed, added to or started using.
 */
export async function settleImport(record: ImportRecord, journal: Journal): Promise<Settled> {
  const split = check(
    await supabase.from("routines").select("id,name,is_active,routine_days(id)").eq("id", record.routineId).abortSignal(timeout()).maybeSingle(),
  ) as { name: string; is_active: boolean; routine_days: { id: string }[] } | null;

  if (split && split.name !== workingName(record)) {
    await finish(record, split.is_active, journal);
    return "done";
  }
  const own = await inParts<OwnWorkout>(
    record.workouts.map((w) => w.id),
    (part) =>
      supabase
        .from("workout_sessions")
        .select("id,session_date,set_logs(exercise_id,set_number,weight,reps),session_exercise_status(exercise_id,status)")
        .in("id", part)
        .abortSignal(timeout()),
  );
  if (!split && !own.length) return "cleared";
  // Workouts can't arrive before their split, so if it is gone it was deleted on purpose since.
  if (!split && !record.clearing) return "kept";
  // Sets logged here without signal count too, though the database has yet to hear of them.
  const ours = own.filter((w) => untouched(w, record) && !hasUnsaved(w.id)).map((w) => w.id);
  const onSplit = split
    ? await inParts<{ id: string }>(
        split.routine_days.map((d) => d.id),
        (part) => supabase.from("workout_sessions").select("id").in("routine_day_id", part).abortSignal(timeout()),
      )
    : [];
  const inUse = !!split && (split.is_active || onSplit.some((w) => !ours.includes(w.id)));
  // Long after, a half-finished import has become part of the history if anything in it was used.
  const old = Date.now() - record.at > 24 * 60 * 60 * 1000;
  const keepSplit = () => supabase.from("routines").update({ name: record.name }).eq("id", record.routineId).abortSignal(timeout());
  journal.sameUser();
  if (old && (inUse || ours.length < own.length)) {
    check(await keepSplit());
    return "kept";
  }

  if (split && !inUse) {
    journal.write({ ...record, clearing: true });
    const gone = check(
      await supabase.from("routines").delete().eq("id", record.routineId).eq("name", workingName(record)).eq("is_active", false).select("id").abortSignal(timeout()),
    ) as unknown[];
    // It was finished or put into use a moment ago, so look again.
    if (!gone.length) return settleImport({ ...record, clearing: false }, journal);
  }
  journal.sameUser();
  await inParts(ours, (part) => supabase.from("workout_sessions").delete().in("id", part).abortSignal(timeout()));
  if (inUse) check(await keepSplit());
  return inUse || ours.length < own.length ? "kept" : "cleared";
}

/** Settles whatever an earlier import left. Throws only if the database can't be reached, and then it stays for later. */
export async function settleLeftover(journal: Journal): Promise<Settled | null> {
  const record = journal.read();
  if (!record) return null;
  journal.sameUser();
  let result: Settled = "kept";
  try {
    result = await settleImport(record, journal);
  } catch (e) {
    // Trying for ever would only get in the way. What is left stays as it is, for the user to sort out.
    if (!(e instanceof Refused)) throw e;
  }
  journal.write(null);
  return result;
}

// --- Importing --------------------------------------------------------------------------

const reason = (e: unknown) => {
  const message = e instanceof Error ? e.message : String(e);
  return /fetch|network|load failed|connection|abort|timed? ?out/i.test(message) ? "The connection dropped." : `Something went wrong (${message}).`;
};

const LATER = "Part of this import may have been saved. That is sorted out as soon as you have signal, so nothing is added twice.";

export type RunOptions = Omit<PlanOptions, "existing"> & { routineName: string; makeActive: boolean };

/** Which workouts a plan writes, for telling whether two plans come to the same thing. */
const outline = (p: ImportPlan) => p.sessions.map((s) => `${s.week}:${s.day}:${s.date}`).join();

/**
 * Writes the split and every past workout, exactly as in `shown`, the plan on the screen.
 * Throws with a message for the screen if that didn't work out. "earlier" means it stopped because
 * the import before it turned out to have gone through, which changes what there is to add.
 */
export async function runImport(sheet: Sheet, opts: RunOptions, shown: ImportPlan, journal: Journal): Promise<"done" | "earlier"> {
  let plan: ImportPlan;
  let known: { id: string; name: string }[];
  let wasActive: string[] = [];
  try {
    if ((await settleLeftover(journal)) === "done") return "earlier";
    const span = dateSpan(sheet, opts);
    plan = planImport(sheet, { ...opts, existing: span ? await fetchExisting(span.from, span.to) : [] });
    known = await readAll((a, b) => supabase.from("exercises").select("id,name").order("id").range(a, b).abortSignal(timeout()));
    if (opts.makeActive) {
      const before = check(await supabase.from("routines").select("id").eq("is_active", true).abortSignal(timeout())) as { id: string }[];
      wasActive = before.map((r) => r.id);
    }
  } catch (e) {
    throw new Error(`${reason(e)} Nothing was imported.`);
  }
  if (outline(plan) !== outline(shown)) {
    throw new Error("Your logged workouts have changed since this page checked them. Look over the numbers, then press Import again. Nothing was imported yet.");
  }

  const { days } = plan.analysis;
  // Exercises are shared by name, so an imported "Lat pulldown" joins an existing one.
  const byName = new Map(known.map((e) => [e.name.trim().toLowerCase(), e.id]));
  const fresh: { id: string; name: string }[] = [];
  for (const ex of days.flatMap((d) => d.exercises)) {
    if (byName.has(ex.key)) continue;
    const id = crypto.randomUUID();
    byName.set(ex.key, id);
    fresh.push({ id, name: short(ex.name) });
  }
  const exercises = [...new Set(days.flatMap((d) => d.exercises.map((ex) => byName.get(ex.key)!)))];
  const place = (key: string) => exercises.indexOf(byName.get(key)!);
  const routineId = crypto.randomUUID();
  const dayIds = days.map(() => crypto.randomUUID());
  const workouts: (PlannedSession & { id: string })[] = plan.sessions.map((s) => ({ ...s, id: crypto.randomUUID() }));
  const record: ImportRecord = {
    version: 2,
    at: Date.now(),
    routineId,
    name: opts.routineName,
    exercises,
    workouts: workouts.map((s) => ({
      id: s.id,
      date: s.date,
      sets: s.sets.flatMap(({ exercise, list }) => list.map((set, i) => `${place(exercise.key)}:${i + 1}:${set.weight}:${set.reps}`)),
      injuries: s.injuries.map((ex) => place(ex.key)),
    })),
    missed: plan.replaces,
    wasActive,
  };
  const save = async (table: string, rows: object[], onConflict = "id") => {
    for (let i = 0; i < rows.length; i += 400) {
      journal.sameUser();
      check(await supabase.from(table).upsert(rows.slice(i, i + 400), { onConflict }).abortSignal(timeout()));
    }
  };
  // Written down before the first change, so even a closed tab can be sorted out after.
  journal.write(record);

  try {
    await save("exercises", fresh);
    await save("routines", [{ id: routineId, name: workingName(record), is_active: false }]);
    await save(
      "routine_days",
      days.map((d, i) => ({ id: dayIds[i], routine_id: routineId, name: short(d.name), position: i, is_rest: d.rest })),
    );
    await save(
      "routine_day_exercises",
      days.flatMap((d, i) =>
        d.exercises.map((ex, position) => ({
          id: crypto.randomUUID(),
          routine_day_id: dayIds[i],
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
      workouts.map((s) => {
        const at = new Date(Math.min(now, new Date(`${s.date}T12:00:00`).getTime())).toISOString();
        return { id: s.id, routine_day_id: dayIds[s.day], day_name: short(days[s.day].name), session_date: s.date, started_at: at, completed_at: at };
      }),
    );
    await save(
      "set_logs",
      workouts.flatMap((s) =>
        s.sets.flatMap(({ exercise, list }) =>
          list.map((set, i) => ({
            id: crypto.randomUUID(),
            session_id: s.id,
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
      workouts.flatMap((s) => s.injuries.map((ex) => ({ session_id: s.id, exercise_id: byName.get(ex.key), status: "injury" }))),
      "session_id,exercise_id",
    );

    // A full week of days named after weekdays stays on them, rather than carrying on in order from today.
    const first = days.length === 7 ? weekdayOf(days[0].name) : null;
    const startsOn = first == null ? null : addDays(opts.today, -((parseYmd(opts.today).getDay() - first + 7) % 7));
    // Everything is there. This one change makes it count.
    journal.sameUser();
    const named = check(
      await supabase
        .from("routines")
        .update({ name: opts.routineName, ...(opts.makeActive ? { is_active: true, schedule_from: opts.today } : {}), ...(startsOn ? { starts_on: startsOn, starts_on_set_at: new Date().toISOString() } : {}) })
        .eq("id", routineId)
        .select("id")
        .abortSignal(timeout()),
    ) as unknown[];
    if (!named.length) throw new Error("the split was deleted while it was being saved");
    await finish(record, opts.makeActive, journal);
    journal.write(null);
    return "done";
  } catch (e) {
    let settled: Settled | null;
    try {
      settled = await settleLeftover(journal);
    } catch {
      throw new Error(`${reason(e)} ${LATER}`);
    }
    // Only an answer was lost: the import itself had gone through.
    if (settled === "done") return "done";
    throw new Error(
      settled === "kept"
        ? `${reason(e)} The import didn't finish. Workouts you have changed since were kept.`
        : `${reason(e)} Nothing was imported, so you can try again.`,
    );
  }
}

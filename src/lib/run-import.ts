import { addDays, ymd } from "./format";
import { analyze, parseCell, type Grid } from "./sheet-import";
import { supabase, unwrap } from "./supabase";

export type ImportOptions = {
  /** Date of the first day of week 1, YYYY-MM-DD. */
  startDate: string;
  plateLb: number;
  /** How many weeks to bring in, counting from week 1. */
  weeks: number;
  routineName: string;
  makeActive: boolean;
};

export type ImportPlan = {
  sessions: { week: number; day: number; date: string; sets: number; injuries: number }[];
  /** Sessions left out because their date has not happened yet. */
  futureSkipped: number;
};

/** Which sessions an import would create. Week w, day d lands on start + 7w + d days. */
export function planImport(grid: Grid, opts: Pick<ImportOptions, "startDate" | "plateLb" | "weeks">): ImportPlan {
  const a = analyze(grid, opts.plateLb);
  const today = ymd();
  const sessions: ImportPlan["sessions"] = [];
  let futureSkipped = 0;
  a.weekCols.slice(0, opts.weeks).forEach((col, week) => {
    a.days.forEach((day, d) => {
      let sets = 0;
      let injuries = 0;
      for (const ex of day.exercises) {
        const read = parseCell(grid[ex.row][col] ?? "", opts.plateLb);
        if (read.kind === "set") sets++;
        if (read.kind === "injury") injuries++;
      }
      if (sets + injuries === 0) return;
      const date = addDays(opts.startDate, week * 7 + d);
      if (date > today) futureSkipped++;
      else sessions.push({ week, day: d, date, sets, injuries });
    });
  });
  return { sessions, futureSkipped };
}

/**
 * A guess at the last week that was really trained. Sheets often carry numbers
 * forward into future weeks, which shows up as a sharp drop in filled cells.
 */
export function likelyLastWeek(grid: Grid, plateLb: number): number {
  const a = analyze(grid, plateLb);
  const filled = a.weekCols.map(
    (col) =>
      a.days.flatMap((d) => d.exercises).filter((ex) => parseCell(grid[ex.row][col] ?? "", plateLb).kind === "set").length,
  );
  const most = Math.max(0, ...filled);
  let last = filled.length;
  while (last > 1 && filled[last - 1] < most * 0.5) last--;
  return Math.max(1, last);
}

async function insertAll(table: string, rows: object[]) {
  for (let i = 0; i < rows.length; i += 400) {
    const { error } = await supabase.from(table).insert(rows.slice(i, i + 400));
    if (error) throw new Error(error.message);
  }
}

/** Writes the split and every past session. Removes what it created if any step fails. */
export async function runImport(grid: Grid, opts: ImportOptions): Promise<{ sessions: number; sets: number }> {
  const a = analyze(grid, opts.plateLb);
  const plan = planImport(grid, opts);
  const routineId = crypto.randomUUID();
  const sessionIds: string[] = [];

  try {
    // Exercises are shared by name, so an imported "Lat pulldown" joins an existing one.
    const existing = unwrap(await supabase.from("exercises").select("id,name")) as { id: string; name: string }[];
    const byName = new Map(existing.map((e) => [e.name.toLowerCase(), e.id]));
    const fresh: { id: string; name: string }[] = [];
    for (const day of a.days) {
      for (const ex of day.exercises) {
        const key = ex.name.toLowerCase();
        if (!byName.has(key)) {
          const id = crypto.randomUUID();
          byName.set(key, id);
          fresh.push({ id, name: ex.name });
        }
      }
    }
    await insertAll("exercises", fresh);

    if (opts.makeActive) await supabase.from("routines").update({ is_active: false }).eq("is_active", true);
    await insertAll("routines", [{ id: routineId, name: opts.routineName, is_active: opts.makeActive, schedule_from: ymd() }]);

    const dayIds = a.days.map(() => crypto.randomUUID());
    await insertAll(
      "routine_days",
      a.days.map((d, i) => ({ id: dayIds[i], routine_id: routineId, name: d.name, position: i })),
    );
    await insertAll(
      "routine_day_exercises",
      a.days.flatMap((d, i) =>
        d.exercises.map((ex, position) => ({
          routine_day_id: dayIds[i],
          exercise_id: byName.get(ex.name.toLowerCase()),
          position,
          target_sets: ex.target.sets,
          rep_min: ex.target.repMin,
          rep_max: ex.target.repMax,
          to_failure: ex.target.toFailure,
        })),
      ),
    );

    const sessions: object[] = [];
    const sets: object[] = [];
    const statuses: object[] = [];
    for (const s of plan.sessions) {
      const id = crypto.randomUUID();
      sessionIds.push(id);
      const day = a.days[s.day];
      const at = new Date(`${s.date}T12:00:00`).toISOString();
      sessions.push({ id, routine_day_id: dayIds[s.day], day_name: day.name, session_date: s.date, started_at: at, completed_at: at });
      const setNumber = new Map<string, number>();
      const flagged = new Set<string>();
      for (const ex of day.exercises) {
        const exerciseId = byName.get(ex.name.toLowerCase())!;
        const read = parseCell(grid[ex.row][a.weekCols[s.week]] ?? "", opts.plateLb);
        if (read.kind === "set") {
          const n = (setNumber.get(exerciseId) ?? 0) + 1;
          setNumber.set(exerciseId, n);
          sets.push({ session_id: id, exercise_id: exerciseId, set_number: n, weight: read.weight, reps: read.reps });
        } else if (read.kind === "injury" && !flagged.has(exerciseId)) {
          flagged.add(exerciseId);
          statuses.push({ session_id: id, exercise_id: exerciseId, status: "injury" });
        }
      }
    }
    await insertAll("workout_sessions", sessions);
    await insertAll("set_logs", sets);
    await insertAll("session_exercise_status", statuses);
    return { sessions: sessions.length, sets: sets.length };
  } catch (e) {
    // Leave nothing half-imported. Deleting sessions and the split cascades to their rows.
    for (let i = 0; i < sessionIds.length; i += 200) {
      await supabase.from("workout_sessions").delete().in("id", sessionIds.slice(i, i + 200));
    }
    await supabase.from("routines").delete().eq("id", routineId);
    throw e;
  }
}

"use client";

import Link from "next/link";
import { Fragment } from "react";
import { LinkButton, NotLoaded } from "@/components/ui";
import { addDays, dateRange, num, repRange, shortDate, weekNumber } from "@/lib/format";
import { HISTORY_LIMIT, isEmptyDay, isSkippedDay, useRoutines, useWorkoutHistory } from "@/lib/hooks";
import type { HistorySession, Routine } from "@/lib/types";

type SheetRow = { exerciseId: string; name: string; target: string | null };
type SheetDay = { key: string; name: string; rows: SheetRow[]; weeks: Map<number, HistorySession[]> };

/**
 * Lays workouts out like a lifting spreadsheet: a block of exercises per day of the split and a
 * column per week. The current split comes first, in its own order, then anything logged on days
 * or exercises that have since left it.
 */
function buildSheet(sessions: HistorySession[], start: string, routine: Routine | undefined) {
  const days = new Map<string, SheetDay>();
  const byName = new Map<string, string>();
  for (const d of routine?.routine_days ?? []) {
    if (d.is_rest) continue;
    const rows = new Map<string, SheetRow>();
    for (const e of d.routine_day_exercises) {
      if (rows.has(e.exercise_id)) continue;
      const target = `${e.target_sets} × ${repRange(e.rep_min, e.rep_max, e.to_failure)}`;
      rows.set(e.exercise_id, { exerciseId: e.exercise_id, name: e.exercises.name, target });
    }
    days.set(d.id, { key: d.id, name: d.name, rows: [...rows.values()], weeks: new Map() });
    const name = d.name.trim().toLowerCase();
    if (!byName.has(name)) byName.set(name, d.id);
  }

  let first = Infinity;
  let last = 1;
  // Oldest first, so exercises no longer in the split are listed in the order they were done.
  for (const s of [...sessions].reverse()) {
    // Nothing to put in the sheet: a workout that was cleared, or a skipped day from before week 1.
    if (isEmptyDay(s) || s.session_date < start) continue;
    const name = s.day_name.trim().toLowerCase();
    // A workout from an older split joins the current day of the same name.
    const key = s.routine_day_id && days.has(s.routine_day_id) ? s.routine_day_id : (byName.get(name) ?? `name:${name}`);
    let day = days.get(key);
    if (!day) days.set(key, (day = { key, name: s.day_name, rows: [], weeks: new Map() }));
    for (const x of [...s.set_logs, ...s.session_exercise_status]) {
      if (!day.rows.some((r) => r.exerciseId === x.exercise_id)) {
        day.rows.push({ exerciseId: x.exercise_id, name: x.exercises.name, target: null });
      }
    }
    const week = weekNumber(start, s.session_date);
    day.weeks.set(week, [...(day.weeks.get(week) ?? []), s]);
    first = Math.min(first, week);
    last = Math.max(last, week);
  }
  const weeks = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  return { days: [...days.values()].filter((d) => d.rows.length > 0), weeks };
}

/** Opens on the latest week, which is the last column. */
function showLatestWeek(box: HTMLDivElement | null) {
  if (!box) return;
  const max = box.scrollWidth - box.clientWidth;
  // A few pixels past the start of a column would only hide the edge of its text.
  const first = box.querySelector("th")?.offsetWidth ?? 0;
  const starts = [...box.querySelectorAll<HTMLElement>("thead th")].slice(1).map((th) => th.offsetLeft - first);
  box.scrollLeft = starts.find((x) => x <= max && max - x < 24) ?? max;
}

const line = "border-r border-b border-line";
const stuck = `sticky left-0 border-l ${line}`;

export function HistorySheet() {
  const history = useWorkoutHistory();
  const routines = useRoutines();

  if (!history.data || !routines.data) return <NotLoaded queries={[history, routines]} rows={8} />;
  const { start, sessions } = history.data;
  if (!start || sessions.length === 0) {
    return (
      <div className="rounded-lg bg-surface p-5">
        <p className="text-ink-2">Workouts fill in here like a spreadsheet, with a column for each week.</p>
        <LinkButton href="/workout" variant="primary" className="mt-4">
          Go to workout
        </LinkButton>
      </div>
    );
  }
  const routine = routines.data.find((r) => r.is_active) ?? routines.data[0];
  const { days, weeks } = buildSheet(sessions, start, routine);

  return (
    <>
      <div
        ref={showLatestWeek}
        role="region"
        aria-label="Workout spreadsheet"
        tabIndex={0}
        className="max-h-[calc(100dvh-15rem)] min-h-64 overflow-auto rounded-md md:max-h-[calc(100dvh-12rem)]"
      >
        <table className="border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th scope="col" className={`${stuck} top-0 z-20 w-36 max-w-36 min-w-36 border-t bg-surface-2 px-2.5 py-2 text-left font-semibold text-ink-2 md:w-52 md:max-w-52 md:min-w-52`}>
                Exercise
              </th>
              {weeks.map((w) => {
                const from = addDays(start, (w - 1) * 7);
                return (
                  <th key={w} scope="col" className={`${line} num sticky top-0 z-10 min-w-28 border-t bg-surface-2 px-2.5 py-2 text-left font-semibold whitespace-nowrap`}>
                    Week {w}
                    <span className="block text-xs font-normal text-ink-2">{dateRange(from, addDays(from, 6))}</span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <Fragment key={day.key}>
                <tr>
                  <th scope="row" className={`${stuck} z-10 bg-surface-2 px-2.5 py-2 text-left text-base font-bold`}>
                    {day.name}
                  </th>
                  {weeks.map((w) => (
                    <td key={w} className={`${line} num bg-surface-2 px-2.5 py-2 text-xs whitespace-nowrap text-ink-2`}>
                      {day.weeks.get(w)?.map((s) => (
                        <span key={s.id} className="block">
                          {shortDate(s.session_date)}
                          {isSkippedDay(s) ? <span className="block font-semibold text-warn">Skipped</span> : null}
                        </span>
                      ))}
                    </td>
                  ))}
                </tr>
                {day.rows.map((row) => (
                  <tr key={row.exerciseId}>
                    <th scope="row" className={`${stuck} z-10 max-w-36 bg-surface px-2.5 py-2 text-left align-top font-medium md:max-w-52`}>
                      <Link href={`/history?exercise=${row.exerciseId}&from=weeks`} className="break-words underline-offset-4 hover:underline">
                        {row.name}
                      </Link>
                      {row.target ? <span className="num block text-xs font-normal text-ink-2">{row.target}</span> : null}
                    </th>
                    {weeks.map((w) => (
                      <td key={w} className={`${line} num bg-surface px-2.5 py-2 align-top whitespace-nowrap`}>
                        <Cell sessions={day.weeks.get(w)} exerciseId={row.exerciseId} />
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {sessions.length === HISTORY_LIMIT ? (
        <p className="mt-3 text-sm text-ink-3">Showing your most recent {HISTORY_LIMIT} workouts.</p>
      ) : null}
    </>
  );
}

/** What was logged for one exercise in one week, a set per line. A day done twice that week is split by a rule. */
function Cell({ sessions, exerciseId }: { sessions: HistorySession[] | undefined; exerciseId: string }) {
  const parts = (sessions ?? [])
    // The day's own heading already says it was skipped.
    .filter((s) => !isSkippedDay(s))
    .map((s) => ({
      id: s.id,
      sets: s.set_logs.filter((x) => x.exercise_id === exerciseId).sort((a, b) => a.set_number - b.set_number),
      status: s.session_exercise_status.find((x) => x.exercise_id === exerciseId)?.status,
    }))
    .filter((p) => p.sets.length > 0 || p.status);
  return parts.map((p, i) => (
    <div key={p.id} className={i ? "mt-1.5 border-t border-line pt-1.5" : ""}>
      {p.sets.map((x) => (
        <div key={x.set_number}>
          {num(Number(x.weight), 2)} × {x.reps}
        </div>
      ))}
      {p.status ? <div className="font-semibold text-warn">{p.status === "injury" ? "Injury" : "Skipped"}</div> : null}
    </div>
  ));
}

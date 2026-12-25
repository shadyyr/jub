import { addDays, parseYmd } from "./format";
import type { Routine, RoutineDay, WorkoutSession } from "./types";

/** A workout left open keeps going past midnight for this long, then counts as over. */
const OPEN_FOR_MS = 6 * 60 * 60 * 1000;
/** After a longer break than this, only the most recent missed days are recorded. */
const MAX_DAYS_BACK = 14;

export type Schedule = {
  /** The workout in progress, if there is one. */
  open: WorkoutSession | null;
  /** The day of the split to show first. */
  currentId: string;
  /** The next day with something to train, today included. */
  nextId: string;
  /** When each day of the split comes up, by day id. */
  dates: Map<string, string>;
  /** Training days that passed with nothing logged, oldest first. */
  missed: { day_id: string; date: string }[];
};

const daysBetween = (from: string, to: string) =>
  Math.round((parseYmd(to).getTime() - parseYmd(from).getTime()) / 86_400_000);

export const isTrainable = (d: RoutineDay) => !d.is_rest && d.routine_day_exercises.length > 0;

/**
 * Lays the split over the calendar, one day of the split per date, rest days included.
 * It carries on from the last workout logged on the split and keeps moving whether or not
 * anything is logged. `recent` is newest first.
 */
export function scheduleOf(routine: Routine, recent: WorkoutSession[], today: string, now = Date.now()): Schedule {
  const days = routine.routine_days;
  const n = days.length;
  const wrap = (i: number) => ((i % n) + n) % n;
  const last = recent.find((s) => days.some((d) => d.id === s.routine_day_id));
  const open =
    last && !last.completed_at && (last.session_date >= today || now - Date.parse(last.started_at) < OPEN_FOR_MS)
      ? last
      : null;

  // `slot` is the day of the split that falls on `date`.
  let slot: number;
  let date = today;
  const missed: Schedule["missed"] = [];
  if (!last) {
    // Nothing logged on this split yet, so it waits at its first training day.
    slot = Math.max(0, days.findIndex(isTrainable));
  } else {
    slot = days.findIndex((d) => d.id === last.routine_day_id);
    if (!open) {
      // The split resumes the day after the latest workout of any kind, or when it was put into use.
      slot += 1;
      date = addDays(recent[0].session_date > last.session_date ? recent[0].session_date : last.session_date, 1);
      if (routine.schedule_from && routine.schedule_from > date) date = routine.schedule_from;
      const gap = daysBetween(date, today);
      if (gap > 0) {
        for (let i = Math.max(0, gap - MAX_DAYS_BACK); i < gap; i++) {
          const d = days[wrap(slot + i)];
          if (isTrainable(d)) missed.push({ day_id: d.id, date: addDays(date, i) });
        }
        slot += gap;
        date = today;
      }
    }
  }

  const current = days[wrap(slot)];
  let next = current;
  for (let i = 0; i < n; i++) {
    const d = days[wrap(slot + i)];
    if (isTrainable(d)) {
      next = d;
      break;
    }
  }
  return {
    open,
    // With today's workout already done, look ahead to the next one rather than to a rest day.
    currentId: date > today ? next.id : current.id,
    nextId: next.id,
    dates: new Map(days.map((d, i) => [d.id, addDays(date, wrap(i - slot))])),
    missed,
  };
}

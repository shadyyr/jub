import { addDays, parseYmd, ymd } from "./format";
import type { RecentSession, Routine, RoutineDay, WorkoutSession } from "./types";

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
  /**
   * The date of each day of the split, by day id, for the pass through the split being shown.
   * Days already behind us keep the date they had; the next day to train has the date it comes up.
   */
  dates: Map<string, string>;
  /** The date that pass through the split began. */
  passFrom: string;
  /** Training days that passed with nothing logged, oldest first. */
  missed: { day_id: string; date: string }[];
};

const daysBetween = (from: string, to: string) =>
  Math.round((parseYmd(to).getTime() - parseYmd(from).getTime()) / 86_400_000);

export const isTrainable = (d: RoutineDay) => !d.is_rest && d.routine_day_exercises.length > 0;

/**
 * Lays the split over the calendar, one day of the split per date, rest days included.
 * It counts from the chosen start date, or from the last workout logged on the split if that
 * came later, and keeps moving whether or not anything is logged. `recent` is newest first.
 */
export function scheduleOf(routine: Routine, recent: WorkoutSession[], today: string, now = Date.now()): Schedule {
  const days = routine.routine_days;
  const n = days.length;
  const wrap = (i: number) => ((i % n) + n) % n;
  const slotOf = (s: WorkoutSession) => days.findIndex((d) => d.id === s.routine_day_id);
  const last = recent.find((s) => slotOf(s) >= 0);
  // Not always the one with the latest date: flying west can take someone back to the day before.
  const open =
    recent
      .filter((s) => slotOf(s) >= 0 && !s.completed_at && (s.session_date >= today || now - Date.parse(s.started_at) < OPEN_FOR_MS))
      .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at))[0] ?? null;
  const startsOn = routine.starts_on;
  const setAt = routine.starts_on_set_at;
  // The chosen date holds until a workout is logged after choosing it, on or past that date.
  const fromStart =
    !!startsOn && (!last || last.session_date < startsOn || (!!setAt && Date.parse(last.started_at) < Date.parse(setAt)));

  // `slot` is the day of the split that falls on `date`.
  let slot: number;
  let date = today;
  // The first date that can count as missed.
  let missedFrom = today;
  const afterLatest = recent.length ? addDays(recent[0].session_date, 1) : null;
  if (open) {
    slot = slotOf(open);
    // One still going past midnight belongs to the day it started on, and so do the dates around it.
    if (open.session_date < today) date = open.session_date;
  } else if (fromStart) {
    if (startsOn > today) {
      slot = 0;
      date = startsOn;
    } else {
      slot = daysBetween(startsOn, today);
      // Once today is trained, even as another day of the split, what matters is tomorrow's.
      if (last?.session_date === today) {
        slot += 1;
        date = addDays(today, 1);
      }
    }
    // Dates before the start, or before anything was planned, were never missed.
    const planned = afterLatest ?? (setAt ? startsOn : today);
    missedFrom = planned > startsOn ? planned : startsOn;
  } else if (last) {
    // The split resumes the day after the latest workout of any kind.
    slot = slotOf(last) + 1;
    date = afterLatest!;
    if (routine.schedule_from && routine.schedule_from > date) date = routine.schedule_from;
    missedFrom = date;
    const gap = daysBetween(date, today);
    if (gap > 0) {
      slot += gap;
      date = today;
    }
  } else {
    // Nothing logged on this split yet, so it waits at its first training day.
    slot = Math.max(0, days.findIndex(isTrainable));
  }
  if (routine.schedule_from && routine.schedule_from > missedFrom) missedFrom = routine.schedule_from;
  // Before the start date was last chosen or cleared, the split fell on other dates than it does now.
  const changed = setAt ? ymd(new Date(setAt)) : null;
  if (changed && changed > missedFrom) missedFrom = changed;

  const missed: Schedule["missed"] = [];
  for (let back = Math.min(MAX_DAYS_BACK, daysBetween(missedFrom, today)); back > 0; back--) {
    const d = days[wrap(slot - back)];
    if (isTrainable(d)) missed.push({ day_id: d.id, date: addDays(today, -back) });
  }

  const untilNext = Math.max(0, days.findIndex((_, i) => isTrainable(days[wrap(slot + i)])));
  const next = days[wrap(slot + untilNext)];
  // With today's workout already done, look ahead to the next one rather than to a rest day.
  const shown = date > today ? slot + untilNext : slot;
  // The tabs stay on the pass today belongs to until today is over, even once its last day is done.
  const todaySlot = last && last.session_date >= today && date > today ? slot - 1 : slot;
  const passStart = todaySlot - wrap(todaySlot);
  const dates = new Map(days.map((d, i) => [d.id, addDays(date, passStart + i - slot)]));
  dates.set(next.id, addDays(date, untilNext));
  return {
    open,
    currentId: days[wrap(shown)].id,
    nextId: next.id,
    dates,
    passFrom: addDays(date, passStart - slot),
    missed,
  };
}

/**
 * Every training day missed since missed days were last settled. Each is worked out as things stood
 * when the next workout was logged, as that moves the split on. Usually there is only today to ask
 * about, unless settling them failed before.
 */
export function missedSince(routine: Routine, recent: WorkoutSession[], today: string, now = Date.now()): Schedule["missed"] {
  // Before the first time, that is since the split was put in use.
  const settled = routine.skips_through ?? (routine.schedule_from ? addDays(routine.schedule_from, -1) : null);
  const trained = settled ? recent.map((s) => s.session_date).filter((d) => d > settled && d < today) : [];
  const days = [...new Set([...trained, today])].sort();
  const found = days.flatMap((day) => scheduleOf(routine, recent.filter((s) => s.session_date < day), day, now).missed);
  return [...new Map(found.map((m) => [m.date, m])).values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** The date the first day of the split falls on, this time round, counting a workout in progress as done. */
export function dayOneDate(routine: Routine, recent: WorkoutSession[], today: string): string {
  // One still open from before midnight is shown as today's, which would put its weekday out by one.
  const done = recent.map((s) => (s.completed_at ? s : { ...s, completed_at: s.started_at }));
  return scheduleOf(routine, done, today).passFrom;
}

/** Whether the split still falls on the dates its chosen start date gives it. */
export const linesUp = (routine: Routine, recent: WorkoutSession[], today: string) =>
  !routine.starts_on || daysBetween(routine.starts_on, dayOneDate(routine, recent, today)) % routine.routine_days.length === 0;

/** When the round that today belongs to began, counting whole rounds of the split from a start date. */
export function currentStart(startsOn: string, length: number, today: string): string {
  const since = daysBetween(startsOn, today);
  return since <= 0 ? startsOn : addDays(startsOn, Math.floor(since / length) * length);
}

/** Whether a workout has anything in it besides exercises marked skipped. */
export const wasTrained = (s: RecentSession) =>
  s.set_logs.length > 0 || s.session_exercise_status.some((x) => x.status !== "skipped");

/**
 * The workout already recorded for a day of the split in the pass being shown, trained or skipped.
 * The day coming up next has none: opening it starts a new workout.
 */
export function recordOf(dayId: string, schedule: Schedule, recent: RecentSession[], today: string): RecentSession | null {
  const mine = recent.filter((s) => s.routine_day_id === dayId && s.session_date <= today);
  // Whatever the schedule says is next, a day trained today opens today's workout.
  const done = mine.find((s) => s.session_date === today && wasTrained(s));
  if (done) return done;
  if (schedule.dates.get(dayId)! >= today || dayId === schedule.nextId) return null;
  // Making up or repeating a day moves the split along, so a workout from this time round can sit
  // before the date the pass would have begun. Look back over a full length of the split.
  const fullLength = addDays(today, 1 - schedule.dates.size);
  const from = schedule.passFrom < fullLength ? schedule.passFrom : fullLength;
  const last = mine.find((s) => s.session_date >= from);
  // Marked as missed on one device and trained on another: it was trained.
  return mine.find((s) => s.session_date === last?.session_date && wasTrained(s)) ?? last ?? null;
}

"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Equal, Minus, Plus, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, ErrorNote, Fold, LinkButton, NotLoaded, PageHeader, Panel } from "@/components/ui";
import { addDays, monthDay, num, numberChars, parseYmd, repRange, shortDate, typedNumber, ymd } from "@/lib/format";
import { useExercises, useRecentSessions, useRoutines, useToday } from "@/lib/hooks";
import { settleMissed } from "@/lib/missed";
import { recordOf, scheduleOf, wasTrained } from "@/lib/schedule";
import { supabase, unwrap } from "@/lib/supabase";
import {
  applySets,
  applyStatuses,
  dropRefused,
  hasUnsaved,
  retryRefused,
  saveSet,
  saveStatus,
  sendUnsaved,
  startSession,
  useUnsaved,
  withUnsaved,
  type StatusRow,
  giveNumbers,
  isKept,
} from "@/lib/unsaved";
import type {
  ExerciseStatus,
  LastSet,
  RecentSession,
  Routine,
  RoutineDay,
  RoutineDayExercise,
  SetLog,
  WorkoutSession,
} from "@/lib/types";

export default function WorkoutPage() {
  const now = useToday();
  const [today, setToday] = useState(now);
  // A new day starts the page over, on the day of the split that has come up. Not in the middle of
  // typing a set, though: that waits until the box is left, which is when the set is saved.
  useEffect(() => {
    if (now === today) return;
    let timer: ReturnType<typeof setTimeout>;
    const turn = () => {
      clearTimeout(timer);
      timer = setTimeout(() => !document.activeElement?.matches("main input") && setToday(now));
    };
    turn();
    document.addEventListener("focusout", turn);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("focusout", turn);
    };
  }, [now, today]);
  return <Workout key={today} today={today} />;
}

function Workout({ today }: { today: string }) {
  const routines = useRoutines();
  const recent = useRecentSessions();
  const [chosen, setChosen] = useState<string | null>(null);
  const [finished, setFinished] = useState<string | null>(null);
  // A day already trained that is being done again, by day id.
  const [again, setAgain] = useState<string | null>(null);
  const unsaved = useUnsaved();
  useMarkMissed(routines, recent, today, unsaved.sessions.length > 0);

  // Once there is something to show, a failed refresh in the background does not take it away.
  if (!routines.data || !recent.data) {
    return <NotLoaded queries={[routines, recent]} rows={6} />;
  }

  const sessions = withUnsaved(recent.data, unsaved);
  const routine = routines.data.find((r) => r.is_active) ?? routines.data[0];
  const days = routine?.routine_days ?? [];
  const training = days.filter((d) => !d.is_rest);

  if (!routine || training.length === 0) {
    return (
      <>
        <PageHeader title="Workout" />
        <div className="rounded-lg bg-surface p-5">
          <h2 className="text-lg font-semibold">Set up your split first</h2>
          <p className="mt-1 text-ink-2">
            Name your training days, add the exercises you do on each, and set how many sets and reps you aim for.
            Then this screen becomes your log.
          </p>
          <LinkButton href="/routine" variant="primary" className="mt-4">
            Build your split
          </LinkButton>
        </div>
      </>
    );
  }

  const schedule = scheduleOf(routine, sessions, today);
  const { open, currentId, nextId, dates } = schedule;
  const dayId = chosen ?? currentId;
  const day = days.find((d) => d.id === dayId) ?? training[0];
  const session = open && open.routine_day_id === day.id ? open : null;
  const recordFor = (id: string) => recordOf(id, schedule, sessions, today);
  const record = session ? null : recordFor(day.id);
  // A day already trained opens what was logged. A skipped one opens a new log, ready to make it up.
  const past = record && wasTrained(record) && again !== day.id ? record : null;
  const dayDate = record?.session_date ?? dates.get(day.id)!;
  const note = session
    ? null
    : record
      ? `${wasTrained(record) ? "Last logged" : "Skipped"} ${shortDate(dayDate)}.`
      : dayDate < today
        ? "Not done this time round."
        : dayDate > today
          ? `Planned for ${dayDate === addDays(today, 1) ? "tomorrow" : shortDate(dayDate)}.`
          : null;

  return (
    <>
      <PageHeader title="Workout">
        <LinkButton href="/routine" size="sm">
          <SlidersHorizontal size={16} aria-hidden />
          Edit split
        </LinkButton>
      </PageHeader>

      <div ref={showSelectedTab} role="tablist" aria-label={`${routine.name} days`} className="-mx-4 mb-5 flex gap-1.5 overflow-x-auto px-4 pt-1 [scrollbar-width:none] md:mx-0 md:px-0 [&::-webkit-scrollbar]:hidden">
        {days.map((d) => {
          const selected = d.id === day.id;
          // The date it was really done, if that was not the day the split had it down for.
          const done = recordFor(d.id)?.session_date;
          const date = done ?? dates.get(d.id)!;
          return (
            <button
              key={d.id}
              type="button"
              role="tab"
              aria-selected={selected}
              onClick={() => {
                setChosen(d.id);
                setFinished(null);
                setAgain(null);
              }}
              className="group/tab flex shrink-0 flex-col items-center gap-1"
            >
              <span className={`num text-xs font-medium ${date === today ? "text-ink" : "text-ink-3"}`}>
                {/* A training day that never happened this time round has no date to show. */}
                {!done && !d.is_rest && date < today ? "–" : dateLabel(date, today)}
              </span>
              <span
                className={`relative flex h-10 items-center rounded-full px-4 text-base font-semibold transition-colors duration-150 ${
                  selected
                    ? "bg-ink text-bg"
                    : d.is_rest
                      ? "text-ink-3 group-hover/tab:text-ink-2"
                      : "bg-surface-2 text-ink-2 group-hover/tab:text-ink"
                }`}
              >
                {d.name}
                {d.id === nextId && !selected ? (
                  <span aria-label="next up" className="absolute -top-1 -right-1 size-2.5 rounded-full border-2 border-bg bg-accent" />
                ) : null}
              </span>
            </button>
          );
        })}
      </div>

      {finished ? (
        <p role="status" className="anim-in mb-4 flex items-center gap-2 rounded-md bg-surface-2 px-3.5 py-3 text-sm font-medium">
          <Check size={16} aria-hidden /> {finished} logged. Next up is {days.find((d) => d.id === nextId)?.name}.
        </p>
      ) : null}

      {/* What was logged stays in reach, whatever the day has been changed to since. */}
      {day.is_rest && !session && !past ? (
        <p className="rounded-lg bg-surface p-5 text-ink-2">
          Rest day. Pick another day above if you are training anyway.
        </p>
      ) : day.routine_day_exercises.length === 0 && !session && !past ? (
        <div className="rounded-lg bg-surface p-5">
          <p className="text-ink-2">{day.name} has no exercises yet.</p>
          <LinkButton href="/routine" className="mt-3">
            Add exercises
          </LinkButton>
        </div>
      ) : (
        <>
          {past ? (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-md bg-surface-2 py-2 pr-2 pl-3.5 text-sm">
              <p>
                <span className="font-semibold">Logged {dayDate === today ? "today" : shortDate(dayDate)}.</span>{" "}
                <span className="text-ink-2">Changes save to that workout.</span>
              </p>
              <Button size="sm" variant="primary" className="shrink-0" onClick={() => setAgain(day.id)}>
                Do it again
              </Button>
            </div>
          ) : note ? (
            <p className="mb-4 rounded-md bg-surface-2 px-3.5 py-3 text-sm text-ink-2">{note} Anything you log here counts for today.</p>
          ) : null}
          <DayWorkout
            // Today's stays the same one when another device turns out to have started or finished it.
            key={past && past.session_date !== today ? past.id : `${day.id}${again === day.id ? " again" : ""}`}
            // While something is being typed here, another device's workout must not change the page to its day.
            onTouched={() => setChosen(day.id)}
            day={day}
            days={days}
            session={past ?? session}
            past={past?.session_date ?? null}
            onFinished={() => {
              setChosen(null);
              setAgain(null);
              setFinished(day.name);
            }}
          />
        </>
      )}
    </>
  );
}

/**
 * Records the training days that passed with nothing logged as skipped. The page does not wait
 * for it, and if it fails it is tried again on the next visit.
 */
function useMarkMissed(
  routines: UseQueryResult<Routine[]>,
  recent: UseQueryResult<RecentSession[]>,
  today: string,
  unsent: boolean,
) {
  const qc = useQueryClient();
  const asked = useRef(false);
  // Only act on what the server says now, never on a cached list that may miss a workout.
  // A workout still waiting to be sent would look like a missed day.
  const settled = !unsent && routines.isSuccess && recent.isSuccess && !routines.isFetching && !recent.isFetching;
  useEffect(() => {
    const routine = routines.data?.find((r) => r.is_active);
    if (!settled || asked.current || !routine?.routine_days.length) return;
    asked.current = true;
    settleMissed(routine, recent.data ?? [], today).then((added) => {
      if (!added) return;
      qc.invalidateQueries({ queryKey: ["sessions-recent"] });
      qc.invalidateQueries({ queryKey: ["history"] });
    });
  }, [settled, routines.data, recent.data, today, qc]);
}

/** On first show, brings the selected day into view when the row is wider than the screen. */
function showSelectedTab(row: HTMLDivElement | null) {
  const tab = row?.querySelector<HTMLElement>('[aria-selected="true"]');
  if (!row || !tab) return;
  const from = tab.getBoundingClientRect().left - row.getBoundingClientRect().left + row.scrollLeft;
  row.scrollLeft = from - (row.clientWidth - tab.offsetWidth) / 2;
}

/** "Today", "Tomorrow", then "Tue 22", short enough to sit above a day tab. */
function dateLabel(date: string, today: string): string {
  if (date === today) return "Today";
  if (date === addDays(today, 1)) return "Tomorrow";
  const d = parseYmd(date);
  return `${d.toLocaleDateString(undefined, { weekday: "short" })} ${d.getDate()}`;
}

/** One card per exercise: a day that lists one twice gets a single card with the sets of both. */
function mergeRepeats(list: RoutineDayExercise[]): RoutineDayExercise[] {
  const byExercise = new Map<string, RoutineDayExercise>();
  for (const x of list) {
    const first = byExercise.get(x.exercise_id);
    byExercise.set(x.exercise_id, first ? { ...first, target_sets: Math.min(20, first.target_sets + x.target_sets) } : x);
  }
  return [...byExercise.values()];
}

/** The sets from the last time each exercise was done before a date, for looking back at a workout. */
async function setsBefore(date: string, exerciseIds: string[]): Promise<LastSet[]> {
  const rows = unwrap(
    await supabase
      .from("set_logs")
      .select("exercise_id,session_id,set_number,weight,reps,workout_sessions!inner(session_date,day_name,started_at)")
      .in("exercise_id", exerciseIds)
      .lt("workout_sessions.session_date", date)
      .order("workout_sessions(session_date)", { ascending: false })
      .order("workout_sessions(started_at)", { ascending: false })
      .limit(1000),
  ) as unknown as (Omit<LastSet, "session_date" | "day_name"> & { workout_sessions: { session_date: string; day_name: string } })[];
  // Newest first, so the first workout seen for an exercise is its last one.
  const latest = new Map<string, string>();
  for (const r of rows) if (!latest.has(r.exercise_id)) latest.set(r.exercise_id, r.session_id);
  return rows
    .filter((r) => latest.get(r.exercise_id) === r.session_id)
    .map(({ workout_sessions: s, ...r }) => ({ ...r, session_date: s.session_date, day_name: s.day_name }));
}

/** "150 × 7, 7, 6 · 140 × 8": sets in order, with the weight said once for each run of it. */
function setsDone(sets: LastSet[]): string {
  const runs: { weight: number; reps: number[] }[] = [];
  for (const s of sets) {
    const run = runs[runs.length - 1];
    if (run && run.weight === Number(s.weight)) run.reps.push(s.reps);
    else runs.push({ weight: Number(s.weight), reps: [s.reps] });
  }
  // A line can break between weights, but not inside "140 × 8".
  return runs.map((r) => `${num(r.weight, 2)} × ${r.reps.join(", ")}`.replaceAll(" ", "\u00a0")).join(" · ");
}

function DayWorkout({
  day,
  days,
  session,
  past,
  onTouched,
  onFinished,
}: {
  day: RoutineDay;
  /** Every day of the split, to see how else an exercise is planned. */
  days: RoutineDay[];
  session: WorkoutSession | null;
  /** The date of a workout that is already over, when that is what is being looked at. */
  past: string | null;
  onTouched: () => void;
  onFinished: () => void;
}) {
  const qc = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const unsaved = useUnsaved();
  const library = useExercises().data;
  const sessionId = session?.id ?? null;
  const unsent = unsaved.changes.filter((c) => c.session_id === sessionId);
  // A workout the database has not heard of has nothing there to load.
  const onServer = !!sessionId && !unsaved.sessions.some((s) => s.id === sessionId);
  const planned = mergeRepeats(day.routine_day_exercises);
  const exerciseIds = planned.map((e) => e.exercise_id);

  const sets = useQuery({
    queryKey: ["sets", sessionId],
    refetchOnWindowFocus: "always",
    enabled: onServer,
    queryFn: async () => unwrap(await supabase.from("set_logs").select("*").eq("session_id", sessionId!)) as SetLog[],
  });
  const statuses = useQuery({
    queryKey: ["status", sessionId],
    refetchOnWindowFocus: "always",
    enabled: onServer,
    queryFn: async () =>
      unwrap(
        await supabase.from("session_exercise_status").select("exercise_id,status").eq("session_id", sessionId!),
      ) as StatusRow[],
  });
  // What you did the last time each exercise came up, on any day of the split.
  const last = useQuery({
    queryKey: ["last", exerciseIds.join(","), sessionId, past],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      past
        ? setsBefore(past, exerciseIds)
        : (unwrap(await supabase.rpc("last_sets", { p_exercise_ids: exerciseIds, p_exclude: sessionId })) as LastSet[]),
  });

  // The workout started by the first change, until the page has been drawn with it.
  const started = useRef<string | null>(null);
  useEffect(() => {
    started.current = null;
  }, [sessionId]);
  /** The workout is created the moment you log the first thing, not before. */
  const ensureSession = () =>
    sessionId ?? (started.current ??= startSession({ routine_day_id: day.id, day_name: day.name, session_date: ymd() }));

  // Numbers are saved on leaving the box. Switching apps or locking the phone counts as leaving it.
  useEffect(() => {
    const leave = () => {
      const at = document.activeElement;
      if (document.visibilityState === "hidden" && at instanceof HTMLElement && box.current?.contains(at)) at.blur();
    };
    document.addEventListener("visibilitychange", leave);
    return () => document.removeEventListener("visibilitychange", leave);
  }, []);

  // Sets with a weight and no reps, or the other way round, can't be saved. Finish mentions them once.
  const [unfinished, setUnfinished] = useState(0);
  const tryFinish = () => {
    // Not those put away behind a Skipped or Injury mark.
    const halves = [...(box.current?.querySelectorAll("[data-half]") ?? [])].filter((row) => !row.closest("[inert]")).length;
    if (halves && !unfinished) return setUnfinished(halves);
    setUnfinished(0);
    finish.mutate();
  };

  const finish = useMutation({
    // Says so at once when there is no signal, rather than waiting in silence.
    networkMode: "always",
    retry: 0,
    mutationFn: async () => {
      await sendUnsaved();
      if (hasUnsaved(sessionId!)) {
        throw new Error("Not finished yet: not everything has been saved. It's kept on this device, so nothing is lost.");
      }
      return unwrap(
        await supabase
          .from("workout_sessions")
          .update({ completed_at: new Date().toISOString() })
          .eq("id", sessionId!)
          .select("id"),
      );
    },
    onSuccess: () => {
      qc.setQueryData<RecentSession[]>(["sessions-recent"], (old) =>
        old?.map((s) => (s.id === sessionId ? { ...s, completed_at: new Date().toISOString() } : s)),
      );
      qc.invalidateQueries({ queryKey: ["sessions-recent"] });
      qc.invalidateQueries({ queryKey: ["last"] });
      qc.invalidateQueries({ queryKey: ["history"] });
      onFinished();
    },
  });

  // Another device may have used the numbers of sets typed here before its own arrived.
  const arrived = sets.data;
  useEffect(() => {
    if (sessionId && arrived) giveNumbers(sessionId, arrived);
  }, [sessionId, arrived]);

  // Once a box has been used the rows stay, even if a workout from another device has to be loaded into them.
  const [touched, setTouched] = useState(false);
  const loaded = !onServer || (!!sets.data && !!statuses.data);
  if (!loaded && !touched) return <NotLoaded queries={[sets, statuses]} rows={5} />;

  const logged = applySets(sets.data ?? [], unsent);
  const marked = applyStatuses(statuses.data ?? [], unsent);
  // Exercises logged in this workout that have since left the day still belong to it.
  const extra = [...new Set([...logged, ...marked].map((x) => x.exercise_id))]
    .filter((id) => !exerciseIds.includes(id))
    .map((id) => ({ id, name: library?.find((e) => e.id === id)?.name ?? "Exercise" }));
  // Without signal the note about unsaved sets says enough.
  /** Whether another day of the split asks for a different number of sets or reps of this exercise. */
  const plannedOtherwise = (rde: RoutineDayExercise, dayName: string) => {
    if (dayName === day.name) return false;
    const there = days.find((d) => d.name === dayName);
    const other = there && mergeRepeats(there.routine_day_exercises).find((x) => x.exercise_id === rde.exercise_id);
    return (
      !other ||
      other.target_sets !== rde.target_sets ||
      other.rep_min !== rde.rep_min ||
      other.rep_max !== rde.rep_max ||
      other.to_failure !== rde.to_failure
    );
  };
  const error = unsaved.waiting ? null : last.error;

  return (
    <>
      {error ? (
        <div className="mb-4">
          <ErrorNote error={error} />
        </div>
      ) : null}

      <UnsavedNote />

      <div
        ref={box}
        onChange={() => setUnfinished(0)}
        onFocus={() => {
          setTouched(true);
          onTouched();
        }}
        className="anim-in space-y-4"
      >
        {[
          ...planned.map((rde) => ({ rde, planned: true })),
          ...extra.map(({ id, name }) => ({
            rde: {
              id,
              routine_day_id: day.id,
              exercise_id: id,
              position: 0,
              target_sets: 1,
              rep_min: 1,
              rep_max: null,
              to_failure: false,
              exercises: { id, name },
            },
            planned: false,
          })),
        ].map(({ rde, planned }) => (
          <ExerciseCard
            key={rde.exercise_id}
            rde={rde}
            planned={planned}
            plannedOtherwise={(dayName) => planned && plannedOtherwise(rde, dayName)}
            logs={logged.filter((s) => s.exercise_id === rde.exercise_id)}
            last={(last.data ?? []).filter((s) => s.exercise_id === rde.exercise_id)}
            status={marked.find((s) => s.exercise_id === rde.exercise_id)?.status ?? null}
            onSave={(n, weight, reps, isNew) => saveSet(ensureSession(), rde.exercises, n, { weight, reps }, isNew)}
            onClear={(n) => sessionId && saveSet(sessionId, rde.exercises, n, null)}
            onStatus={(status) => saveStatus(ensureSession(), rde.exercises, status)}
            onClearAll={() =>
              logged.filter((s) => s.exercise_id === rde.exercise_id).forEach((s) => sessionId && saveSet(sessionId, rde.exercises, s.set_number, null))
            }
          />
        ))}
      </div>

      {unfinished ? (
        <p role="alert" className="anim-in mt-6 rounded-md bg-surface-2 px-3.5 py-3 text-sm text-ink-2">
          <span className="font-semibold text-warn">
            {unfinished === 1 ? "One set isn't" : `${unfinished} sets aren't`} saved yet.
          </span>{" "}
          Finish filling {unfinished === 1 ? "it" : "them"} in above, or tap Finish again to leave {unfinished === 1 ? "it" : "them"} out.
        </p>
      ) : null}
      {finish.error ? (
        <div className="mt-6">
          <ErrorNote error={finish.error} />
        </div>
      ) : null}
      <div className="mt-6 flex items-center justify-between gap-3">
        <p className="num shrink-0 text-sm text-ink-2">
          {logged.length} {logged.length === 1 ? "set" : "sets"} logged
        </p>
        {past ? null : (
          <Button variant="primary" className="min-w-0" disabled={!sessionId || finish.isPending} onClick={tryFinish}>
            <span className="truncate">{finish.isPending ? "Saving…" : `Finish ${day.name}`}</span>
          </Button>
        )}
      </div>
    </>
  );
}

/** Says when something logged is only on this device, or when the database would not take it. */
function UnsavedNote() {
  const unsaved = useUnsaved();
  const refused = [...unsaved.sessions, ...unsaved.changes].filter((x) => x.error);
  const waiting = unsaved.changes.length - unsaved.changes.filter((c) => c.error).length;
  return (
    <>
      {refused.length ? (
        <div role="alert" className="mb-4 rounded-md bg-bad-soft px-3.5 py-3 text-sm text-bad">
          <p>
            {refused.length === 1 ? "One change" : `${refused.length} changes`} couldn&apos;t be saved. {refused[0].error}
          </p>
          <div className="mt-2 flex gap-4 font-medium">
            <button type="button" className="underline underline-offset-2" onClick={retryRefused}>
              Try again
            </button>
            <button type="button" className="underline underline-offset-2" onClick={dropRefused}>
              Discard
            </button>
          </div>
        </div>
      ) : null}
      {unsaved.waiting && waiting > 0 ? (
        <p role="status" className="anim-in mb-4 rounded-md bg-surface-2 px-3.5 py-3 text-sm text-ink-2">
          <span className="font-semibold text-warn">
            {waiting} {waiting === 1 ? "change" : "changes"} not saved yet.
          </span>{" "}
          {isKept()
            ? "Kept on this device, and sent as soon as you have signal."
            : "This device has no room to keep them, so leave jub open until you have signal."}
        </p>
      ) : null}
    </>
  );
}

function ExerciseCard({
  rde,
  planned,
  plannedOtherwise,
  logs,
  last,
  status,
  onSave,
  onClear,
  onStatus,
  onClearAll,
}: {
  rde: RoutineDayExercise;
  /** False for an exercise that was logged but is no longer on this day. */
  planned: boolean;
  /** Whether the named day has its own sets or reps for this exercise. */
  plannedOtherwise: (dayName: string) => boolean;
  logs: SetLog[];
  last: LastSet[];
  status: ExerciseStatus | null;
  onSave: (n: number, weight: number, reps: number, isNew: boolean) => void;
  onClear: (n: number) => void;
  onStatus: (s: ExerciseStatus | null) => void;
  /** Takes away every set logged for it in this workout. */
  onClearAll: () => void;
}) {
  // Sets added beyond the plan, and never fewer rows than there are sets logged.
  const [added, setAdded] = useState(0);
  const rows = Math.max(rde.target_sets + added, ...logs.map((l) => l.set_number));
  // Rows present from the start stay still; only ones added with the button animate in.
  const [initialRows] = useState(rows);
  const lastSorted = [...last].sort((a, b) => a.set_number - b.set_number);
  const from = lastSorted[0];
  const otherwise = !!from && plannedOtherwise(from.day_name);
  // The last mark made, so the note keeps its words while it slides away.
  const [marked, setMarked] = useState(status);
  if (status && status !== marked) setMarked(status);

  return (
    <Panel>
      <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-3">
        <div className="min-w-0">
          <h2 className="text-lg leading-snug font-bold">{rde.exercises.name}</h2>
          <p className="num text-sm text-ink-2">
            {planned ? `${rde.target_sets} × ${repRange(rde.rep_min, rde.rep_max, rde.to_failure)}` : "No longer on this day"}
            {from && !otherwise ? (
              <span className="text-ink-3">
                {" "}
                · last on {from.day_name}, {shortDate(from.session_date)}
              </span>
            ) : null}
          </p>
        </div>
        <select
          aria-label={`Status for ${rde.exercises.name}`}
          value={status ?? ""}
          onChange={(e) => onStatus((e.target.value || null) as ExerciseStatus | null)}
          className={`h-9 shrink-0 rounded-full border-0 bg-surface-2 pl-3.5 text-sm font-semibold transition-colors duration-200 ${
            status ? "text-warn" : "text-ink-2"
          }`}
        >
          <option value="">Doing it</option>
          <option value="skipped">Skipped</option>
          <option value="injury">Injury</option>
        </select>
      </div>
      {/* The grey numbers come from a day with its own target, so show all that was done there. */}
      {otherwise ? (
        <p className="num -mt-2 px-4 pb-3 text-sm text-ink-3">
          {from.day_name}, {monthDay(from.session_date)}: <span className="text-ink-2">{setsDone(lastSorted)}</span>
        </p>
      ) : null}

      <div className="grid grid-cols-1">
        {/* Always keeps its one line of room, which the sets cover, so only the sets change the card's height. */}
        <div
          inert={!status}
          className={`col-start-1 row-start-1 transition-opacity ease-out-expo ${status ? "duration-300" : "opacity-0 duration-[120ms]"}`}
        >
          {/* A new key for each mark, so switching between the two brings in the new words. */}
          <p key={marked} className="anim-fade px-4 pb-4 text-sm text-ink-2">
            Marked {marked === "injury" ? "as injury" : "skipped"} for this session.{" "}
            {logs.length ? (
              <>
                The {logs.length === 1 ? "set" : `${logs.length} sets`} you logged still {logs.length === 1 ? "counts" : "count"}.{" "}
                <button type="button" className="font-semibold text-ink underline underline-offset-2" onClick={onClearAll}>
                  Remove {logs.length === 1 ? "it" : "them"}
                </button>
              </>
            ) : (
              "Nothing to log."
            )}
          </p>
        </div>
        <Fold open={!status}>
          <div aria-hidden className="grid grid-cols-[1.5rem_1fr_1fr] gap-2 px-4 text-xs font-semibold text-ink-2">
            <span>Set</span>
            <span>Weight, lb</span>
            <span>Reps</span>
          </div>
          <ol className="px-4 pt-1 pb-1">
            {Array.from({ length: rows }, (_, i) => {
              const n = i + 1;
              return (
                <SetRow
                  key={n}
                  n={n}
                  added={n > initialRows}
                  name={rde.exercises.name}
                  log={logs.find((l) => l.set_number === n)}
                  ghost={lastSorted.find((l) => l.set_number === n) ?? lastSorted[lastSorted.length - 1]}
                  onSave={(w, r, isNew) => onSave(n, w, r, isNew)}
                  onClear={() => onClear(n)}
                />
              );
            })}
          </ol>
          <div className="flex gap-2 px-4 pt-1 pb-4">
            <Button size="sm" onClick={() => setAdded(rows + 1 - rde.target_sets)} disabled={rows >= 20}>
              <Plus size={16} aria-hidden />
              Add set
            </Button>
            {/* Only sets added beyond the plan can be taken away again. */}
            {rows > rde.target_sets ? (
              <Button
                size="sm"
                onClick={() => {
                  // The last row goes, and anything logged in it with it.
                  if (logs.some((l) => l.set_number === rows)) onClear(rows);
                  setAdded(rows - 1 - rde.target_sets);
                }}
              >
                <Minus size={16} aria-hidden />
                Remove set
              </Button>
            ) : null}
          </div>
        </Fold>
      </div>
    </Panel>
  );
}

const cell =
  "num h-12 w-full rounded-md border border-transparent bg-surface-2 px-3.5 text-[1.0625rem] font-semibold text-ink " +
  "placeholder:font-normal placeholder:text-ink-3 hover:bg-surface-3 focus:border-ink focus:bg-surface-2 " +
  "focus:outline-none transition-colors duration-150";

function SetRow({
  n,
  name,
  added,
  log,
  ghost,
  onSave,
  onClear,
}: {
  n: number;
  name: string;
  added: boolean;
  log: SetLog | undefined;
  ghost: LastSet | undefined;
  /** `isNew` when it was typed into an empty row, which another device may have filled meanwhile. */
  onSave: (weight: number, reps: number, isNew: boolean) => void;
  onClear: () => void;
}) {
  // What is being typed, until it is saved. Otherwise the boxes show what is logged, so a set
  // deleted in History or changed elsewhere does not linger here.
  const [draft, setDraft] = useState<{ weight: string; reps: string; blank: boolean; was: string } | null>(null);
  const weight = draft?.weight ?? (log ? num(Number(log.weight), 2) : "");
  const reps = draft?.reps ?? (log ? String(log.reps) : "");
  // A row being used stays as it was found, whatever arrives from another device under the finger.
  const [inUse, setInUse] = useState(false);
  if (inUse && !draft) setDraft({ weight, reps, blank: !log, was: `${weight}|${reps}` });

  // One box filled and the other not, once the row has been left. It can't be saved like that.
  const [left, setLeft] = useState(false);
  // The same goes for a weight that can't be read, such as "22..5".
  const unread = !!draft && draft.weight.trim() !== "" && !Number.isFinite(typedNumber(draft.weight));
  const half = unread || (!!draft && (draft.weight.trim() === "") !== (draft.reps.trim() === ""));
  const type = (next: { weight: string; reps: string }) => {
    stopWaiting.current();
    setDraft({ blank: !log, was: `${weight}|${reps}`, ...draft, ...next });
    setLeft(false);
  };
  /** Going from one box of the row to the other is not leaving it. */
  const leave = (e: React.FocusEvent<HTMLInputElement>) => {
    commit();
    if (e.currentTarget.closest("li")?.contains(e.relatedTarget)) return;
    // The note takes up room. Shown during a tap, it would move the button being tapped from under it.
    stopWaiting.current();
    let timer = setTimeout(() => setLeft(true), 700);
    const tapped = () => {
      clearTimeout(timer);
      timer = setTimeout(() => setLeft(true), 150);
    };
    window.addEventListener("pointerup", tapped, { once: true });
    stopWaiting.current = () => {
      clearTimeout(timer);
      window.removeEventListener("pointerup", tapped);
    };
  };
  const stopWaiting = useRef(() => {});
  useEffect(() => () => stopWaiting.current(), []);

  function commit() {
    if (!draft) return;
    // Left as it was found, so there is nothing to save, even if it has been changed elsewhere since.
    if (`${draft.weight}|${draft.reps}` === draft.was) return setDraft(null);
    const wt = draft.weight.trim();
    const rt = draft.reps.trim();
    if (wt === "" && rt === "") {
      if (log && !draft.blank) onClear();
      return setDraft(null);
    }
    const wn = typedNumber(wt);
    const rn = Number(rt);
    if (wt === "" || rt === "" || !Number.isFinite(wn) || !Number.isInteger(rn) || wn < 0 || rn < 0) return;
    if (draft.blank || !log || Number(log.weight) !== wn || log.reps !== rn) onSave(wn, rn, draft.blank);
    setDraft(null);
  }

  // Compare with the same set last time: more weight wins, then more reps.
  const wn = typedNumber(weight);
  const rn = Number(reps);
  const filled = weight.trim() !== "" && reps.trim() !== "" && Number.isFinite(wn) && Number.isFinite(rn);
  let delta: "up" | "same" | "down" | null = null;
  if (filled && ghost) {
    const gw = Number(ghost.weight);
    delta = wn > gw || (wn === gw && rn > ghost.reps) ? "up" : wn === gw && rn === ghost.reps ? "same" : "down";
  }

  return (
    <li
      data-half={half || undefined}
      onFocus={() => setInUse(true)}
      onBlur={() => setInUse(false)}
      className={`grid grid-cols-[1.5rem_1fr_1fr] items-center gap-2 py-1 ${added ? "anim-in" : ""}`}>
      <span className="num text-base font-medium text-ink-2">{n}</span>
      <input
        className={cell}
        inputMode="decimal"
        enterKeyHint="next"
        maxLength={8}
        aria-label={`${name}, set ${n}, weight in pounds${ghost ? `, last time ${num(Number(ghost.weight), 2)}` : ""}`}
        placeholder={ghost ? num(Number(ghost.weight), 2) : "—"}
        value={weight}
        onChange={(e) => type({ weight: numberChars(e.target.value), reps })}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        onBlur={leave}
      />
      <span className="relative">
        <input
          className={`${cell} ${delta ? "pr-9" : ""}`}
          inputMode="numeric"
          enterKeyHint="done"
          maxLength={3}
          aria-label={`${name}, set ${n}, reps${ghost ? `, last time ${ghost.reps}` : ""}`}
          placeholder={ghost ? String(ghost.reps) : "—"}
          value={reps}
          onChange={(e) => type({ weight, reps: e.target.value.replace(/\D/g, "") })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          onBlur={leave}
        />
        <span className="pointer-events-none absolute top-1/2 right-3 flex -translate-y-1/2">
          {delta === "up" ? (
            <ArrowUp size={18} className="anim-pop text-good" aria-label="Better than last time" />
          ) : delta === "same" ? (
            <Equal size={18} className="anim-pop text-ink-3" aria-label="Same as last time" />
          ) : delta === "down" ? (
            <ArrowDown size={18} className="anim-pop text-warn" aria-label="Below last time" />
          ) : null}
        </span>
      </span>
      {half && left ? (
        <p role="status" className="anim-in col-span-2 col-start-2 pb-1 text-sm text-warn">
          {log ? "Not changed yet. " : "Not saved yet. "}
          {unread ? "That weight isn't a number." : weight.trim() === "" ? "Add the weight, or 0 for bodyweight." : "Add the reps."}
          {log ? " Clear both boxes to remove the set." : ""}
        </p>
      ) : null}
    </li>
  );
}

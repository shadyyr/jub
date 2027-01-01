"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Check, Equal, Minus, Plus, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, ErrorNote, LinkButton, PageHeader, Panel, SkeletonRows } from "@/components/ui";
import { addDays, num, parseYmd, repRange, shortDate, ymd } from "@/lib/format";
import { useRecentSessions, useRoutines, useToday } from "@/lib/hooks";
import { recordOf, scheduleOf, wasTrained } from "@/lib/schedule";
import { supabase, unwrap } from "@/lib/supabase";
import type {
  ExerciseStatus,
  LastSet,
  Routine,
  RoutineDay,
  RoutineDayExercise,
  SetLog,
  WorkoutSession,
} from "@/lib/types";

export default function WorkoutPage() {
  const today = useToday();
  // A new day starts the page over, on the day of the split that has come up.
  return <Workout key={today} today={today} />;
}

function Workout({ today }: { today: string }) {
  const routines = useRoutines();
  const recent = useRecentSessions();
  const [chosen, setChosen] = useState<string | null>(null);
  const [finished, setFinished] = useState<string | null>(null);
  // A day already trained that is being done again, by day id.
  const [again, setAgain] = useState<string | null>(null);
  useMarkMissed(routines, recent, today);

  if (routines.isLoading || recent.isLoading) return <SkeletonRows rows={6} />;
  if (routines.error || recent.error) {
    return <ErrorNote error={routines.error ?? recent.error} retry={() => (routines.refetch(), recent.refetch())} />;
  }

  const routine = routines.data?.find((r) => r.is_active) ?? routines.data?.[0];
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

  const schedule = scheduleOf(routine, recent.data ?? [], today);
  const { open, currentId, nextId, dates } = schedule;
  const dayId = chosen ?? currentId;
  const day = days.find((d) => d.id === dayId) ?? training[0];
  const session = open && open.routine_day_id === day.id ? open : null;
  const recordFor = (id: string) => recordOf(id, schedule, recent.data ?? [], today);
  const record = session ? null : recordFor(day.id);
  // A day already trained opens what was logged. A skipped one opens a new log, ready to make it up.
  const past = record && wasTrained(record) && again !== day.id ? record : null;
  const dayDate = record?.session_date ?? dates.get(day.id)!;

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
          const date = recordFor(d.id)?.session_date ?? dates.get(d.id)!;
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
                {dateLabel(date, today)}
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

      {day.is_rest ? (
        <p className="rounded-lg bg-surface p-5 text-ink-2">
          Rest day. Pick another day above if you are training anyway.
        </p>
      ) : day.routine_day_exercises.length === 0 ? (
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
          ) : !session && dayDate < today ? (
            <p className="mb-4 rounded-md bg-surface-2 px-3.5 py-3 text-sm text-ink-2">
              {!record ? "Nothing logged" : wasTrained(record) ? "Last logged" : "Skipped"} {shortDate(dayDate)}. Anything you log here
              counts for today.
            </p>
          ) : null}
          <DayWorkout
            key={past?.id ?? day.id}
            day={day}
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
function useMarkMissed(routines: UseQueryResult<Routine[]>, recent: UseQueryResult<WorkoutSession[]>, today: string) {
  const qc = useQueryClient();
  const asked = useRef(false);
  // Only act on what the server says now, never on a cached list that may miss a workout.
  const settled = routines.isSuccess && recent.isSuccess && !routines.isFetching && !recent.isFetching;
  useEffect(() => {
    const routine = routines.data?.find((r) => r.is_active);
    if (!settled || asked.current || !routine?.routine_days.length) return;
    const { missed } = scheduleOf(routine, recent.data ?? [], today);
    if (missed.length === 0) return;
    asked.current = true;
    supabase
      .rpc("mark_missed_days", { p_routine: routine.id, p_through: addDays(today, -1), p_days: missed })
      .then(({ data }) => {
        if (!data) return;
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

type StatusRow = { exercise_id: string; status: ExerciseStatus };

function DayWorkout({
  day,
  session,
  past,
  onFinished,
}: {
  day: RoutineDay;
  session: WorkoutSession | null;
  /** The date of a workout that is already over, when that is what is being looked at. */
  past: string | null;
  onFinished: () => void;
}) {
  const qc = useQueryClient();
  const [sessionId, setSessionId] = useState<string | null>(session?.id ?? null);
  const creating = useRef<Promise<string> | null>(null);
  const exerciseIds = day.routine_day_exercises.map((e) => e.exercise_id);

  const sets = useQuery({
    queryKey: ["sets", sessionId],
    enabled: !!sessionId,
    queryFn: async () => unwrap(await supabase.from("set_logs").select("*").eq("session_id", sessionId!)) as SetLog[],
  });
  const statuses = useQuery({
    queryKey: ["status", sessionId],
    enabled: !!sessionId,
    queryFn: async () =>
      unwrap(
        await supabase.from("session_exercise_status").select("exercise_id,status").eq("session_id", sessionId!),
      ) as StatusRow[],
  });
  // What you did the last time each exercise came up, on any day of the split.
  const last = useQuery({
    queryKey: ["last", exerciseIds.join(","), sessionId],
    placeholderData: keepPreviousData,
    queryFn: async () =>
      unwrap(await supabase.rpc("last_sets", { p_exercise_ids: exerciseIds, p_exclude: sessionId })) as LastSet[],
  });

  /** A finished workout is already in History, so a change to it has to show up there. */
  const changed = () => {
    if (!past) return;
    qc.invalidateQueries({ queryKey: ["history"] });
    qc.invalidateQueries({ queryKey: ["last"] });
  };

  /** The session row is created the moment you log the first thing, not before. */
  function ensureSession(): Promise<string> {
    if (sessionId) return Promise.resolve(sessionId);
    creating.current ??= (async () => {
      // Only one session is ever open; close any that were left unfinished.
      await supabase.from("workout_sessions").update({ completed_at: new Date().toISOString() }).is("completed_at", null);
      const row = unwrap(
        await supabase
          .from("workout_sessions")
          .insert({ routine_day_id: day.id, day_name: day.name, session_date: ymd() })
          .select()
          .single(),
      ) as WorkoutSession;
      qc.setQueryData(["sets", row.id], []);
      qc.setQueryData(["status", row.id], []);
      setSessionId(row.id);
      qc.invalidateQueries({ queryKey: ["sessions-recent"] });
      return row.id;
    })().catch((e) => {
      creating.current = null;
      throw e;
    });
    return creating.current;
  }

  const saveSet = useMutation({
    onSuccess: changed,
    mutationFn: async (v: { exerciseId: string; n: number; weight: number; reps: number }) => {
      const id = await ensureSession();
      const row = unwrap(
        await supabase
          .from("set_logs")
          .upsert(
            { session_id: id, exercise_id: v.exerciseId, set_number: v.n, weight: v.weight, reps: v.reps },
            { onConflict: "session_id,exercise_id,set_number" },
          )
          .select()
          .single(),
      ) as SetLog;
      qc.setQueryData<SetLog[]>(["sets", id], (old = []) => [
        ...old.filter((s) => !(s.exercise_id === row.exercise_id && s.set_number === row.set_number)),
        row,
      ]);
    },
  });

  const clearSet = useMutation({
    onSuccess: changed,
    mutationFn: async (v: { exerciseId: string; n: number }) => {
      if (!sessionId) return;
      unwrap(
        await supabase
          .from("set_logs")
          .delete()
          .eq("session_id", sessionId)
          .eq("exercise_id", v.exerciseId)
          .eq("set_number", v.n)
          .select("id"),
      );
      qc.setQueryData<SetLog[]>(["sets", sessionId], (old = []) =>
        old.filter((s) => !(s.exercise_id === v.exerciseId && s.set_number === v.n)),
      );
    },
  });

  const setStatus = useMutation({
    onSuccess: changed,
    mutationFn: async (v: { exerciseId: string; status: ExerciseStatus | null }) => {
      const id = await ensureSession();
      if (v.status) {
        unwrap(
          await supabase
            .from("session_exercise_status")
            .upsert({ session_id: id, exercise_id: v.exerciseId, status: v.status })
            .select("exercise_id"),
        );
      } else {
        unwrap(
          await supabase
            .from("session_exercise_status")
            .delete()
            .eq("session_id", id)
            .eq("exercise_id", v.exerciseId)
            .select("exercise_id"),
        );
      }
      qc.setQueryData<StatusRow[]>(["status", id], (old = []) => [
        ...old.filter((s) => s.exercise_id !== v.exerciseId),
        ...(v.status ? [{ exercise_id: v.exerciseId, status: v.status }] : []),
      ]);
    },
  });

  const finish = useMutation({
    mutationFn: async () =>
      unwrap(
        await supabase
          .from("workout_sessions")
          .update({ completed_at: new Date().toISOString() })
          .eq("id", sessionId!)
          .select("id"),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["sessions-recent"] });
      qc.invalidateQueries({ queryKey: ["last"] });
      qc.invalidateQueries({ queryKey: ["history"] });
      onFinished();
    },
  });

  if (sessionId && (sets.isLoading || statuses.isLoading)) return <SkeletonRows rows={5} />;

  const logged = sets.data ?? [];
  const error = sets.error ?? last.error ?? saveSet.error ?? clearSet.error ?? setStatus.error ?? finish.error;

  return (
    <>
      {error ? (
        <div className="mb-4">
          <ErrorNote error={error} />
        </div>
      ) : null}

      <div className="anim-in space-y-4">
        {day.routine_day_exercises.map((rde) => (
          <ExerciseCard
            key={rde.id}
            rde={rde}
            logs={logged.filter((s) => s.exercise_id === rde.exercise_id)}
            // Looking back, a workout done since then is not "last time".
            last={(last.data ?? []).filter((s) => s.exercise_id === rde.exercise_id && (!past || s.session_date < past))}
            status={statuses.data?.find((s) => s.exercise_id === rde.exercise_id)?.status ?? null}
            onSave={(n, weight, reps) => saveSet.mutate({ exerciseId: rde.exercise_id, n, weight, reps })}
            onClear={(n) => clearSet.mutate({ exerciseId: rde.exercise_id, n })}
            onStatus={(status) => setStatus.mutate({ exerciseId: rde.exercise_id, status })}
          />
        ))}
      </div>

      <div className="mt-6 flex items-center justify-between gap-3">
        <p className="num text-sm text-ink-2">
          {logged.length} {logged.length === 1 ? "set" : "sets"} logged
        </p>
        {past ? null : (
          <Button variant="primary" disabled={!sessionId || finish.isPending} onClick={() => finish.mutate()}>
            {finish.isPending ? "Saving…" : `Finish ${day.name}`}
          </Button>
        )}
      </div>
    </>
  );
}

function ExerciseCard({
  rde,
  logs,
  last,
  status,
  onSave,
  onClear,
  onStatus,
}: {
  rde: RoutineDayExercise;
  logs: SetLog[];
  last: LastSet[];
  status: ExerciseStatus | null;
  onSave: (n: number, weight: number, reps: number) => void;
  onClear: (n: number) => void;
  onStatus: (s: ExerciseStatus | null) => void;
}) {
  const [rows, setRows] = useState(() => Math.max(rde.target_sets, ...logs.map((l) => l.set_number)));
  // Rows present from the start stay still; only ones added with the button animate in.
  const [initialRows] = useState(rows);
  const lastSorted = [...last].sort((a, b) => a.set_number - b.set_number);
  const from = lastSorted[0];

  return (
    <Panel>
      <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-3">
        <div className="min-w-0">
          <h2 className="text-lg leading-snug font-bold">{rde.exercises.name}</h2>
          <p className="num text-sm text-ink-2">
            {rde.target_sets} × {repRange(rde.rep_min, rde.rep_max, rde.to_failure)}
            {from ? (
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
          className={`h-9 shrink-0 rounded-full border-0 bg-surface-2 pl-3.5 text-sm font-semibold ${
            status ? "text-warn" : "text-ink-2"
          }`}
        >
          <option value="">Doing it</option>
          <option value="skipped">Skipped</option>
          <option value="injury">Injury</option>
        </select>
      </div>

      {status ? (
        <p className="px-4 pb-4 text-sm text-ink-2">
          Marked {status === "injury" ? "as injury" : "skipped"} for this session. Nothing to log.
        </p>
      ) : (
        <>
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
                  onSave={(w, r) => onSave(n, w, r)}
                  onClear={() => onClear(n)}
                />
              );
            })}
          </ol>
          <div className="flex gap-2 px-4 pt-1 pb-4">
            <Button size="sm" onClick={() => setRows(rows + 1)} disabled={rows >= 20}>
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
                  setRows(rows - 1);
                }}
              >
                <Minus size={16} aria-hidden />
                Remove set
              </Button>
            ) : null}
          </div>
        </>
      )}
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
  onSave: (weight: number, reps: number) => void;
  onClear: () => void;
}) {
  const [weight, setWeight] = useState(log ? num(log.weight, 2) : "");
  const [reps, setReps] = useState(log ? String(log.reps) : "");

  function commit(w: string, r: string) {
    const wt = w.trim();
    const rt = r.trim();
    if (wt === "" && rt === "") {
      if (log) onClear();
      return;
    }
    const wn = Number(wt);
    const rn = Number(rt);
    if (wt === "" || rt === "" || !Number.isFinite(wn) || !Number.isInteger(rn) || wn < 0 || rn < 0) return;
    if (!log || Number(log.weight) !== wn || log.reps !== rn) onSave(wn, rn);
  }

  // Compare with the same set last time: more weight wins, then more reps.
  const wn = Number(weight);
  const rn = Number(reps);
  const filled = weight.trim() !== "" && reps.trim() !== "" && Number.isFinite(wn) && Number.isFinite(rn);
  let delta: "up" | "same" | "down" | null = null;
  if (filled && ghost) {
    const gw = Number(ghost.weight);
    delta = wn > gw || (wn === gw && rn > ghost.reps) ? "up" : wn === gw && rn === ghost.reps ? "same" : "down";
  }

  return (
    <li className={`grid grid-cols-[1.5rem_1fr_1fr] items-center gap-2 py-1 ${added ? "anim-in" : ""}`}>
      <span className="num text-base font-medium text-ink-2">{n}</span>
      <input
        className={cell}
        inputMode="decimal"
        enterKeyHint="next"
        aria-label={`${name}, set ${n}, weight in pounds${ghost ? `, last time ${num(Number(ghost.weight), 2)}` : ""}`}
        placeholder={ghost ? num(Number(ghost.weight), 2) : "—"}
        value={weight}
        onChange={(e) => setWeight(e.target.value.replace(/[^\d.]/g, ""))}
        onBlur={() => commit(weight, reps)}
      />
      <span className="relative">
        <input
          className={`${cell} ${delta ? "pr-9" : ""}`}
          inputMode="numeric"
          enterKeyHint="done"
          aria-label={`${name}, set ${n}, reps${ghost ? `, last time ${ghost.reps}` : ""}`}
          placeholder={ghost ? String(ghost.reps) : "—"}
          value={reps}
          onChange={(e) => setReps(e.target.value.replace(/\D/g, ""))}
          onBlur={() => commit(weight, reps)}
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
    </li>
  );
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { HistorySheet } from "@/components/history-sheet";
import { Button, ErrorNote, LinkButton, NotLoaded, PageHeader, Panel, Segmented, SkeletonRows, inputClass } from "@/components/ui";
import { UndoToast, type Toast } from "@/components/undo-toast";
import { WeightChart, type ChartPoint } from "@/components/weight-chart";
import { addDays, dateRange, dayLabel, num, shortDate, weekNumber, ymd } from "@/lib/format";
import { HISTORY_LIMIT, fetchWorkout, isEmptyDay, isSkippedDay, useExercises, useProfile, useRecentSessions, useRoutines, useToday, useWorkoutHistory } from "@/lib/hooks";
import { settleMissed } from "@/lib/missed";
import { sumNutrients, type Nutrients } from "@/lib/nutrients";
import { supabase, unwrap } from "@/lib/supabase";
import { forgetUnsaved, sendUnsaved, workoutsWaiting } from "@/lib/unsaved";
import type { HistorySession, RecentSession } from "@/lib/types";

export default function HistoryPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={6} />}>
      <History />
    </Suspense>
  );
}

type View = "weeks" | "exercises" | "food";

function History() {
  const params = useSearchParams();
  const id = params.get("exercise");
  // Kept in the address, so going back from an exercise returns to where it was opened.
  const view: View = params.get("view") === "exercises" ? "exercises" : params.get("view") === "food" ? "food" : "weeks";
  return id ? <ExerciseHistory id={id} from={params.get("from") === "weeks" ? "weeks" : "exercises"} /> : <Overview view={view} />;
}

type Layout = "list" | "sheet";
const LAYOUT_KEY = "jub-history-layout";

function readLayout(): Layout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "sheet" ? "sheet" : "list";
  } catch {
    return "list";
  }
}

function Overview({ view }: { view: View }) {
  const router = useRouter();
  const setView = (v: View) => router.replace(v === "weeks" ? "/history" : `/history?view=${v}`, { scroll: false });
  // Remembered on this device, so History opens the way it was left.
  const [layout, setLayout] = useState<Layout>(readLayout);
  const chooseLayout = (l: Layout) => {
    setLayout(l);
    try {
      localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      /* storage blocked: the choice still holds for this visit */
    }
  };
  return (
    <>
      <PageHeader title="History">
        {view === "weeks" ? (
          <Segmented
            label="Show weeks as"
            value={layout}
            onChange={chooseLayout}
            options={[
              { value: "list", label: "List" },
              { value: "sheet", label: "Sheet" },
            ]}
          />
        ) : null}
      </PageHeader>
      <div className="mb-5">
        <Segmented
          label="View history by"
          value={view}
          onChange={setView}
          options={[
            { value: "weeks", label: "By week" },
            { value: "exercises", label: "By exercise" },
            { value: "food", label: "Food" },
          ]}
        />
      </div>
      <div key={view === "weeks" ? layout : view} className="anim-in">
        {view === "weeks" ? layout === "sheet" ? <HistorySheet /> : <Weeks /> : view === "exercises" ? <ExerciseList /> : <FoodDays />}
      </div>
    </>
  );
}

const sessionRow = (s: HistorySession) => ({
  id: s.id,
  routine_day_id: s.routine_day_id,
  day_name: s.day_name,
  session_date: s.session_date,
  started_at: s.started_at,
  completed_at: s.completed_at,
});
const setRows = (s: HistorySession, exerciseId?: string) =>
  s.set_logs
    .filter((x) => !exerciseId || x.exercise_id === exerciseId)
    .map((x) => ({ session_id: s.id, exercise_id: x.exercise_id, set_number: x.set_number, weight: x.weight, reps: x.reps }));
const statusRows = (s: HistorySession, exerciseId?: string) =>
  s.session_exercise_status
    .filter((x) => !exerciseId || x.exercise_id === exerciseId)
    .map((x) => ({ session_id: s.id, exercise_id: x.exercise_id, status: x.status }));

async function must(q: PromiseLike<{ error: { message: string } | null }>) {
  const { error } = await q;
  if (error) throw new Error(error.message);
}

/**
 * Every logged workout, grouped into numbered weeks. Week 1 starts on the date of the
 * first workout ever logged; each week after is the next seven days, with no end.
 */
function Weeks() {
  const q = useWorkoutHistory();
  const qc = useQueryClient();
  const [toast, setToast] = useState<Toast | null>(null);
  const [confirming, setConfirming] = useState<HistorySession | null>(null);
  const refresh = (sessionId: string) => {
    // Workout keeps its own copy of what is logged, which is now out of date.
    qc.removeQueries({ queryKey: ["sets", sessionId] });
    qc.removeQueries({ queryKey: ["status", sessionId] });
    return Promise.all([
      qc.invalidateQueries({ queryKey: ["history"] }),
      qc.invalidateQueries({ queryKey: ["last"] }),
      qc.invalidateQueries({ queryKey: ["sessions-recent"] }),
    ]);
  };
  const routines = useRoutines().data;
  const recent = useRecentSessions().data;
  const today = useToday();
  const deleteDay = async (id: string) => {
    // Missed days are worked out first, while this workout still counts. After it is gone its own
    // date would look like one of them.
    const routine = routines?.find((r) => r.is_active);
    if (routine?.routine_days.length && recent && !workoutsWaiting()) await settleMissed(routine, recent, today).catch(() => false);
    await must(supabase.from("workout_sessions").delete().eq("id", id));
    forgetUnsaved(id);
    qc.setQueryData<RecentSession[]>(["sessions-recent"], (old) => old?.filter((s) => s.id !== id));
  };
  /** The workout as it is now: the list may be behind, and what it misses could not be undone. */
  const latest = async (id: string) => {
    await sendUnsaved();
    const s = await fetchWorkout(id);
    if (!s) {
      await refresh(id);
      throw new Error("That workout has already been deleted.");
    }
    return s;
  };

  // Each step of an undo can be repeated, so one that fails partway can be tried again.
  const restoreRows = async (s: HistorySession, exerciseId?: string) => {
    const sets = setRows(s, exerciseId);
    const statuses = statusRows(s, exerciseId);
    if (sets.length) await must(supabase.from("set_logs").upsert(sets, { onConflict: "session_id,exercise_id,set_number" }));
    if (statuses.length) await must(supabase.from("session_exercise_status").upsert(statuses, { onConflict: "session_id,exercise_id" }));
  };
  /** Puts a deleted day back exactly as it was. */
  const restoreDay = async (s: HistorySession) => {
    await must(supabase.from("workout_sessions").upsert(sessionRow(s), { onConflict: "id" }));
    await restoreRows(s);
  };

  // Not repeated automatically: a second go would note what is left, not what was there, for the undo.
  const removeExercise = useMutation({
    retry: 0,
    meta: { failed: "That wasn't deleted from your history." },
    mutationFn: async ({ id, exerciseId, name }: { id: string; exerciseId: string; name: string }) => {
      const session = await latest(id);
      const others = new Set(
        [...session.set_logs, ...session.session_exercise_status].map((x) => x.exercise_id).filter((id) => id !== exerciseId),
      );
      // Removing the last exercise leaves an empty day, so the day goes too.
      const emptiesDay = others.size === 0;
      if (emptiesDay) {
        await deleteDay(session.id);
      } else {
        try {
          // The sets go last, so that a connection lost in between never takes them.
          await must(supabase.from("session_exercise_status").delete().eq("session_id", session.id).eq("exercise_id", exerciseId));
          await must(supabase.from("set_logs").delete().eq("session_id", session.id).eq("exercise_id", exerciseId));
        } catch (e) {
          // Some of it may be gone all the same, when it was only the answer that got lost.
          setToast({
            id: Date.now(),
            message: `${name} may be partly removed.`,
            undo: async () => {
              await restoreRows(session, exerciseId);
              await refresh(session.id);
            },
          });
          throw e;
        }
        forgetUnsaved(session.id, exerciseId);
      }
      await refresh(session.id);
      setToast({
        id: Date.now(),
        message: emptiesDay
          ? `${name} removed. ${session.day_name} had nothing left, so the day was removed too.`
          : `${name} removed from ${session.day_name}.`,
        undo: async () => {
          await (emptiesDay ? restoreDay(session) : restoreRows(session, exerciseId));
          await refresh(session.id);
        },
      });
    },
  });

  const removeDay = useMutation({
    retry: 0,
    meta: { failed: "That wasn't deleted from your history." },
    mutationFn: async (id: string) => {
      const session = await latest(id);
      await deleteDay(id);
      await refresh(id);
      setConfirming(null);
      setToast({
        id: Date.now(),
        message: `${session.day_name} on ${shortDate(session.session_date)} deleted.`,
        undo: async () => {
          await restoreDay(session);
          await refresh(id);
        },
      });
    },
  });

  if (!q.data) return <NotLoaded queries={[q]} rows={5} />;
  const { start, sessions } = q.data;
  const overlays = (
    <>
      <UndoToast toast={toast} onClose={(id) => setToast((t) => (t?.id === id ? null : t))} />
      <ConfirmDeleteDay
        session={confirming}
        busy={removeDay.isPending}
        error={removeDay.error}
        onCancel={() => {
          setConfirming(null);
          removeDay.reset();
        }}
        onConfirm={() => confirming && removeDay.mutate(confirming.id)}
      />
    </>
  );
  if (!start || sessions.length === 0) {
    return (
      <>
        {overlays}
        <div className="rounded-lg bg-surface p-5">
        <p className="text-ink-2">
          Finished workouts collect here, a week at a time. Week 1 starts the day you log your first one.
        </p>
        <LinkButton href="/workout" variant="primary" className="mt-4">
          Go to workout
        </LinkButton>
        </div>
      </>
    );
  }

  const weeks = new Map<number, HistorySession[]>();
  for (const s of sessions) {
    // Days skipped before the first workout share one heading.
    const w = Math.max(0, weekNumber(start, s.session_date));
    weeks.set(w, [...(weeks.get(w) ?? []), s]);
  }
  const ordered = [...weeks.entries()].sort((a, b) => b[0] - a[0]);

  return (
    <div className="space-y-3">
      {overlays}
      {removeExercise.error ? <ErrorNote error={removeExercise.error} /> : null}
      {ordered.map(([week, list], i) => {
        const from = addDays(start, (week - 1) * 7);
        const sets = list.reduce((n, s) => n + s.set_logs.length, 0);
        const skipped = list.filter(isSkippedDay).length;
        // Started, then cleared: still listed, to be deleted, but not a workout.
        const workouts = list.length - skipped - list.filter(isEmptyDay).length;
        return (
          <details key={week} open={i === 0} className="group/week rounded-lg bg-surface">
            <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 select-none [&::-webkit-details-marker]:hidden">
              <span>
                <span className="block text-lg font-bold">{week ? `Week ${week}` : "Before week 1"}</span>
                <span className="num block text-sm text-ink-2">
                  {week ? dateRange(from, addDays(from, 6)) : dateRange(list[list.length - 1].session_date, list[0].session_date)}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-sm text-ink-2">
                <span className="num whitespace-nowrap">
                  {workouts} {workouts === 1 ? "workout" : "workouts"} · {sets} {sets === 1 ? "set" : "sets"}
                  {skipped ? <span className="block text-right text-warn">{skipped} skipped</span> : null}
                </span>
                <ChevronRight size={18} aria-hidden className="transition-transform duration-200 group-open/week:rotate-90" />
              </span>
            </summary>
            <div className="divide-y divide-line border-t border-line">
              {[...list].reverse().map((s) => (
                <SessionBlock
                  key={s.id}
                  session={s}
                  busy={removeExercise.isPending}
                  onRemoveExercise={(exerciseId, name) => removeExercise.mutate({ id: s.id, exerciseId, name })}
                  onRemoveDay={() => setConfirming(s)}
                />
              ))}
            </div>
          </details>
        );
      })}
      {sessions.length === HISTORY_LIMIT ? (
        <p className="text-sm text-ink-3">Showing your most recent {HISTORY_LIMIT} workouts.</p>
      ) : null}
    </div>
  );
}

function SessionBlock({
  session,
  busy,
  onRemoveExercise,
  onRemoveDay,
}: {
  session: HistorySession;
  busy: boolean;
  onRemoveExercise: (exerciseId: string, name: string) => void;
  onRemoveDay: () => void;
}) {
  // One line per exercise: its sets, or the skipped / injury flag if that is all there is.
  const lines = new Map<string, { name: string; sets: HistorySession["set_logs"]; status: "skipped" | "injury" | null }>();
  for (const set of session.set_logs) {
    const line = lines.get(set.exercise_id) ?? { name: set.exercises.name, sets: [], status: null };
    line.sets.push(set);
    lines.set(set.exercise_id, line);
  }
  for (const st of session.session_exercise_status) {
    const line = lines.get(st.exercise_id) ?? { name: st.exercises.name, sets: [], status: null };
    line.status = st.status;
    lines.set(st.exercise_id, line);
  }

  return (
    <details className="group/day">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 select-none [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block font-bold">{session.day_name}</span>
          <span className="block text-sm text-ink-2">{shortDate(session.session_date)}</span>
        </span>
        <span className="flex items-center gap-2 text-sm text-ink-2">
          {isSkippedDay(session) ? (
            <span className="font-semibold text-warn">Skipped</span>
          ) : (
            <span className="num">
              {lines.size} {lines.size === 1 ? "exercise" : "exercises"}
            </span>
          )}
          <ChevronRight size={16} aria-hidden className="transition-transform duration-200 group-open/day:rotate-90" />
        </span>
      </summary>
      <ul className="pr-1.5 pl-4">
        {[...lines.entries()].map(([id, line]) => (
          <li key={id} className="flex items-center gap-2 py-0.5">
            <Link href={`/history?exercise=${id}&from=weeks`} className="min-w-0 flex-1 truncate text-ink-2 underline-offset-4 hover:text-ink hover:underline">
              {line.name}
            </Link>
            <span className="num text-right">
              {line.sets.length
                ? [...line.sets]
                    .sort((a, b) => a.set_number - b.set_number)
                    .map((x) => `${num(Number(x.weight), 2)} × ${x.reps}`)
                    .join(",  ")
                : null}
              {line.status ? (
                <span className="ml-2 text-sm font-semibold text-warn">{line.status === "injury" ? "Injury" : "Skipped"}</span>
              ) : null}
            </span>
            <Button
              variant="quiet"
              size="icon-sm"
              aria-label={`Delete ${line.name} from ${session.day_name}, ${shortDate(session.session_date)}`}
              disabled={busy}
              onClick={() => onRemoveExercise(id, line.name)}
            >
              <X size={16} aria-hidden />
            </Button>
          </li>
        ))}
        {lines.size === 0 ? <li className="py-2 text-sm text-ink-3">Nothing was logged.</li> : null}
      </ul>
      <div className="px-4 pt-2 pb-4">
        <Button variant="danger" size="sm" className="bg-bad-soft" onClick={onRemoveDay}>
          <Trash2 size={15} aria-hidden />
          Delete this day
        </Button>
      </div>
    </details>
  );
}

/** A note in the bottom corner after a delete, with a few seconds to take it back. */
function ConfirmDeleteDay({
  session,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  session: HistorySession | null;
  busy: boolean;
  error: unknown;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (session && !el.open) el.showModal();
    if (!session && el.open) el.close();
  }, [session]);

  const exercises = session ? new Set([...session.set_logs, ...session.session_exercise_status].map((x) => x.exercise_id)).size : 0;
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onCancel();
      }}
      onClick={(e) => {
        if (e.target === ref.current && !busy) onCancel();
      }}
      aria-labelledby="delete-day-title"
      className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-lg bg-surface p-0 text-ink shadow-float backdrop:bg-black/55 open:animate-[rise-in_240ms_var(--ease-out-expo)]"
    >
      {session ? (
        <div className="p-5">
          <h2 id="delete-day-title" className="text-xl font-bold">
            Delete {session.day_name}?
          </h2>
          <p className="mt-2 text-ink-2">
            This removes the whole workout from {shortDate(session.session_date)}, including {exercises}{" "}
            {exercises === 1 ? "exercise" : "exercises"} and {session.set_logs.length} logged{" "}
            {session.set_logs.length === 1 ? "set" : "sets"}.
          </p>
          <div className="mt-3">
            <ErrorNote error={error} />
          </div>
          <div className="mt-5 flex gap-2">
            <Button className="flex-1" onClick={onCancel} disabled={busy} autoFocus>
              Keep it
            </Button>
            <Button variant="destroy" className="flex-1" onClick={onConfirm} disabled={busy}>
              {busy ? "Deleting…" : "Delete day"}
            </Button>
          </div>
        </div>
      ) : null}
    </dialog>
  );
}

function ExerciseList() {
  const exercises = useExercises();
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = (exercises.data ?? []).filter((e) => e.name.toLowerCase().includes(needle));

  return (
    <>
      {!exercises.data ? (
        <NotLoaded queries={[exercises]} rows={6} />
      ) : exercises.data.length === 0 ? (
        <div className="rounded-lg bg-surface p-5">
          <p className="text-ink-2">
            Each exercise in your split gets a page here with every set you have logged and how the weight has moved.
          </p>
          <LinkButton href="/routine" variant="primary" className="mt-4">
            Build your split
          </LinkButton>
        </div>
      ) : (
        <>
          {exercises.data.length > 8 ? (
            <input
              className={`${inputClass} mb-4`}
              type="search"
              placeholder="Filter exercises"
              aria-label="Filter exercises"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          ) : null}
          <Panel>
            <ul className="divide-y divide-line">
              {shown.map((e) => (
                <li key={e.id}>
                  <Link
                    href={`/history?exercise=${e.id}`}
                    className="flex min-h-14 items-center justify-between gap-3 px-4 font-medium transition-colors duration-150 hover:bg-surface-2"
                  >
                    {e.name}
                    <ChevronRight size={18} className="text-ink-3" aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
          {shown.length === 0 ? <p className="mt-3 text-ink-2">No exercise matches “{filter}”.</p> : null}
        </>
      )}
    </>
  );
}

type Row = {
  set_number: number;
  weight: number;
  reps: number;
  session_id: string;
  workout_sessions: { session_date: string; day_name: string; started_at: string };
};

type SessionGroup = { id: string; date: string; day: string; started: string; sets: Row[] };

function ExerciseHistory({ id, from }: { id: string; from: "weeks" | "exercises" }) {
  const exercises = useExercises();
  const name = exercises.data?.find((e) => e.id === id)?.name ?? "Exercise";

  const history = useQuery({
    queryKey: ["history", id],
    queryFn: async () => {
      // The database hands over 1,000 rows at most at a time, which is a few years of one exercise.
      const rows: Row[] = [];
      for (;;) {
        const page = unwrap(
          await supabase
            .from("set_logs")
            .select("set_number,weight,reps,session_id,workout_sessions!inner(session_date,day_name,started_at)")
            .eq("exercise_id", id)
            .order("id")
            .range(rows.length, rows.length + 999),
        ) as unknown as Row[];
        rows.push(...page);
        if (page.length < 1000) return rows;
      }
    },
  });

  const groups = new Map<string, SessionGroup>();
  for (const r of history.data ?? []) {
    const s = r.workout_sessions;
    let g = groups.get(r.session_id);
    if (!g) groups.set(r.session_id, (g = { id: r.session_id, date: s.session_date, day: s.day_name, started: s.started_at, sets: [] }));
    g.sets.push({ ...r, weight: Number(r.weight) });
  }
  const sessions = [...groups.values()].sort((a, b) => (a.date + a.started < b.date + b.started ? 1 : -1));
  for (const s of sessions) s.sets.sort((a, b) => a.set_number - b.set_number);

  const top = (s: SessionGroup) => s.sets.reduce((a, b) => (b.weight > a.weight || (b.weight === a.weight && b.reps > a.reps) ? b : a));
  // A set with no reps is a lift that failed, so it is listed but is nobody's best.
  const lifted = sessions.map((s) => ({ ...s, sets: s.sets.filter((x) => x.reps > 0) })).filter((s) => s.sets.length > 0);
  const points: ChartPoint[] = [...lifted].reverse().map((s) => {
    const t = top(s);
    return { date: s.date, weight: t.weight, reps: t.reps, day: s.day };
  });
  const best = lifted.length
    ? lifted.map((s) => ({ s, t: top(s) })).reduce((a, b) => (b.t.weight > a.t.weight || (b.t.weight === a.t.weight && b.t.reps > a.t.reps) ? b : a))
    : null;

  return (
    <>
      <header className="mb-5 flex min-h-12 items-center gap-3">
        <LinkButton
          href={from === "weeks" ? "/history" : "/history?view=exercises"}
          size="icon-sm"
          aria-label={from === "weeks" ? "Back to weeks" : "All exercises"}
        >
          <ArrowLeft size={18} aria-hidden />
        </LinkButton>
        <h1 className="text-2xl font-bold">{name}</h1>
      </header>

      {!history.data ? (
        <NotLoaded queries={[history, exercises]} rows={5} />
      ) : sessions.length === 0 ? (
        <p className="rounded-lg bg-surface p-5 text-ink-2">
          No sets logged for {name} yet. They show up here after your first session.
        </p>
      ) : (
        <>
          {best ? (
            <p className="mb-5 text-ink-2">
              Best set{" "}
              <span className="num font-semibold text-ink">
                {num(best.t.weight, 2)} lb × {best.t.reps}
              </span>{" "}
              on {best.s.day}, {shortDate(best.s.date)}
            </p>
          ) : null}

          {points.length > 1 ? (
            <Panel className="mb-6 overflow-visible p-4">
              <WeightChart points={points} label="Heaviest set per session, lb" />
            </Panel>
          ) : null}

          <h2 className="mb-2 text-lg font-bold">Sessions</h2>
          <Panel>
            <ul className="divide-y divide-line">
              {sessions.map((s) => (
                <li key={s.id} className="flex items-baseline gap-4 px-4 py-3.5">
                  <div className="w-28 shrink-0">
                    <div className="font-medium">{shortDate(s.date)}</div>
                    <div className="text-sm text-ink-2">{s.day}</div>
                  </div>
                  <ol className="num flex flex-wrap gap-x-4 gap-y-1">
                    {s.sets.map((set) => (
                      <li key={set.set_number}>
                        <span className="font-semibold">{num(set.weight, 2)}</span>
                        <span className="text-ink-2"> × {set.reps}</span>
                      </li>
                    ))}
                  </ol>
                </li>
              ))}
            </ul>
          </Panel>
        </>
      )}
    </>
  );
}

type DayEntry = { entry_date: string; kcal: number; servings: number; nutrients: Nutrients | null };

/** The last 30 days of eating, one row per logged day, against the daily goals. */
function FoodDays() {
  const profileQuery = useProfile();
  const profile = profileQuery.data;
  const today = useToday();
  const since = addDays(today, -29);
  const q = useQuery({
    queryKey: ["history", "food", today],
    // Always fresh: food gets logged elsewhere without touching this cache.
    staleTime: 0,
    queryFn: async () =>
      unwrap(
        await supabase
          .from("food_entries")
          .select("entry_date,kcal,servings,nutrients")
          .gte("entry_date", since)
          // Food can be planned ahead, which is not history yet.
          .lte("entry_date", today)
          .order("entry_date", { ascending: false }),
      ) as DayEntry[],
  });

  if (!q.data || !profile) return <NotLoaded queries={[q, profileQuery]} rows={6} />;

  const byDay = new Map<string, DayEntry[]>();
  for (const e of q.data) byDay.set(e.entry_date, [...(byDay.get(e.entry_date) ?? []), e]);
  const days = [...byDay.entries()].map(([date, list]) => {
    // A day whose foods don't list a nutrient has no figure for it, which is not the same as none.
    const { total, missing } = sumNutrients(list);
    return {
      date,
      kcal: list.reduce((n, e) => n + e.kcal * e.servings, 0),
      fiber: total.fiber,
      sugar: total.added_sugar,
      partial: { fiber: !!missing.fiber, sugar: !!missing.added_sugar },
    };
  });

  if (days.length === 0) {
    return (
      <div className="rounded-lg bg-surface p-5">
        <p className="text-ink-2">Days you log food show up here, with calories, fiber and added sugar against your goals.</p>
        <LinkButton href="/food" variant="primary" className="mt-4">
          Go to food
        </LinkButton>
      </div>
    );
  }

  const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  // Today is still being eaten, so it is listed but left out of the averages, unless it is all there is.
  const whole = days.some((d) => d.date !== today) ? days.filter((d) => d.date !== today) : days;
  const known = (k: "fiber" | "sugar") => whole.map((d) => d[k]).filter((x) => x != null);
  const fiber = known("fiber");
  const sugar = known("sugar");
  const avgFiber = mean(fiber);
  const avgSugar = mean(sugar);
  const fiberMet = fiber.filter((x) => x >= profile.fiber_goal).length;
  const sugarOver = sugar.filter((x) => x > profile.added_sugar_goal).length;
  const partial = days.some((d) => (d.partial.fiber && d.fiber != null) || (d.partial.sugar && d.sugar != null));

  return (
    <div className="space-y-3">
      <div className="rounded-lg bg-surface p-5">
        <p className="text-sm font-semibold text-ink-2">
          {whole === days && days[0].date === today
            ? "Today so far"
            : `Daily average, last 30 days · ${whole.length} ${whole.length === 1 ? "day" : "days"} logged${whole === days ? "" : ", not counting today"}`}
        </p>
        <dl className="num mt-3 grid grid-cols-3 gap-3">
          <div>
            <dt className="text-xs text-ink-3">Calories</dt>
            <dd className="text-lg font-bold">{Math.round(mean(whole.map((d) => d.kcal))!).toLocaleString()}</dd>
            <dd className="text-xs text-ink-3">goal {profile.calorie_goal.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">Fiber</dt>
            <dd className="text-lg font-bold">{avgFiber == null ? "–" : `${Math.round(avgFiber)} g`}</dd>
            <dd className="text-xs text-ink-3">{fiber.length ? `hit ${fiberMet} of ${fiber.length}` : "not listed"}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">Added sugar</dt>
            <dd className={`text-lg font-bold ${avgSugar != null && avgSugar > profile.added_sugar_goal ? "text-bad" : ""}`}>
              {avgSugar == null ? "–" : `${Math.round(avgSugar)} g`}
            </dd>
            <dd className="text-xs text-ink-3">{sugar.length ? `over on ${sugarOver} of ${sugar.length}` : "not listed"}</dd>
          </div>
        </dl>
        {partial ? <p className="mt-3 text-xs text-ink-3">* Some foods that day don&apos;t list it, so the real total may be higher.</p> : null}
      </div>
      <Panel>
        <ul className="divide-y divide-line">
          {days.map((d) => {
            const over = d.sugar != null && d.sugar > profile.added_sugar_goal;
            const met = d.fiber != null && d.fiber >= profile.fiber_goal;
            return (
              <li key={d.date}>
                <Link
                  href={d.date === ymd() ? "/food" : `/food?date=${d.date}`}
                  className="flex min-h-16 items-center justify-between gap-3 px-4 py-3 transition-colors duration-150 hover:bg-surface-2"
                >
                  <span className="min-w-0">
                    <span className="block font-medium">{dayLabel(d.date)}</span>
                    <span className="num mt-0.5 flex flex-wrap gap-x-3 text-xs text-ink-3">
                      <span className={met ? "text-good" : ""}>
                        {d.fiber == null ? "Fiber not listed" : `Fiber ${num(d.fiber)}${d.partial.fiber ? "*" : ""}/${profile.fiber_goal} g`}
                      </span>
                      <span className={over ? "text-bad" : ""}>
                        {d.sugar == null
                          ? "Added sugar not listed"
                          : `Added sugar ${num(d.sugar)}${d.partial.sugar ? "*" : ""}/${profile.added_sugar_goal} g`}
                      </span>
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2 text-sm text-ink-2">
                    <span className="num whitespace-nowrap">{Math.round(d.kcal).toLocaleString()} kcal</span>
                    <ChevronRight size={18} className="text-ink-3" aria-hidden />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}

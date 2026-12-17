"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button, ErrorNote, LinkButton, PageHeader, Panel, Segmented, SkeletonRows, inputClass } from "@/components/ui";
import { WeightChart, type ChartPoint } from "@/components/weight-chart";
import { addDays, dateRange, dayLabel, num, parseYmd, shortDate, ymd } from "@/lib/format";
import { useExercises, useProfile } from "@/lib/hooks";
import { sumNutrients, type Nutrients } from "@/lib/nutrients";
import { supabase, unwrap } from "@/lib/supabase";

export default function HistoryPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={6} />}>
      <History />
    </Suspense>
  );
}

function History() {
  const id = useSearchParams().get("exercise");
  return id ? <ExerciseHistory id={id} /> : <Overview />;
}

function Overview() {
  const [view, setView] = useState<"weeks" | "exercises" | "food">("weeks");
  return (
    <>
      <PageHeader title="History" />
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
      <div key={view} className="anim-in">
        {view === "weeks" ? <Weeks /> : view === "exercises" ? <ExerciseList /> : <FoodDays />}
      </div>
    </>
  );
}

type WeekSession = {
  id: string;
  day_name: string;
  session_date: string;
  started_at: string;
  completed_at: string | null;
  routine_day_id: string | null;
  set_logs: { exercise_id: string; set_number: number; weight: number; reps: number; exercises: { name: string } }[];
  session_exercise_status: { exercise_id: string; status: "skipped" | "injury"; exercises: { name: string } }[];
};

type Toast = { id: number; message: string; undo: () => Promise<void> };

const sessionRow = (s: WeekSession) => ({
  id: s.id,
  routine_day_id: s.routine_day_id,
  day_name: s.day_name,
  session_date: s.session_date,
  started_at: s.started_at,
  completed_at: s.completed_at,
});
const setRows = (s: WeekSession, exerciseId?: string) =>
  s.set_logs
    .filter((x) => !exerciseId || x.exercise_id === exerciseId)
    .map((x) => ({ session_id: s.id, exercise_id: x.exercise_id, set_number: x.set_number, weight: x.weight, reps: x.reps }));
const statusRows = (s: WeekSession, exerciseId?: string) =>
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
  const q = useQuery({
    queryKey: ["history", "weeks"],
    queryFn: async () => {
      const first = unwrap(
        await supabase.from("workout_sessions").select("session_date").order("session_date").limit(1),
      ) as { session_date: string }[];
      const sessions = unwrap(
        await supabase
          .from("workout_sessions")
          .select(
            "id,day_name,session_date,started_at,completed_at,routine_day_id,set_logs(exercise_id,set_number,weight,reps,exercises(name)),session_exercise_status(exercise_id,status,exercises(name))",
          )
          .order("session_date", { ascending: false })
          .order("started_at", { ascending: false })
          .limit(300),
      ) as unknown as WeekSession[];
      return { start: first[0]?.session_date ?? null, sessions };
    },
  });

  const qc = useQueryClient();
  const [toast, setToast] = useState<Toast | null>(null);
  const [confirming, setConfirming] = useState<WeekSession | null>(null);
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["history"] }),
      qc.invalidateQueries({ queryKey: ["last"] }),
      qc.invalidateQueries({ queryKey: ["sessions-recent"] }),
    ]);

  /** Puts a deleted day back exactly as it was. */
  const restoreDay = async (s: WeekSession) => {
    await must(supabase.from("workout_sessions").insert(sessionRow(s)));
    if (s.set_logs.length) await must(supabase.from("set_logs").insert(setRows(s)));
    if (s.session_exercise_status.length) await must(supabase.from("session_exercise_status").insert(statusRows(s)));
  };

  const removeExercise = useMutation({
    mutationFn: async ({ session, exerciseId, name }: { session: WeekSession; exerciseId: string; name: string }) => {
      const others = new Set(
        [...session.set_logs, ...session.session_exercise_status].map((x) => x.exercise_id).filter((id) => id !== exerciseId),
      );
      // Removing the last exercise leaves an empty day, so the day goes too.
      const emptiesDay = others.size === 0;
      if (emptiesDay) {
        await must(supabase.from("workout_sessions").delete().eq("id", session.id));
      } else {
        await must(supabase.from("set_logs").delete().eq("session_id", session.id).eq("exercise_id", exerciseId));
        await must(supabase.from("session_exercise_status").delete().eq("session_id", session.id).eq("exercise_id", exerciseId));
      }
      await refresh();
      setToast({
        id: Date.now(),
        message: emptiesDay
          ? `${name} removed. ${session.day_name} had nothing left, so the day was removed too.`
          : `${name} removed from ${session.day_name}.`,
        undo: async () => {
          if (emptiesDay) {
            await restoreDay(session);
          } else {
            const sets = setRows(session, exerciseId);
            const statuses = statusRows(session, exerciseId);
            if (sets.length) await must(supabase.from("set_logs").insert(sets));
            if (statuses.length) await must(supabase.from("session_exercise_status").insert(statuses));
          }
          await refresh();
        },
      });
    },
  });

  const removeDay = useMutation({
    mutationFn: async (session: WeekSession) => {
      await must(supabase.from("workout_sessions").delete().eq("id", session.id));
      await refresh();
      setConfirming(null);
      setToast({
        id: Date.now(),
        message: `${session.day_name} on ${shortDate(session.session_date)} deleted.`,
        undo: async () => {
          await restoreDay(session);
          await refresh();
        },
      });
    },
  });

  if (q.isLoading) return <SkeletonRows rows={5} />;
  if (q.error) return <ErrorNote error={q.error} retry={() => q.refetch()} />;
  const { start, sessions } = q.data!;
  const overlays = (
    <>
      <UndoToast toast={toast} onClose={() => setToast(null)} />
      <ConfirmDeleteDay
        session={confirming}
        busy={removeDay.isPending}
        error={removeDay.error}
        onCancel={() => {
          setConfirming(null);
          removeDay.reset();
        }}
        onConfirm={() => confirming && removeDay.mutate(confirming)}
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

  const t0 = parseYmd(start).getTime();
  const weekOf = (date: string) => Math.floor(Math.round((parseYmd(date).getTime() - t0) / 86_400_000) / 7) + 1;
  const weeks = new Map<number, WeekSession[]>();
  for (const s of sessions) {
    const w = weekOf(s.session_date);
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
        return (
          <details key={week} open={i === 0} className="group/week rounded-lg bg-surface">
            <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 select-none [&::-webkit-details-marker]:hidden">
              <span>
                <span className="block text-lg font-bold">Week {week}</span>
                <span className="num block text-sm text-ink-2">
                  {dateRange(from, addDays(from, 6))}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-sm text-ink-2">
                <span className="num whitespace-nowrap">
                  {list.length} {list.length === 1 ? "workout" : "workouts"} · {sets} {sets === 1 ? "set" : "sets"}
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
                  onRemoveExercise={(exerciseId, name) => removeExercise.mutate({ session: s, exerciseId, name })}
                  onRemoveDay={() => setConfirming(s)}
                />
              ))}
            </div>
          </details>
        );
      })}
      {sessions.length === 300 ? (
        <p className="text-sm text-ink-3">Showing your most recent 300 workouts.</p>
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
  session: WeekSession;
  busy: boolean;
  onRemoveExercise: (exerciseId: string, name: string) => void;
  onRemoveDay: () => void;
}) {
  // One line per exercise: its sets, or the skipped / injury flag if that is all there is.
  const lines = new Map<string, { name: string; sets: WeekSession["set_logs"]; status: "skipped" | "injury" | null }>();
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
          <span className="num">
            {lines.size} {lines.size === 1 ? "exercise" : "exercises"}
          </span>
          <ChevronRight size={16} aria-hidden className="transition-transform duration-200 group-open/day:rotate-90" />
        </span>
      </summary>
      <ul className="pr-1.5 pl-4">
        {[...lines.entries()].map(([id, line]) => (
          <li key={id} className="flex items-center gap-2 py-0.5">
            <Link href={`/history?exercise=${id}`} className="min-w-0 flex-1 truncate text-ink-2 underline-offset-4 hover:text-ink hover:underline">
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
function UndoToast({ toast, onClose }: { toast: Toast | null; onClose: () => void }) {
  const [state, setState] = useState<{ id: number; busy: boolean; error: string | null }>({ id: 0, busy: false, error: null });
  const busy = state.id === toast?.id && state.busy;
  const error = state.id === toast?.id ? state.error : null;

  useEffect(() => {
    if (!toast || busy || error) return;
    const timer = setTimeout(onClose, 7000);
    return () => clearTimeout(timer);
  }, [toast, busy, error, onClose]);

  if (!toast) return null;
  // Rendered on the page body so it stays pinned to the corner of the screen
  // whatever is animating or scrolling underneath.
  return createPortal(
    <div
      key={toast.id}
      role="status"
      className="anim-in fixed inset-x-4 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-sm items-center gap-2 rounded-lg bg-ink py-2 pr-2 pl-4 text-sm font-medium text-bg shadow-float md:inset-x-auto md:right-6 md:bottom-6 md:mx-0"
    >
      <span className="min-w-0 flex-1">{error ?? toast.message}</span>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setState({ id: toast.id, busy: true, error: null });
          try {
            await toast.undo();
            onClose();
          } catch {
            setState({ id: toast.id, busy: false, error: "Could not undo that. Check your connection and try again." });
          }
        }}
        className="h-9 shrink-0 rounded-full bg-bg px-3.5 font-bold text-ink transition-opacity duration-150 hover:opacity-85 disabled:opacity-50"
      >
        {busy ? "Undoing…" : "Undo"}
      </button>
      <button type="button" aria-label="Dismiss" onClick={onClose} className="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-bg/15">
        <X size={16} aria-hidden />
      </button>
    </div>,
    document.body,
  );
}

function ConfirmDeleteDay({
  session,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  session: WeekSession | null;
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
            <Button className="flex-1 bg-bad text-bg hover:bg-bad hover:opacity-85" onClick={onConfirm} disabled={busy}>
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
      <ErrorNote error={exercises.error} retry={() => exercises.refetch()} />
      {exercises.isLoading ? (
        <SkeletonRows rows={6} />
      ) : exercises.data?.length === 0 ? (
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
          {(exercises.data?.length ?? 0) > 8 ? (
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

function ExerciseHistory({ id }: { id: string }) {
  const exercises = useExercises();
  const name = exercises.data?.find((e) => e.id === id)?.name ?? "Exercise";

  const history = useQuery({
    queryKey: ["history", id],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("set_logs")
          .select("set_number,weight,reps,session_id,workout_sessions!inner(session_date,day_name,started_at)")
          .eq("exercise_id", id),
      ) as unknown as Row[],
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
  const points: ChartPoint[] = [...sessions].reverse().map((s) => {
    const t = top(s);
    return { date: s.date, weight: t.weight, reps: t.reps, day: s.day };
  });
  const best = sessions.length
    ? sessions.map((s) => ({ s, t: top(s) })).reduce((a, b) => (b.t.weight > a.t.weight || (b.t.weight === a.t.weight && b.t.reps > a.t.reps) ? b : a))
    : null;

  return (
    <>
      <header className="mb-5 flex min-h-12 items-center gap-3">
        <LinkButton href="/history" size="icon-sm" aria-label="All exercises">
          <ArrowLeft size={18} aria-hidden />
        </LinkButton>
        <h1 className="text-2xl font-bold">{name}</h1>
      </header>

      <ErrorNote error={history.error} retry={() => history.refetch()} />

      {history.isLoading ? (
        <SkeletonRows rows={5} />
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
  const profile = useProfile().data;
  const since = addDays(ymd(), -29);
  const q = useQuery({
    queryKey: ["history", "food", since],
    // Always fresh: food gets logged elsewhere without touching this cache.
    staleTime: 0,
    queryFn: async () =>
      unwrap(
        await supabase
          .from("food_entries")
          .select("entry_date,kcal,servings,nutrients")
          .gte("entry_date", since)
          .order("entry_date", { ascending: false }),
      ) as DayEntry[],
  });

  if (q.error) return <ErrorNote error={q.error} retry={() => q.refetch()} />;
  if (q.isLoading || !profile) return <SkeletonRows rows={6} />;

  const byDay = new Map<string, DayEntry[]>();
  for (const e of q.data!) byDay.set(e.entry_date, [...(byDay.get(e.entry_date) ?? []), e]);
  const days = [...byDay.entries()].map(([date, list]) => {
    const { total } = sumNutrients(list);
    return {
      date,
      kcal: list.reduce((n, e) => n + e.kcal * e.servings, 0),
      fiber: total.fiber ?? 0,
      sugar: total.added_sugar ?? 0,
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

  const avg = (k: "kcal" | "fiber" | "sugar") => days.reduce((n, d) => n + d[k], 0) / days.length;
  const fiberMet = days.filter((d) => d.fiber >= profile.fiber_goal).length;
  const sugarOver = days.filter((d) => d.sugar > profile.added_sugar_goal).length;

  return (
    <div className="space-y-3">
      <div className="rounded-lg bg-surface p-5">
        <p className="text-sm font-semibold text-ink-2">
          Daily average, last 30 days · {days.length} {days.length === 1 ? "day" : "days"} logged
        </p>
        <dl className="num mt-3 grid grid-cols-3 gap-3">
          <div>
            <dt className="text-xs text-ink-3">Calories</dt>
            <dd className="text-lg font-bold">{Math.round(avg("kcal")).toLocaleString()}</dd>
            <dd className="text-xs text-ink-3">goal {profile.calorie_goal.toLocaleString()}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">Fiber</dt>
            <dd className="text-lg font-bold">{Math.round(avg("fiber"))} g</dd>
            <dd className="text-xs text-ink-3">
              hit {fiberMet} of {days.length}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-ink-3">Added sugar</dt>
            <dd className={`text-lg font-bold ${avg("sugar") > profile.added_sugar_goal ? "text-bad" : ""}`}>{Math.round(avg("sugar"))} g</dd>
            <dd className="text-xs text-ink-3">
              over on {sugarOver} of {days.length}
            </dd>
          </div>
        </dl>
      </div>
      <Panel>
        <ul className="divide-y divide-line">
          {days.map((d) => {
            const over = d.sugar > profile.added_sugar_goal;
            const met = d.fiber >= profile.fiber_goal;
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
                        Fiber {num(d.fiber)}/{profile.fiber_goal} g
                      </span>
                      <span className={over ? "text-bad" : ""}>
                        Added sugar {num(d.sugar)}/{profile.added_sugar_goal} g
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

"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ErrorNote, LinkButton, PageHeader, Panel, Segmented, SkeletonRows, inputClass } from "@/components/ui";
import { WeightChart, type ChartPoint } from "@/components/weight-chart";
import { addDays, num, parseYmd, shortDate } from "@/lib/format";
import { useExercises } from "@/lib/hooks";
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
  const [view, setView] = useState<"weeks" | "exercises">("weeks");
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
          ]}
        />
      </div>
      <div key={view} className="anim-in">
        {view === "weeks" ? <Weeks /> : <ExerciseList />}
      </div>
    </>
  );
}

type WeekSession = {
  id: string;
  day_name: string;
  session_date: string;
  started_at: string;
  set_logs: { exercise_id: string; set_number: number; weight: number; reps: number; exercises: { name: string } }[];
  session_exercise_status: { status: "skipped" | "injury"; exercises: { name: string } }[];
};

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
            "id,day_name,session_date,started_at,set_logs(exercise_id,set_number,weight,reps,exercises(name)),session_exercise_status(status,exercises(name))",
          )
          .order("session_date", { ascending: false })
          .order("started_at", { ascending: false })
          .limit(300),
      ) as unknown as WeekSession[];
      return { start: first[0]?.session_date ?? null, sessions };
    },
  });

  if (q.isLoading) return <SkeletonRows rows={5} />;
  if (q.error) return <ErrorNote error={q.error} retry={() => q.refetch()} />;
  const { start, sessions } = q.data!;
  if (!start || sessions.length === 0) {
    return (
      <div className="rounded-lg bg-surface p-5">
        <p className="text-ink-2">
          Finished workouts collect here, a week at a time. Week 1 starts the day you log your first one.
        </p>
        <LinkButton href="/workout" variant="primary" className="mt-4">
          Go to workout
        </LinkButton>
      </div>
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
      {ordered.map(([week, list], i) => {
        const from = addDays(start, (week - 1) * 7);
        const sets = list.reduce((n, s) => n + s.set_logs.length, 0);
        return (
          <details key={week} open={i === 0} className="group/week rounded-lg bg-surface">
            <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-3 select-none [&::-webkit-details-marker]:hidden">
              <span>
                <span className="block text-lg font-bold">Week {week}</span>
                <span className="num block text-sm text-ink-2">
                  {shortDate(from)} to {shortDate(addDays(from, 6))}
                </span>
              </span>
              <span className="flex items-center gap-2 text-sm text-ink-2">
                <span className="num">
                  {list.length} {list.length === 1 ? "workout" : "workouts"} · {sets} {sets === 1 ? "set" : "sets"}
                </span>
                <ChevronRight size={18} aria-hidden className="transition-transform duration-200 group-open/week:rotate-90" />
              </span>
            </summary>
            <div className="divide-y divide-line border-t border-line">
              {[...list].reverse().map((s) => (
                <SessionBlock key={s.id} session={s} />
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

function SessionBlock({ session }: { session: WeekSession }) {
  const byExercise = new Map<string, { name: string; sets: WeekSession["set_logs"] }>();
  for (const set of session.set_logs) {
    const entry = byExercise.get(set.exercise_id) ?? { name: set.exercises.name, sets: [] };
    entry.sets.push(set);
    byExercise.set(set.exercise_id, entry);
  }
  const count = byExercise.size + session.session_exercise_status.length;
  return (
    <details className="group/day">
      <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-3 px-4 py-2.5 select-none [&::-webkit-details-marker]:hidden">
        <span>
          <span className="block font-bold">{session.day_name}</span>
          <span className="block text-sm text-ink-2">{shortDate(session.session_date)}</span>
        </span>
        <span className="flex items-center gap-2 text-sm text-ink-2">
          <span className="num">
            {count} {count === 1 ? "exercise" : "exercises"}
          </span>
          <ChevronRight size={16} aria-hidden className="transition-transform duration-200 group-open/day:rotate-90" />
        </span>
      </summary>
      <ul className="space-y-1.5 px-4 pt-0.5 pb-4">
        {[...byExercise.entries()].map(([id, ex]) => (
          <li key={id} className="flex flex-wrap items-baseline justify-between gap-x-4">
            <Link href={`/history?exercise=${id}`} className="text-ink-2 underline-offset-4 hover:text-ink hover:underline">
              {ex.name}
            </Link>
            <span className="num text-right">
              {[...ex.sets]
                .sort((a, b) => a.set_number - b.set_number)
                .map((x) => `${num(Number(x.weight), 2)} × ${x.reps}`)
                .join(",  ")}
            </span>
          </li>
        ))}
        {session.session_exercise_status.map((st) => (
          <li key={st.exercises.name} className="flex items-baseline justify-between gap-4">
            <span className="text-ink-2">{st.exercises.name}</span>
            <span className="text-sm font-semibold text-warn">{st.status === "injury" ? "Injury" : "Skipped"}</span>
          </li>
        ))}
        {byExercise.size === 0 && session.session_exercise_status.length === 0 ? (
          <li className="text-sm text-ink-3">Nothing was logged.</li>
        ) : null}
      </ul>
    </details>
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
        <div className="rounded-lg border border-dashed border-line-strong p-5">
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
                    className="flex min-h-12 items-center justify-between gap-3 px-3 font-medium transition-colors duration-150 hover:bg-surface-2"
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
      <header className="mb-5 flex min-h-11 items-center gap-1">
        <LinkButton href="/history" variant="quiet" size="icon" aria-label="All exercises" className="-ml-2.5">
          <ArrowLeft size={20} aria-hidden />
        </LinkButton>
        <h1 className="text-2xl font-bold">{name}</h1>
      </header>

      <ErrorNote error={history.error} retry={() => history.refetch()} />

      {history.isLoading ? (
        <SkeletonRows rows={5} />
      ) : sessions.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line-strong p-5 text-ink-2">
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
                <li key={s.id} className="flex items-baseline gap-4 px-3 py-3">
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

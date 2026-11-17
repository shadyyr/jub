"use client";

import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { ErrorNote, LinkButton, PageHeader, Panel, SkeletonRows, inputClass } from "@/components/ui";
import { WeightChart, type ChartPoint } from "@/components/weight-chart";
import { num, shortDate } from "@/lib/format";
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
  return id ? <ExerciseHistory id={id} /> : <ExerciseList />;
}

function ExerciseList() {
  const exercises = useExercises();
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const shown = (exercises.data ?? []).filter((e) => e.name.toLowerCase().includes(needle));

  return (
    <>
      <PageHeader title="History" />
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
        <h1 className="text-2xl font-semibold tracking-tight [font-stretch:88%]">{name}</h1>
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

          <h2 className="mb-2 text-lg font-semibold">Sessions</h2>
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

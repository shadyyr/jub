"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, Pencil, Plus, Trash2, X } from "lucide-react";
import { useCallback, useId, useState } from "react";
import { Button, ErrorNote, Field, LinkButton, Panel, SkeletonRows, inputClass } from "@/components/ui";
import { UndoToast, type Toast } from "@/components/undo-toast";
import { parseYmd, shortDate, ymd } from "@/lib/format";
import { useExercises, useRecentSessions, useRoutines, useToday } from "@/lib/hooks";
import { scheduleOf } from "@/lib/schedule";
import { supabase, unwrap } from "@/lib/supabase";
import type { Exercise, Routine, RoutineDay, RoutineDayExercise } from "@/lib/types";

const TEMPLATES: { id: string; label: string; days: string[] }[] = [
  { id: "pplul", label: "Push, Pull, Legs, Upper, Lower", days: ["Push", "Pull", "Legs", "Upper", "Lower"] },
  { id: "ppl", label: "Push, Pull, Legs", days: ["Push", "Pull", "Legs"] },
  { id: "ul", label: "Upper, Lower, Rest, Upper, Lower", days: ["Upper A", "Lower A", "Rest", "Upper B", "Lower B"] },
  { id: "blank", label: "Start blank", days: [] },
];

const smallInput =
  "num h-10 rounded-md border border-transparent bg-surface-2 px-2 text-center text-[1rem] font-semibold " +
  "hover:bg-surface-3 focus:border-ink focus:outline-none";

export default function RoutinePage() {
  const qc = useQueryClient();
  const routines = useRoutines();
  const exercises = useExercises();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const closeToast = useCallback(() => setToast(null), []);
  const notify: Notify = (message, restore) =>
    setToast({
      id: Date.now(),
      message,
      undo: async () => {
        await restore();
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["routines"] }),
          qc.invalidateQueries({ queryKey: ["sessions-recent"] }),
        ]);
      },
    });

  // Every edit on this page is a small write followed by a refresh of the split.
  const run = useMutation({
    mutationFn: (fn: () => Promise<unknown>) => fn(),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["routines"] });
      qc.invalidateQueries({ queryKey: ["exercises"] });
    },
  });

  const header = (
    <header className="mb-5 flex min-h-12 items-center gap-3">
      <LinkButton href="/workout" size="icon-sm" aria-label="Back to workout">
        <ArrowLeft size={18} aria-hidden />
      </LinkButton>
      <h1 className="text-2xl font-bold">Your split</h1>
    </header>
  );

  if (routines.isLoading) return <>{header}<SkeletonRows rows={5} /></>;
  if (routines.error) return <>{header}<ErrorNote error={routines.error} retry={() => routines.refetch()} /></>;

  const all = routines.data ?? [];
  const routine = all.find((r) => r.id === selected) ?? all.find((r) => r.is_active) ?? all[0];

  if (creating || !routine) {
    return (
      <>
        {header}
        <NewRoutine
          canCancel={!!routine}
          onCancel={() => setCreating(false)}
          onCreated={(id) => {
            setSelected(id);
            setCreating(false);
            qc.invalidateQueries({ queryKey: ["routines"] });
          }}
        />
      </>
    );
  }

  return (
    <>
      {header}
      <UndoToast toast={toast} onClose={closeToast} />
      <ErrorNote error={run.error} />

      <div className="mb-6 flex flex-wrap items-end gap-2">
        {all.length > 1 ? (
          <Field label="Split" className="min-w-40 flex-1">
            <select className={inputClass} value={routine.id} onChange={(e) => setSelected(e.target.value)}>
              {all.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.is_active ? " (in use)" : ""}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <Button onClick={() => setCreating(true)}>
          <Plus size={16} aria-hidden />
          New split
        </Button>
      </div>

      <RoutineEditor
        key={routine.id}
        routine={routine}
        library={exercises.data ?? []}
        busy={run.isPending}
        run={(fn) => run.mutate(fn)}
        notify={notify}
        onDeleted={() => setSelected(null)}
      />
    </>
  );
}

function NewRoutine({
  canCancel,
  onCancel,
  onCreated,
}: {
  canCancel: boolean;
  onCancel: () => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [template, setTemplate] = useState(TEMPLATES[0].id);
  // Chosen once, so trying again after a dropped connection doesn't make a second split.
  const [ids] = useState(() => ({ routine: crypto.randomUUID(), days: TEMPLATES[0].days.concat("", "", "").map(() => crypto.randomUUID()) }));

  const create = useMutation({
    mutationFn: async () => {
      const t = TEMPLATES.find((x) => x.id === template)!;
      unwrap(await supabase.from("routines").update({ is_active: false }).eq("is_active", true).select("id"));
      const routine = unwrap(
        await supabase
          .from("routines")
          .upsert(
            { id: ids.routine, name: name.trim() || (t.days.length ? t.label : "My split"), is_active: true, schedule_from: ymd() },
            { onConflict: "id" },
          )
          .select("id")
          .single(),
      ) as { id: string };
      if (t.days.length) {
        unwrap(
          await supabase
            .from("routine_days")
            .upsert(
              t.days.map((d, i) => ({ id: ids.days[i], routine_id: routine.id, name: d, position: i, is_rest: d === "Rest" })),
              { onConflict: "id" },
            )
            .select("id"),
        );
      }
      return routine.id;
    },
    onSuccess: onCreated,
  });

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <p className="text-ink-2">Pick a starting shape. You can rename, add, remove and reorder days afterwards.</p>
      <fieldset className="space-y-2">
        <legend className="mb-1.5 text-sm font-medium text-ink-2">Days</legend>
        {TEMPLATES.map((t) => (
          <label
            key={t.id}
            className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-md border px-4 transition-colors duration-150 ${
              template === t.id ? "border-ink bg-surface" : "border-transparent bg-surface-2 hover:bg-surface-3"
            }`}
          >
            <input
              type="radio"
              name="template"
              className="size-4 accent-(--ink)"
              checked={template === t.id}
              onChange={() => setTemplate(t.id)}
            />
            <span className="font-medium">{t.label}</span>
          </label>
        ))}
      </fieldset>
      <Field label="Name (optional)">
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder="Winter bulk" />
      </Field>
      <ErrorNote error={create.error} />
      <div className="flex gap-2">
        {canCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
        <Button type="submit" variant="primary" disabled={create.isPending} className="flex-1">
          {create.isPending ? "Creating…" : "Create split"}
        </Button>
      </div>
    </form>
  );
}

type Run = (fn: () => Promise<unknown>) => void;
/** Shows an undo note; `restore` puts back what was just removed. */
type Notify = (message: string, restore: () => Promise<void>) => void;

/** The stored columns of an exercise slot, to put one back exactly as it was. */
const slotRow = (x: RoutineDayExercise) => ({
  id: x.id,
  routine_day_id: x.routine_day_id,
  exercise_id: x.exercise_id,
  position: x.position,
  target_sets: x.target_sets,
  rep_min: x.rep_min,
  rep_max: x.rep_max,
  to_failure: x.to_failure,
});

/** Checks the database too, as the page can be a moment behind two quick edits. */
async function notOnDay(dayId: string, exerciseId: string, slotId: string) {
  const found = unwrap(
    await supabase
      .from("routine_day_exercises")
      .select("id")
      .eq("routine_day_id", dayId)
      .eq("exercise_id", exerciseId)
      .neq("id", slotId)
      .limit(1),
  ) as { id: string }[];
  if (found.length) throw new Error("That exercise is already on this day. Raise its sets instead.");
}

function RoutineEditor({
  routine,
  library,
  busy,
  run,
  notify,
  onDeleted,
}: {
  routine: Routine;
  library: Exercise[];
  busy: boolean;
  run: Run;
  notify: Notify;
  onDeleted: () => void;
}) {
  const [name, setName] = useState(routine.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const days = routine.routine_days;

  const addDay = (day: { name: string; is_rest: boolean }) => {
    // The id is set before sending, so a repeated request can't add the day twice.
    const row = { id: crypto.randomUUID(), routine_id: routine.id, position: Math.max(-1, ...days.map((d) => d.position)) + 1, ...day };
    run(async () => unwrap(await supabase.from("routine_days").upsert(row, { onConflict: "id" }).select("id")));
  };

  const swapDays = (a: RoutineDay, b: RoutineDay) =>
    run(async () => {
      unwrap(await supabase.from("routine_days").update({ position: b.position }).eq("id", a.id).select("id"));
      unwrap(await supabase.from("routine_days").update({ position: a.position }).eq("id", b.id).select("id"));
    });

  return (
    <div className="space-y-5">
      <div className="flex items-end gap-2">
        <Field label="Split name" className="flex-1">
          <input
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              const next = name.trim();
              if (!next) return setName(routine.name);
              if (next !== routine.name) {
                run(async () => unwrap(await supabase.from("routines").update({ name: next }).eq("id", routine.id).select("id")));
              }
            }}
          />
        </Field>
        {routine.is_active ? (
          <span className="flex h-12 items-center rounded-full bg-surface-2 px-4 text-sm font-semibold">In use</span>
        ) : (
          <Button
            variant="primary"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await supabase.from("routines").update({ is_active: false }).eq("is_active", true);
                unwrap(await supabase.from("routines").update({ is_active: true, schedule_from: ymd() }).eq("id", routine.id).select("id"));
              })
            }
          >
            Use this split
          </Button>
        )}
      </div>

      {days.length > 0 ? <StartDate key={routine.starts_on} routine={routine} busy={busy} run={run} /> : null}

      {days.length === 0 ? (
        <p className="rounded-lg bg-surface p-5 text-ink-2">
          No days yet. Add your first training day below.
        </p>
      ) : null}

      {days.map((day, i) => (
        <DayEditor
          key={day.id}
          day={day}
          library={library}
          run={run}
          notify={notify}
          onUp={i > 0 ? () => swapDays(day, days[i - 1]) : undefined}
          onDown={i < days.length - 1 ? () => swapDays(day, days[i + 1]) : undefined}
        />
      ))}

      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          onClick={() => addDay({ name: `Day ${days.length + 1}`, is_rest: false })}
        >
          <Plus size={16} aria-hidden />
          Add day
        </Button>
        <Button
          disabled={busy}
          onClick={() => addDay({ name: "Rest", is_rest: true })}
        >
          <Plus size={16} aria-hidden />
          Add rest day
        </Button>
      </div>

      <div className="border-t border-line pt-5">
        {confirmDelete ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-ink-2">Delete “{routine.name}”? Logged workouts stay in History.</span>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                run(async () => unwrap(await supabase.from("routines").delete().eq("id", routine.id).select("id")));
                onDeleted();
              }}
            >
              Yes, delete
            </Button>
            <Button size="sm" onClick={() => setConfirmDelete(false)}>
              Keep
            </Button>
          </div>
        ) : (
          <Button variant="danger" size="sm" className="bg-bad-soft" onClick={() => setConfirmDelete(true)}>
            <Trash2 size={16} aria-hidden />
            Delete this split
          </Button>
        )}
      </div>
    </div>
  );
}

/** Picks the date the first day of the split falls on; the other days line up from there. */
function StartDate({ routine, busy, run }: { routine: Routine; busy: boolean; run: Run }) {
  const id = useId();
  const today = useToday();
  const recent = useRecentSessions();
  const [value, setValue] = useState(routine.starts_on ?? "");
  const days = routine.routine_days;
  const save = (starts_on: string | null) =>
    run(async () =>
      unwrap(
        await supabase
          .from("routines")
          .update({ starts_on, starts_on_set_at: starts_on ? new Date().toISOString() : null })
          .eq("id", routine.id)
          .select("id"),
      ),
    );

  const schedule = recent.data ? scheduleOf(routine, recent.data, today) : null;
  const now = schedule ? days.find((d) => schedule.dates.get(d.id) === today) : null;
  const next = schedule ? days.find((d) => d.id === schedule.nextId) : null;
  const weekday = routine.starts_on ? parseYmd(routine.starts_on).toLocaleDateString(undefined, { weekday: "long" }) : "";

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-ink">
        {days[0].name} starts on
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="date"
          className={`${inputClass} min-w-0 flex-1`}
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            setValue(v);
            // A year typed by hand passes through 0002 and 0020 on its way to 2026.
            if (v >= "2000" && v !== routine.starts_on) save(v);
          }}
          onBlur={() => setValue(routine.starts_on && value < "2000" ? routine.starts_on : value)}
        />
        {routine.starts_on ? (
          <Button size="sm" disabled={busy} onClick={() => save(null)}>
            Clear
          </Button>
        ) : null}
      </div>
      <p className="mt-1.5 text-sm text-ink-2">
        {now
          ? `Today is ${now.name}. `
          : schedule && next
            ? `Next up is ${next.name}, ${shortDate(schedule.dates.get(next.id)!)}. `
            : null}
        {!routine.starts_on
          ? "Without a date, the split carries on from your last workout."
          : days.length === 7
            ? `${days[0].name} comes around every ${weekday}.`
            : `The split repeats every ${days.length === 1 ? "day" : `${days.length} days`}, so its weekdays shift. Make it 7 days with rest days to keep them fixed.`}
      </p>
    </div>
  );
}

function DayEditor({
  day,
  library,
  run,
  notify,
  onUp,
  onDown,
}: {
  day: RoutineDay;
  library: Exercise[];
  run: Run;
  notify: Notify;
  onUp?: () => void;
  onDown?: () => void;
}) {
  const [name, setName] = useState(day.name);
  const [adding, setAdding] = useState("");
  const [repeat, setRepeat] = useState<string | null>(null);
  const listId = useId();
  const items = day.routine_day_exercises;
  const onDay = (name: string) => items.find((x) => x.exercises.name.toLowerCase() === name.toLowerCase())?.exercises.name;

  const addExercise = () => {
    const wanted = adding.trim();
    if (!wanted) return;
    // Sets are logged per exercise, so a second copy on the same day would write over the first.
    const same = onDay(wanted);
    if (same) return setRepeat(same);
    setAdding("");
    const id = crypto.randomUUID();
    run(async () => {
      // Reuse the library exercise with this name so push day and upper day share history.
      let ex = library.find((e) => e.name.toLowerCase() === wanted.toLowerCase());
      if (!ex) {
        const found = unwrap(await supabase.from("exercises").select("id,name").ilike("name", wanted).limit(1)) as Exercise[];
        ex = found[0] ?? (unwrap(await supabase.from("exercises").insert({ name: wanted }).select("id,name").single()) as Exercise);
      }
      await notOnDay(day.id, ex.id, id);
      unwrap(
        await supabase
          .from("routine_day_exercises")
          .upsert({
            id,
            routine_day_id: day.id,
            exercise_id: ex.id,
            position: Math.max(-1, ...items.map((x) => x.position)) + 1,
            target_sets: 2,
            rep_min: 8,
            rep_max: 12,
          }, { onConflict: "id" })
          .select("id"),
      );
    });
  };

  const swap = (a: RoutineDayExercise, b: RoutineDayExercise) =>
    run(async () => {
      unwrap(await supabase.from("routine_day_exercises").update({ position: b.position }).eq("id", a.id).select("id"));
      unwrap(await supabase.from("routine_day_exercises").update({ position: a.position }).eq("id", b.id).select("id"));
    });

  return (
    <Panel>
      <div className="flex items-center gap-1 px-2 pt-2 pr-1.5">
        <input
          aria-label="Day name"
          className="h-10 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-lg font-semibold font-bold hover:bg-surface-2 focus:border-ink focus:bg-surface-2 focus:outline-none"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            const next = name.trim();
            if (!next) return setName(day.name);
            if (next !== day.name) {
              run(async () => unwrap(await supabase.from("routine_days").update({ name: next }).eq("id", day.id).select("id")));
            }
          }}
        />
        <Button variant="quiet" size="icon-sm" aria-label={`Move ${day.name} up`} disabled={!onUp} onClick={onUp}>
          <ArrowUp size={16} aria-hidden />
        </Button>
        <Button variant="quiet" size="icon-sm" aria-label={`Move ${day.name} down`} disabled={!onDown} onClick={onDown}>
          <ArrowDown size={16} aria-hidden />
        </Button>
        <Button
          variant="danger"
          size="icon-sm"
          aria-label={`Remove ${day.name}`}
          onClick={() =>
            run(async () => {
              // Deleting a day unlinks the workouts logged on it, so note them to link back on undo.
              const logged = unwrap(
                await supabase.from("workout_sessions").select("id").eq("routine_day_id", day.id),
              ) as { id: string }[];
              unwrap(await supabase.from("routine_days").delete().eq("id", day.id).select("id"));
              notify(`Removed ${day.name}`, async () => {
                const { id, routine_id, name, position, is_rest } = day;
                unwrap(await supabase.from("routine_days").upsert({ id, routine_id, name, position, is_rest }, { onConflict: "id" }).select("id"));
                if (items.length) unwrap(await supabase.from("routine_day_exercises").upsert(items.map(slotRow), { onConflict: "id" }).select("id"));
                if (logged.length) {
                  unwrap(
                    await supabase
                      .from("workout_sessions")
                      .update({ routine_day_id: id })
                      .in("id", logged.map((x) => x.id))
                      .select("id"),
                  );
                }
              });
            })
          }
        >
          <Trash2 size={16} aria-hidden />
        </Button>
      </div>

      {day.is_rest ? (
        <p className="px-4 pt-1 pb-4 text-sm text-ink-2">Rest day. It is skipped when working out what comes next.</p>
      ) : (
        <>
          {items.length ? (
            <ul className="divide-y divide-line">
              {items.map((x, i) => (
                <ExerciseEditor
                  key={x.id}
                  item={x}
                  library={library}
                  run={run}
                  notify={notify}
                  dayName={day.name}
                  onDay={onDay}
                  onUp={i > 0 ? () => swap(x, items[i - 1]) : undefined}
                  onDown={i < items.length - 1 ? () => swap(x, items[i + 1]) : undefined}
                />
              ))}
            </ul>
          ) : (
            <p className="px-4 pt-2 text-sm text-ink-2">No exercises yet.</p>
          )}
          <form
            className="flex gap-2 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              addExercise();
            }}
          >
            <input
              className={inputClass}
              list={listId}
              placeholder="Add an exercise"
              aria-label={`Add an exercise to ${day.name}`}
              value={adding}
              onChange={(e) => {
                setAdding(e.target.value);
                setRepeat(null);
              }}
            />
            <datalist id={listId}>
              {library.map((e) => (
                <option key={e.id} value={e.name} />
              ))}
            </datalist>
            <Button type="submit" disabled={!adding.trim()}>
              Add
            </Button>
          </form>
          {repeat ? (
            <p role="alert" className="-mt-2 px-4 pb-4 text-sm text-warn">
              {repeat} is already on {day.name}. Raise its sets instead.
            </p>
          ) : null}
        </>
      )}
    </Panel>
  );
}

function ExerciseEditor({
  item,
  library,
  run,
  notify,
  dayName,
  onDay,
  onUp,
  onDown,
}: {
  item: RoutineDayExercise;
  library: Exercise[];
  run: Run;
  notify: Notify;
  dayName: string;
  /** The exercise of that name already on this day, if there is one. */
  onDay: (name: string) => string | undefined;
  onUp?: () => void;
  onDown?: () => void;
}) {
  const [sets, setSets] = useState(String(item.target_sets));
  const [min, setMin] = useState(String(item.rep_min));
  const [max, setMax] = useState(item.rep_max == null ? "" : String(item.rep_max));
  const name = item.exercises.name;
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState(name);
  const wanted = newName.trim();
  // Typing the name of another exercise you have switches this slot to it, history and all.
  const existing = library.find((e) => e.id !== item.exercise_id && e.name.toLowerCase() === wanted.toLowerCase());
  const repeats = !!existing && !!onDay(existing.name);
  const stopRenaming = () => {
    setNewName(name);
    setRenaming(false);
  };

  function rename() {
    if (repeats) return;
    setRenaming(false);
    if (!wanted || wanted === name) return setNewName(name);
    run(async () => {
      if (existing) {
        await notOnDay(item.routine_day_id, existing.id, item.id);
        unwrap(await supabase.from("routine_day_exercises").update({ exercise_id: existing.id }).eq("id", item.id).select("id"));
      } else {
        unwrap(await supabase.from("exercises").update({ name: wanted }).eq("id", item.exercise_id).select("id"));
      }
    });
  }

  const save = (patch: Partial<Pick<RoutineDayExercise, "target_sets" | "rep_min" | "rep_max" | "to_failure">>) =>
    run(async () => unwrap(await supabase.from("routine_day_exercises").update(patch).eq("id", item.id).select("id")));

  function commit() {
    const s = Math.min(20, Math.max(1, Math.round(Number(sets)) || item.target_sets));
    const lo = Math.max(1, Math.round(Number(min)) || item.rep_min);
    const hiRaw = max.trim() === "" ? null : Math.round(Number(max));
    const hi = hiRaw == null || !Number.isFinite(hiRaw) ? null : Math.max(lo, hiRaw);
    setSets(String(s));
    setMin(String(lo));
    setMax(hi == null ? "" : String(hi));
    if (s !== item.target_sets || lo !== item.rep_min || hi !== item.rep_max) {
      save({ target_sets: s, rep_min: lo, rep_max: hi });
    }
  }

  const digits = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set(e.target.value.replace(/\D/g, ""));

  return (
    <li className="px-4 py-3">
      {renaming ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            rename();
          }}
        >
          <input
            className={inputClass}
            aria-label={`New name for ${name}`}
            autoFocus
            onFocus={(e) => e.target.select()}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && stopRenaming()}
          />
          <p className="text-xs text-ink-3">
            {repeats
              ? `${existing.name} is already on ${dayName}. Raise its sets instead.`
              : existing
                ? `Switches this to ${existing.name}, which you already have, along with its history.`
                : "Renames it on every day it's on. Its logged sets stay with it."}
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={stopRenaming}>
              Cancel
            </Button>
            <Button size="sm" type="submit" variant="primary" disabled={!wanted || repeats}>
              Save
            </Button>
          </div>
        </form>
      ) : (
        <div className="-mr-2.5 flex items-center gap-1">
          <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
          <Button variant="quiet" size="icon-sm" aria-label={`Move ${name} up`} disabled={!onUp} onClick={onUp}>
            <ArrowUp size={16} aria-hidden />
          </Button>
          <Button variant="quiet" size="icon-sm" aria-label={`Move ${name} down`} disabled={!onDown} onClick={onDown}>
            <ArrowDown size={16} aria-hidden />
          </Button>
          <Button variant="quiet" size="icon-sm" aria-label={`Edit ${name}`} onClick={() => setRenaming(true)}>
            <Pencil size={15} aria-hidden />
          </Button>
          <Button
            variant="quiet"
            size="icon-sm"
            aria-label={`Remove ${name}`}
            onClick={() =>
              run(async () => {
                unwrap(await supabase.from("routine_day_exercises").delete().eq("id", item.id).select("id"));
                notify(`Removed ${name} from ${dayName}`, async () => {
                  unwrap(await supabase.from("routine_day_exercises").upsert(slotRow(item), { onConflict: "id" }).select("id"));
                });
              })
            }
          >
            <X size={16} aria-hidden />
          </Button>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-2">
        <label className="flex items-center gap-2">
          Sets
          <input className={`${smallInput} w-14`} inputMode="numeric" value={sets} onChange={digits(setSets)} onBlur={commit} />
        </label>
        <span className="flex items-center gap-2">
          Reps
          <input className={`${smallInput} w-14`} inputMode="numeric" aria-label={`${name} minimum reps`} value={min} onChange={digits(setMin)} onBlur={commit} />
          {item.to_failure ? (
            <span>to failure</span>
          ) : (
            <>
              <span aria-hidden>to</span>
              <input className={`${smallInput} w-14`} inputMode="numeric" aria-label={`${name} maximum reps`} value={max} onChange={digits(setMax)} onBlur={commit} />
            </>
          )}
        </span>
        <label className="flex h-10 items-center gap-2">
          <input
            type="checkbox"
            className="size-4 accent-(--ink)"
            checked={item.to_failure}
            onChange={(e) => save({ to_failure: e.target.checked })}
          />
          To failure
        </label>
      </div>
    </li>
  );
}

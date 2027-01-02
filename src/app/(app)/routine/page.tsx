"use client";

import { notifyManager, onlineManager, useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, Pencil, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore } from "react";
import { Button, ErrorNote, Field, LinkButton, NotLoaded, Panel, inputClass } from "@/components/ui";
import { notice } from "@/components/notices";
import { Refused, UndoToast, type Toast } from "@/components/undo-toast";
import { parseYmd, shortDate, ymd } from "@/lib/format";
import { useExercises, useRecentSessions, useRoutines, useToday } from "@/lib/hooks";
import { dayOneDate, linesUp, currentStart, scheduleOf } from "@/lib/schedule";
import { QUEUE, addEdit, dropEdit, holdPage, isWaiting, useWaitingEdits, type Edit, type Patch, type WaitingEdit } from "@/lib/split-edits";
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

type Failure = { key: string; message: string };

/** The thing an edit was about is not in the database, so it changed nothing. */
class Gone extends Refused {}
const mustChange = (rows: unknown) => {
  if (!(rows as unknown[]).length) throw new Gone();
};

const changeSplit = (id: string, f: (r: Routine) => Routine): Patch => (splits) => splits.map((r) => (r.id === id ? f(r) : r));

const changeDay = (id: string, f: (d: RoutineDay) => RoutineDay): Patch => (splits) =>
  splits.map((r) =>
    r.routine_days.some((d) => d.id === id) ? { ...r, routine_days: r.routine_days.map((d) => (d.id === id ? f(d) : d)) } : r,
  );

const changeSlots = (dayId: string, f: (slots: RoutineDayExercise[]) => RoutineDayExercise[]): Patch =>
  changeDay(dayId, (d) => ({ ...d, routine_day_exercises: f(d.routine_day_exercises) }));

const changeSlot = (slot: RoutineDayExercise, patch: Partial<RoutineDayExercise>): Patch =>
  changeSlots(slot.routine_day_id, (slots) => slots.map((x) => (x.id === slot.id ? { ...x, ...patch } : x)));

/** Puts rows in the order of `ids` and numbers them from 0. Any not listed go last. */
function inOrder<T extends { id: string; position: number }>(rows: T[], ids: string[]): T[] {
  const at = (x: T) => (ids.includes(x.id) ? ids.indexOf(x.id) : ids.length);
  return [...rows].sort((a, b) => at(a) - at(b) || a.position - b.position).map((x, position) => ({ ...x, position }));
}

/** The ids with the one at `i` moved by one place. */
function moved(rows: { id: string }[], i: number, by: 1 | -1): string[] {
  const ids = rows.map((x) => x.id);
  [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
  return ids;
}

/** Puts a removed row back after the nearest row that used to come before it, and renumbers. */
function putBack<T extends { id: string; position: number }>(rows: T[], row: T, before: string[]): T[] {
  const ids = rows.filter((x) => x.id !== row.id).sort((a, b) => a.position - b.position).map((x) => x.id);
  const after = [...before].reverse().find((id) => ids.includes(id));
  ids.splice(after ? ids.indexOf(after) + 1 : 0, 0, row.id);
  return inOrder([...rows.filter((x) => x.id !== row.id), row], ids);
}

export default function RoutinePage() {
  const qc = useQueryClient();
  const routines = useRoutines();
  const exercises = useExercises();
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const closeToast = useCallback((id: number) => setToast((t) => (t?.id === id ? null : t)), []);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  // Laid over the stored split by useRoutines, so the page answers at once and a failed edit
  // drops back to what is stored.
  const edits = useWaitingEdits();
  const anyWaiting = edits.length > 0;
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!anyWaiting) return;
    const timer = setTimeout(() => setSlow(true), 1000);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [anyWaiting]);
  // Kept outside the page, so an edit that fails after leaving it is still reported on coming back.
  const { data: failures } = useQuery<Failure[]>({ queryKey: ["split-failures"], enabled: false, initialData: [], gcTime: Infinity });
  const setFailures = (change: (now: Failure[]) => Failure[]) =>
    qc.setQueryData<Failure[]>(["split-failures"], (now) => change(now ?? []));
  const online = useSyncExternalStore((cb) => onlineManager.subscribe(cb), () => onlineManager.isOnline(), () => true);

  // Trying again can't help when the edit itself is the problem.
  const retry = (count: number, error: Error) => !(error instanceof Refused) && count < 2;
  /** Refreshes once the last waiting edit is done; one in between would show the page half-edited. */
  const refresh = (sessions = false) =>
    Promise.all([
      ...(sessions ? [qc.invalidateQueries({ queryKey: ["sessions-recent"] })] : []),
      ...(qc.isMutating({ mutationKey: QUEUE.mutationKey }) > 1
        ? []
        : ["routines", "exercises", "history"].map((k) => qc.invalidateQueries({ queryKey: [k] }))),
    ]);

  const edit = useMutation({
    ...QUEUE,
    retry,
    mutationFn: async (e: WaitingEdit) => {
      // Its person has signed out since.
      if (!isWaiting(e.id)) throw new Refused();
      await e.fn();
    },
    onSuccess: async (_, e) => {
      if (!isWaiting(e.id)) return;
      if (e.patch) {
        // A refresh already on its way may have read the split before this edit.
        await qc.cancelQueries({ queryKey: ["routines"] });
        qc.setQueryData<Routine[]>(["routines"], (now) => now && e.patch!(now));
      }
      setFailures((f) => f.filter((x) => x.key !== e.key));
    },
    onError: (error, e) => {
      if (!isWaiting(e.id)) return;
      const failed = typeof e.failed === "string" ? e.failed : e.failed();
      const message =
        error instanceof Gone
          ? `${failed} It isn't on your split any more.`
          : error instanceof Refused
            ? error.message
            : `${failed} Check your connection and try again.`;
      if (!here.current) return notice(e.key, message);
      setFailures((f) => [...f.filter((x) => x.key !== e.key), { key: e.key, message }]);
    },
    onSettled: (_, __, e) => {
      // After the stored split has been updated on screen, so the old value never flashes up.
      notifyManager.schedule(() => dropEdit(e.id));
      // Not waited for: a slow refresh would hold up the next edit.
      void refresh(e.sessions);
    },
  });
  const undo = useMutation({ ...QUEUE, retry, mutationFn: (fn: () => Promise<unknown>) => fn() });

  const run: Run = (e) => {
    const waiting = { ...e, id: crypto.randomUUID() };
    addEdit(waiting);
    edit.mutate(waiting);
    holdPage(qc);
  };
  const notify: Notify = (message, restore) =>
    setToast({
      id: Date.now(),
      message,
      undo:
        restore &&
        (async () => {
          try {
            const restored = undo.mutateAsync(restore);
            holdPage(qc);
            await restored;
          } catch (e) {
            void refresh(true);
            throw e;
          }
          // The note stays until what was removed is back on screen.
          await refresh(true);
        }),
    });

  const header = (
    <header className="mb-5 flex min-h-12 items-center gap-3">
      <LinkButton href="/workout" size="icon-sm" aria-label="Back to workout">
        <ArrowLeft size={18} aria-hidden />
      </LinkButton>
      <h1 className="text-2xl font-bold">Your split</h1>
    </header>
  );

  // Only an empty list that really arrived means there is no split yet.
  if (!routines.data) return <>{header}<NotLoaded queries={[routines]} rows={5} /></>;

  const all = routines.data;
  // Exercises go by the name on the split, which knows about ones just added or renamed.
  const named = new Map(all.flatMap((r) => r.routine_days.flatMap((d) => d.routine_day_exercises.map((x) => [x.exercise_id, x.exercises] as const))));
  const library = [
    ...(exercises.data ?? []).map((e) => named.get(e.id) ?? e),
    ...[...named.values()].filter((e) => !exercises.data?.some((x) => x.id === e.id)),
  ];
  // The one Workout follows.
  const inUse = all.find((r) => r.is_active);
  const routine = all.find((r) => r.id === selected) ?? inUse ?? all[0];
  const notes = (
    <UndoToast
      toast={toast}
      onClose={closeToast}
      failures={failures}
      onDismiss={(key) => setFailures((f) => (key ? f.filter((x) => x.key !== key) : []))}
      note={
        !anyWaiting
          ? undefined
          : !online
            ? "You're offline. Keep jub open and your changes will save once you have signal."
            : slow
              ? "Saving your changes…"
              : undefined
      }
    />
  );

  if (creating || !routine) {
    return (
      <>
        {header}
        {notes}
        <NewRoutine
          inUse={inUse}
          canCancel={!!routine}
          online={online}
          onCancel={() => setCreating(false)}
          onCreated={async (created) => {
            if (!created) return;
            await qc.cancelQueries({ queryKey: ["routines"] });
            qc.setQueryData<Routine[]>(["routines"], (now) => [
              ...(now ?? []).filter((r) => r.id !== created.id).map((r) => ({ ...r, is_active: false })),
              created,
            ]);
            setSelected(created.id);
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
      {notes}

      <div className="mb-6 flex flex-wrap items-end gap-2">
        {all.length > 1 ? (
          <Field label="Split" className="min-w-40 flex-1">
            <select className={inputClass} value={routine.id} onChange={(e) => setSelected(e.target.value)}>
              {all.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                  {r.id === inUse?.id ? " (in use)" : ""}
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
        inUse={routine.id === inUse?.id}
        library={library}
        saving={(key) => edits.some((e) => e.key === key)}
        run={run}
        notify={notify}
        onDeleted={() => setSelected(null)}
      />
      {/* Room to scroll the end of the page out from under the note about unsaved changes. */}
      {anyWaiting ? <div aria-hidden className="h-24" /> : null}
    </>
  );
}

/**
 * Puts one split in use and takes the others out, in a single request so there are never two.
 * Only the split in use and the one before it keep a `schedule_from`, which is how a split that
 * was only tried out today can hand back to the one before it as if nothing had happened.
 */
async function putInUse(id: string): Promise<Patch> {
  const rows = unwrap(
    await supabase.from("routines").select("id,name,is_active,schedule_from").order("created_at").retry(false),
  ) as Pick<Routine, "id" | "name" | "is_active" | "schedule_from">[];
  const target = rows.find((r) => r.id === id);
  if (!target) throw new Refused("That split has been deleted.");
  const leaving = rows.filter((r) => r.is_active && r.id !== id);
  const today = ymd();
  const show: Patch = (splits) => splits.map((r) => ({ ...r, is_active: r.id === id }));
  // Already done, when this is a second try after the answer to the first was lost.
  if (target.is_active && !leaving.length) return show;

  let tried = false;
  if (leaving.length === 1 && leaving[0].schedule_from === today) {
    const days = unwrap(await supabase.from("routine_days").select("id").eq("routine_id", leaving[0].id).retry(false)) as { id: string }[];
    const trained = days.length
      ? (unwrap(
          await supabase
            .from("workout_sessions")
            .select("id")
            .in("routine_day_id", days.map((d) => d.id))
            .gte("session_date", today)
            .limit(1)
            .retry(false),
        ) as { id: string }[])
      : [];
    tried = trained.length === 0;
  }
  const kept = (r: (typeof rows)[number]) => {
    if (r.id === id) return (tried && r.schedule_from) || today;
    // A tried split was never really used. After real use, the splits before it are history.
    if (leaving.length && leaving.includes(r) === tried) return null;
    // A split from before this date was recorded has none, which counts from as far back as it goes.
    return leaving.includes(r) ? (r.schedule_from ?? "2000-01-01") : r.schedule_from;
  };
  const next = [...rows.filter((r) => r.id !== id), target].map((r) => ({
    id: r.id,
    name: r.name,
    is_active: r.id === id,
    schedule_from: kept(r),
  }));
  unwrap(await supabase.from("routines").upsert(next, { onConflict: "id" }).select("id"));
  return (splits) => show(splits).map((r) => ({ ...r, schedule_from: next.find((x) => x.id === r.id)?.schedule_from ?? null }));
}

function NewRoutine({
  inUse,
  canCancel,
  online,
  onCancel,
  onCreated,
}: {
  inUse: Routine | undefined;
  canCancel: boolean;
  online: boolean;
  onCancel: () => void;
  /** Given null when it was cancelled in time. */
  onCreated: (created: Routine | null) => void;
}) {
  const [name, setName] = useState("");
  const [template, setTemplate] = useState(TEMPLATES[0].id);
  // Chosen once, so trying again after a dropped connection doesn't make a second split.
  const [ids] = useState(() => ({ routine: crypto.randomUUID(), days: TEMPLATES[0].days.concat("", "", "").map(() => crypto.randomUUID()) }));
  const tries = useRef(0);
  const before = useRef<{ id: string }[] | null>(null);
  const qc = useQueryClient();

  // Also true for one sent from here before this screen was left and come back to.
  const creating = useIsMutating({ mutationKey: CREATE, predicate: (m) => !cancelled.has(m.state.variables as string) }) > 0;
  const create = useMutation({
    ...QUEUE,
    mutationKey: CREATE,
    meta: { failed: "Your new split wasn't created." },
    mutationFn: async (id: string): Promise<Routine | null> => {
      if (cancelled.has(id)) return null;
      const t = TEMPLATES.find((x) => x.id === template)!;
      const title = name.trim() || (t.days.length ? t.label : "My split");
      // It is put in use last, so a dropped connection can't leave a half-made split in use.
      unwrap(await supabase.from("routines").upsert({ id: ids.routine, name: title }, { onConflict: "id" }).select("id"));
      const days = t.days.map((d, i) => ({ id: ids.days[i], routine_id: ids.routine, name: d, position: i, is_rest: d === "Rest" }));
      if (days.length) unwrap(await supabase.from("routine_days").upsert(days, { onConflict: "id" }).select("id"));
      // Left over when an earlier try got this far with a longer shape.
      const spare = ids.days.slice(days.length);
      if (tries.current > 1) unwrap(await supabase.from("routine_days").delete().in("id", spare).select("id"));
      if (cancelled.has(id)) {
        unwrap(await supabase.from("routines").delete().eq("id", id).select("id"));
        return null;
      }
      // How the others stood, noted once, as a second try may find them already switched.
      before.current ??= (
        unwrap(await supabase.from("routines").select("id,name,is_active,schedule_from,skips_through").retry(false)) as { id: string }[]
      ).filter((r) => r.id !== id);
      await putInUse(ids.routine);
      if (cancelled.has(id)) {
        // Too late to stop it, so everything is put back as it was.
        if (before.current.length) unwrap(await supabase.from("routines").upsert(before.current, { onConflict: "id" }).select("id"));
        unwrap(await supabase.from("routines").delete().eq("id", id).select("id"));
        return null;
      }
      return {
        id: ids.routine,
        name: title,
        is_active: true,
        schedule_from: ymd(),
        skips_through: null,
        starts_on: null,
        starts_on_set_at: null,
        routine_days: days.map((d) => ({ ...d, routine_day_exercises: [] })),
      };
    },
    onSuccess: onCreated,
  });

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        tries.current += 1;
        before.current = null;
        create.mutate(ids.routine);
        holdPage(qc);
      }}
    >
      <p className="text-ink-2">Pick a starting shape. You can rename, add, remove and reorder days afterwards.</p>
      {canCancel ? (
        <p className="text-ink-2">
          The new split is put in use right away{inUse ? `, in place of ${inUse.name}` : ""}. You can switch back any time.
        </p>
      ) : null}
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
        <input className={inputClass} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Winter bulk" />
      </Field>
      <ErrorNote error={create.error ? "Couldn't create the split. Check your connection and try again." : null} />
      {creating && !online ? (
        <p className="text-sm text-ink-2">You&apos;re offline. Keep this page open and the split will be created once you have signal.</p>
      ) : null}
      <div className="flex gap-2">
        {canCancel ? (
          <Button
            onClick={() => {
              // It may have been sent before this screen was left and come back to.
              for (const m of qc.getMutationCache().findAll({ mutationKey: CREATE, status: "pending" })) cancelled.add(m.state.variables as string);
              // One that failed may have left part of itself behind. If this fails too, it can be deleted by hand.
              if (create.isError) {
                void supabase
                  .from("routines")
                  .delete()
                  .eq("id", ids.routine)
                  .eq("is_active", false)
                  .then(() => qc.invalidateQueries({ queryKey: ["routines"] }));
              }
              onCancel();
            }}
          >
            Cancel
          </Button>
        ) : null}
        <Button type="submit" variant="primary" disabled={creating} className="flex-1">
          {creating ? "Creating…" : "Create split"}
        </Button>
      </div>
    </form>
  );
}

const CREATE = [...QUEUE.mutationKey, "create"];
/** New splits given up on while they were still waiting to be made. */
const cancelled = new Set<string>();

/** Saves what was typed in a box that is taken off the page, as going back does, before it is left. */
function useSaveOnLeave(save: () => void, ...ids: string[]) {
  const latest = useEffectEvent(() => {
    // Not when it was taken off because it, or what it was in, was removed.
    if (!ids.some((id) => removed.has(id))) save();
  });
  useEffect(() => () => latest(), []);
}
/** What has just been removed, until it is off the page. */
const removed = new Set<string>();
function justRemoved(id: string) {
  removed.add(id);
  setTimeout(() => removed.delete(id), 1000);
}
const blurOnEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
  if (e.key === "Enter") e.currentTarget.blur();
};

type Run = (edit: Edit) => void;
/** Shows a note after something is removed; `restore` puts it back. */
type Notify = (message: string, restore?: () => Promise<unknown>) => void;

type SlotRow = Omit<RoutineDayExercise, "exercises">;
type DayRow = Omit<RoutineDay, "routine_day_exercises">;
const SLOT = "id,routine_day_id,exercise_id,position,target_sets,rep_min,rep_max,to_failure";
const DAY = "id,routine_id,name,position,is_rest";

// What is stored right now. Edits work from this, as the page can be a moment behind. The edit
// as a whole is tried again if it fails, so its reads are not, or a failure would take half a minute to show.
const storedSlots = async (dayId: string) =>
  (unwrap(await supabase.from("routine_day_exercises").select(SLOT).eq("routine_day_id", dayId).retry(false)) as unknown as SlotRow[])
    .sort((a, b) => a.position - b.position);
const storedDays = async (routineId: string) =>
  (unwrap(await supabase.from("routine_days").select(DAY).eq("routine_id", routineId).retry(false)) as unknown as DayRow[])
    .sort((a, b) => a.position - b.position);

// A new order is written in one request, so it is saved whole or not at all.
const saveSlots = async (rows: SlotRow[]) =>
  rows.length && unwrap(await supabase.from("routine_day_exercises").upsert(rows, { onConflict: "id" }).select("id"));
const saveDays = async (rows: DayRow[]) =>
  rows.length && unwrap(await supabase.from("routine_days").upsert(rows, { onConflict: "id" }).select("id"));

const lastPosition = (rows: { position: number }[]) => Math.max(-1, ...rows.map((x) => x.position));
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Sets are logged per exercise, so a second copy on the same day would write over the first. */
function checkNotOnDay(slots: SlotRow[], exerciseId: string, slotId: string) {
  if (slots.some((x) => x.exercise_id === exerciseId && x.id !== slotId)) {
    throw new Refused("That exercise is already on this day. Raise its sets instead.");
  }
}

/** The stored exercise with exactly this name, ignoring case. */
async function findExercise(name: string): Promise<Exercise | undefined> {
  // These characters are wildcards in a search. "_" matches any one character, which narrows
  // the list, and the names are then compared exactly.
  const like = name.replace(/[%_*\\]/g, "_");
  const found = unwrap(await supabase.from("exercises").select("id,name").ilike("name", like).retry(false)) as Exercise[];
  return found.find((e) => sameName(e.name, name));
}

function RoutineEditor({
  routine,
  inUse,
  library,
  saving,
  run,
  notify,
  onDeleted,
}: {
  routine: Routine;
  inUse: boolean;
  library: Exercise[];
  /** Whether an edit with this key is still being saved. */
  saving: (key: string) => boolean;
  run: Run;
  notify: Notify;
  onDeleted: () => void;
}) {
  // Null unless it is being typed in, so the field always follows what is stored.
  const [name, setName] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const days = routine.routine_days;

  const addDay = (day: { name: string; is_rest: boolean }) => {
    // The id is set before sending, so a repeated request can't add the day twice.
    const row = { id: crypto.randomUUID(), routine_id: routine.id, ...day };
    run({
      key: `add:${row.id}`,
      failed: `Couldn't add ${day.name}.`,
      patch: changeSplit(routine.id, (r) =>
        r.routine_days.some((d) => d.id === row.id)
          ? r
          : { ...r, routine_days: [...r.routine_days, { ...row, position: lastPosition(r.routine_days) + 1, routine_day_exercises: [] }] },
      ),
      fn: async () => {
        const others = (await storedDays(routine.id)).filter((d) => d.id !== row.id);
        await saveDays([{ ...row, position: lastPosition(others) + 1 }]);
      },
    });
  };

  const move = (i: number, by: 1 | -1) => {
    const ids = moved(days, i, by);
    run({
      key: `order:${routine.id}`,
      failed: `Couldn't move ${days[i].name}.`,
      patch: changeSplit(routine.id, (r) => ({ ...r, routine_days: inOrder(r.routine_days, ids) })),
      fn: async () => saveDays(inOrder(await storedDays(routine.id), ids)),
    });
  };

  const rename = () => {
    const next = name?.trim();
    setName(null);
    if (!next || next === routine.name) return;
    run({
      key: `name:${routine.id}`,
      failed: `Couldn't rename ${routine.name}.`,
      patch: changeSplit(routine.id, (r) => ({ ...r, name: next })),
      fn: async () => mustChange(unwrap(await supabase.from("routines").update({ name: next }).eq("id", routine.id).select("id"))),
    });
  };
  useSaveOnLeave(rename, routine.id);

  const useSplit = () => {
    let done: Patch = (splits) => splits;
    run({
      key: `use:${routine.id}`,
      failed: `Couldn't switch to ${routine.name}.`,
      fn: async () => {
        done = await putInUse(routine.id);
      },
      patch: (splits) => done(splits),
    });
  };

  const remove = () => {
    justRemoved(routine.id);
    // Kept outside the request, so a second try still knows what the first one did.
    let tookOver: string | null = null;
    let done: Patch = (splits) => splits;
    run({
      key: `delete:${routine.id}`,
      failed: () => `Couldn't delete ${routine.name}.${tookOver ? ` ${tookOver} is now in use.` : ""}`,
      sessions: true,
      fn: async () => {
        const rows = unwrap(
          await supabase.from("routines").select("id,name,is_active,schedule_from").order("created_at").retry(false),
        ) as Pick<Routine, "id" | "name" | "is_active" | "schedule_from">[];
        const others = rows.filter((r) => r.id !== routine.id);
        // Something has to stay in use, or Workout would have no split to follow: the one used
        // most recently, or else the newest.
        if (others.length && !others.some((r) => r.is_active)) {
          const next = others.reduce((a, b) => ((b.schedule_from ?? "") >= (a.schedule_from ?? "") ? b : a));
          const switched = await putInUse(next.id);
          tookOver = next.name;
          done = switched;
        }
        unwrap(await supabase.from("routines").delete().eq("id", routine.id).select("id"));
        const before = done;
        done = (splits) => before(splits).filter((r) => r.id !== routine.id);
        notify(`Deleted ${routine.name}.${tookOver ? ` ${tookOver} is now in use.` : ""}`);
        onDeleted();
      },
      patch: (splits) => done(splits),
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex items-end gap-2">
        <Field label="Split name" className="flex-1">
          <input
            className={inputClass}
            value={name ?? routine.name}
            maxLength={200}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={blurOnEnter}
            onBlur={rename}
          />
        </Field>
        {inUse ? (
          <span className="flex h-12 items-center rounded-full bg-surface-2 px-4 text-sm font-semibold">In use</span>
        ) : (
          <Button
            variant="primary"
            disabled={saving(`use:${routine.id}`) || saving(`delete:${routine.id}`)}
            onClick={useSplit}
          >
            Use this split
          </Button>
        )}
      </div>

      {days.length > 0 ? <StartDate routine={routine} inUse={inUse} run={run} /> : null}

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
          onUp={i > 0 ? () => move(i, -1) : undefined}
          onDown={i < days.length - 1 ? () => move(i, 1) : undefined}
        />
      ))}

      <div className="flex flex-wrap gap-2">
        <Button
          onClick={() => addDay({ name: `Day ${days.length + 1}`, is_rest: false })}
        >
          <Plus size={16} aria-hidden />
          Add day
        </Button>
        <Button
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
              disabled={saving(`delete:${routine.id}`)}
              onClick={remove}
            >
              {saving(`delete:${routine.id}`) ? "Deleting…" : "Yes, delete"}
            </Button>
            <Button size="sm" disabled={saving(`delete:${routine.id}`)} onClick={() => setConfirmDelete(false)}>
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
function StartDate({ routine, inUse, run }: { routine: Routine; inUse: boolean; run: Run }) {
  const id = useId();
  const today = useToday();
  const recent = useRecentSessions();
  // Null unless it is being changed, so the field always follows what is stored.
  const [draft, setDraft] = useState<string | null>(null);
  const typing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const days = routine.routine_days;
  const first = days[0].name;
  const linedUp = !recent.data || linesUp(routine, recent.data, today);

  const save = (starts_on: string | null) => {
    clearTimeout(timer.current);
    setDraft(null);
    // Noted when clearing too, as the days before that fell on other dates than they will now.
    const patch = { starts_on, starts_on_set_at: new Date().toISOString() };
    run({
      key: `start:${routine.id}`,
      failed: starts_on ? "Couldn't save the start date." : "Couldn't clear the start date.",
      patch: changeSplit(routine.id, (r) => ({ ...r, ...patch })),
      fn: async () => mustChange(unwrap(await supabase.from("routines").update(patch).eq("id", routine.id).select("id"))),
    });
  };

  const commit = (value: string) => {
    clearTimeout(timer.current);
    typing.current = false;
    // A year typed by hand passes through 0002 and 0020 on its way to 2026.
    const whole = /^2\d{3}-/.test(value);
    // Choosing the same date again counts when the split has moved away from it.
    if (whole && (value !== routine.starts_on || !linedUp)) save(value);
    else setDraft(null);
  };
  useSaveOnLeave(() => {
    if (draft != null && !typing.current) commit(draft);
  }, routine.id);

  const schedule = inUse && recent.data ? scheduleOf(routine, recent.data, today) : null;
  const onSplit = (s: { routine_day_id: string | null }) => days.some((d) => d.id === s.routine_day_id);
  // With today trained, whichever day it was, what comes next is what there is to say.
  const doneToday = recent.data?.some((s) => s.session_date === today && s.completed_at && onSplit(s));
  const now = schedule && !doneToday ? days.find((d) => schedule.dates.get(d.id) === today) : null;
  const next = schedule ? days.find((d) => d.id === schedule.nextId) : null;
  const weekday = (date: string) => parseYmd(date).toLocaleDateString(undefined, { weekday: "long" });
  const trained = recent.data?.some(onSplit);

  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-semibold text-ink">
        {first} starts on
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="date"
          max="2999-12-31"
          className={`${inputClass} min-w-0 flex-1`}
          value={draft ?? routine.starts_on ?? ""}
          onPointerDown={() => {
            typing.current = false;
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") return commit(e.currentTarget.value);
            clearTimeout(timer.current);
            typing.current = true;
          }}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            clearTimeout(timer.current);
            // Typing goes through other dates on the way (18 starts as 1), so it waits for Enter or
            // for leaving the field. A date from the picker is whole; the pause is for phone
            // pickers, which report every date the wheel passes.
            if (!typing.current) timer.current = setTimeout(() => commit(v), 700);
          }}
          onBlur={(e) => {
            typing.current = false;
            if (draft !== null) commit(e.target.value);
          }}
        />
        {routine.starts_on ? (
          <Button size="sm" onClick={() => save(null)}>
            Clear
          </Button>
        ) : null}
      </div>
      <p className="mt-1.5 text-sm text-ink-2">
        {inUse ? null : "Once this split is in use, you'll see here what comes up next. "}
        {now
          ? `Today is ${now.name}. `
          : schedule && next
            ? `Next up is ${next.name}, ${shortDate(schedule.dates.get(next.id)!)}. `
            : null}
        {!routine.starts_on
          ? trained === false
            ? "Without a date, the split waits at its first training day until you log a workout on it."
            : "Without a date, the split carries on from your last workout."
          : days.length !== 7
            ? `The split repeats every ${days.length === 1 ? "day" : `${days.length} days`}, so its weekdays shift. Make it 7 days with rest days to keep them fixed.`
            : !schedule
              ? null
              : linedUp
                ? `${first} comes around every ${weekday(routine.starts_on)}.`
                : `${first} now comes around every ${weekday(dayOneDate(routine, recent.data!, today))}, not ${weekday(routine.starts_on)}.`}
      </p>
      {schedule && routine.starts_on && days.length === 7 && !linedUp ? (
        <Button size="sm" className="mt-2" onClick={() => save(currentStart(routine.starts_on!, days.length, today))}>
          Line it up again
        </Button>
      ) : null}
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
  const [name, setName] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [repeat, setRepeat] = useState<string | null>(null);
  const listId = useId();
  const items = day.routine_day_exercises;
  const onDay = (name: string) => items.find((x) => sameName(x.exercises.name, name))?.exercises.name;

  const addExercise = () => {
    const wanted = adding.trim();
    if (!wanted) return;
    // Sets are logged per exercise, so a second copy on the same day would write over the first.
    const same = onDay(wanted);
    if (same) return setRepeat(same);
    setAdding("");
    const id = crypto.randomUUID();
    // Reuse the exercise with this name so push day and upper day share history.
    const shown: Exercise = library.find((e) => sameName(e.name, wanted)) ?? { id: crypto.randomUUID(), name: wanted };
    const row = { id, routine_day_id: day.id, target_sets: 2, rep_min: 8, rep_max: 12, to_failure: false };
    run({
      key: `add:${id}`,
      failed: `Couldn't add ${wanted} to ${day.name}.`,
      patch: changeSlots(day.id, (slots) =>
        slots.some((x) => x.id === id)
          ? slots
          : [...slots, { ...row, exercise_id: shown.id, position: lastPosition(slots) + 1, exercises: shown }],
      ),
      fn: async () => {
        const [found, slots] = await Promise.all([findExercise(wanted), storedSlots(day.id)]);
        const ex = found ?? shown;
        if (!found) {
          unwrap(await supabase.from("exercises").upsert(shown, { onConflict: "id", ignoreDuplicates: true }).select("id"));
        }
        const others = slots.filter((x) => x.id !== id);
        checkNotOnDay(others, ex.id, id);
        await saveSlots([{ ...row, exercise_id: ex.id, position: lastPosition(others) + 1 }]);
      },
    });
  };

  const move = (i: number, by: 1 | -1) => {
    const ids = moved(items, i, by);
    run({
      key: `order:${day.id}`,
      failed: `Couldn't move ${items[i].exercises.name}.`,
      patch: changeSlots(day.id, (slots) => inOrder(slots, ids)),
      fn: async () => saveSlots(inOrder(await storedSlots(day.id), ids)),
    });
  };

  const rename = () => {
    const next = name?.trim();
    setName(null);
    if (!next || next === day.name) return;
    run({
      key: `name:${day.id}`,
      failed: `Couldn't rename ${day.name}.`,
      patch: changeDay(day.id, (d) => ({ ...d, name: next })),
      fn: async () => mustChange(unwrap(await supabase.from("routine_days").update({ name: next }).eq("id", day.id).select("id"))),
    });
  };
  useSaveOnLeave(rename, day.id, day.routine_id);

  const remove = () => {
    justRemoved(day.id);
    // Noted before deleting and kept outside the request, so a second try after a lost answer
    // can still offer to undo.
    let gone: DayRow | undefined;
    let before: string[] = [];
    let slots: SlotRow[] = [];
    // Deleting a day unlinks the workouts logged on it, so note them to link back on undo.
    let logged: string[] = [];
    run({
      key: `remove:${day.id}`,
      failed: `Couldn't remove ${day.name}.`,
      sessions: true,
      patch: changeSplit(day.routine_id, (r) => ({ ...r, routine_days: r.routine_days.filter((d) => d.id !== day.id) })),
      fn: async () => {
        const rows = await storedDays(day.routine_id);
        const stored = rows.find((d) => d.id === day.id);
        if (stored) {
          before = rows.slice(0, rows.indexOf(stored)).map((d) => d.id);
          slots = await storedSlots(day.id);
          logged = (unwrap(await supabase.from("workout_sessions").select("id").eq("routine_day_id", day.id).retry(false)) as { id: string }[]).map((x) => x.id);
          gone = stored;
          const [deleted] = unwrap(await supabase.from("routine_days").delete().eq("id", day.id).select(DAY)) as unknown as DayRow[];
          gone = deleted ?? stored;
        }
        const back = gone;
        if (!back) return;
        notify(`Removed ${back.name}`, async () => {
          await saveDays(putBack(await storedDays(back.routine_id), back, before));
          await saveSlots(slots);
          if (logged.length) {
            unwrap(await supabase.from("workout_sessions").update({ routine_day_id: back.id }).in("id", logged).select("id"));
          }
        });
      },
    });
  };

  return (
    <Panel>
      <div className="flex items-center gap-1 px-2 pt-2 pr-1.5">
        <input
          aria-label="Day name"
          className="h-10 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-lg font-semibold font-bold hover:bg-surface-2 focus:border-ink focus:bg-surface-2 focus:outline-none"
          value={name ?? day.name}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={blurOnEnter}
          onBlur={rename}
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
          onClick={remove}
        >
          <Trash2 size={16} aria-hidden />
        </Button>
      </div>

      {day.is_rest ? (
        <p className="px-4 pt-1 pb-4 text-sm text-ink-2">Rest day. It takes up a day on the calendar, with nothing to log.</p>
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
                  onUp={i > 0 ? () => move(i, -1) : undefined}
                  onDown={i < items.length - 1 ? () => move(i, 1) : undefined}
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
              maxLength={200}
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
  const qc = useQueryClient();
  // Null unless typed in, so each field always follows what is stored.
  const [sets, setSets] = useState<string | null>(null);
  const [min, setMin] = useState<string | null>(null);
  const [max, setMax] = useState<string | null>(null);
  const shown = {
    sets: sets ?? String(item.target_sets),
    min: min ?? String(item.rep_min),
    max: max ?? (item.rep_max == null ? "" : String(item.rep_max)),
  };
  const name = item.exercises.name;
  const [renaming, setRenaming] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const wanted = (newName ?? name).trim();
  // Typing the name of another exercise you have switches this slot to it, history and all.
  const existing = library.find((e) => e.id !== item.exercise_id && sameName(e.name, wanted));
  const repeats = !!existing && !!onDay(existing.name);
  const stopRenaming = () => {
    setNewName(null);
    setRenaming(false);
  };

  function rename() {
    if (repeats) return;
    stopRenaming();
    if (!wanted || wanted === name) return;
    if (existing) {
      return run({
        key: `exercise:${item.id}`,
        failed: `Couldn't switch ${name} to ${existing.name}.`,
        patch: changeSlot(item, { exercise_id: existing.id, exercises: existing }),
        fn: async () => {
          checkNotOnDay(await storedSlots(item.routine_day_id), existing.id, item.id);
          mustChange(unwrap(await supabase.from("routine_day_exercises").update({ exercise_id: existing.id }).eq("id", item.id).select("id")));
        },
      });
    }
    run({
      key: `exercise:${item.id}`,
      failed: `Couldn't rename ${name}.`,
      patch: (splits) =>
        splits.map((r) => ({
          ...r,
          routine_days: r.routine_days.map((d) => ({
            ...d,
            routine_day_exercises: d.routine_day_exercises.map((x) =>
              x.exercise_id === item.exercise_id ? { ...x, exercises: { ...x.exercises, name: wanted } } : x,
            ),
          })),
        })),
      fn: async () => {
        // By what is stored on this day, as an exercise just added may have turned out to exist already.
        const [taken, slots] = await Promise.all([findExercise(wanted), storedSlots(item.routine_day_id)]);
        const id = slots.find((x) => x.id === item.id)?.exercise_id;
        if (!id) throw new Gone();
        if (taken && taken.id !== id) {
          throw new Refused(`You already have an exercise called ${taken.name}. Try again to switch to it.`);
        }
        mustChange(unwrap(await supabase.from("exercises").update({ name: wanted }).eq("id", id).select("id")));
        qc.setQueryData<Exercise[]>(["exercises"], (all) => all?.map((e) => (e.id === id ? { ...e, name: wanted } : e)));
      },
    });
  }

  const remove = () => {
    justRemoved(item.id);
    // Noted before deleting and kept outside the request, so a second try after a lost answer
    // can still offer to undo.
    let gone: SlotRow | undefined;
    let before: string[] = [];
    run({
      key: `remove:${item.id}`,
      failed: `Couldn't remove ${name} from ${dayName}.`,
      patch: changeSlots(item.routine_day_id, (slots) => slots.filter((x) => x.id !== item.id)),
      fn: async () => {
        const rows = await storedSlots(item.routine_day_id);
        const stored = rows.find((x) => x.id === item.id);
        if (stored) {
          before = rows.slice(0, rows.indexOf(stored)).map((x) => x.id);
          gone = stored;
          const [deleted] = unwrap(await supabase.from("routine_day_exercises").delete().eq("id", item.id).select(SLOT)) as unknown as SlotRow[];
          gone = deleted ?? stored;
        }
        const back = gone;
        if (!back) return;
        notify(`Removed ${name} from ${dayName}`, async () => {
          const now = await storedSlots(back.routine_day_id);
          if (now.some((x) => x.exercise_id === back.exercise_id && x.id !== back.id)) {
            throw new Refused(`${name} is already back on ${dayName}.`);
          }
          await saveSlots(putBack(now, back, before));
        });
      },
    });
  };

  const save = (patch: Partial<Pick<RoutineDayExercise, "target_sets" | "rep_min" | "rep_max" | "to_failure">>) =>
    run({
      key: `${Object.keys(patch)[0]}:${item.id}`,
      failed: `Couldn't save the change to ${name} on ${dayName}.`,
      patch: changeSlot(item, patch),
      fn: async () => mustChange(unwrap(await supabase.from("routine_day_exercises").update(patch).eq("id", item.id).select("id"))),
    });

  function commit() {
    const s = Math.min(20, Math.max(1, Math.round(Number(shown.sets)) || item.target_sets));
    const lo = Math.min(999, Math.max(1, Math.round(Number(shown.min)) || item.rep_min));
    const hiRaw = shown.max.trim() === "" ? null : Math.round(Number(shown.max));
    const hi = hiRaw == null || !Number.isFinite(hiRaw) ? null : Math.min(999, Math.max(lo, hiRaw));
    setSets(null);
    setMin(null);
    setMax(null);
    // Only what was changed here, as the rest may have been changed on another device.
    const sets = s !== item.target_sets ? { target_sets: s } : {};
    const reps = lo !== item.rep_min || hi !== item.rep_max ? { rep_min: lo, rep_max: hi } : {};
    for (const patch of [sets, reps]) if (Object.keys(patch).length) save(patch);
  }
  useSaveOnLeave(() => {
    // Half of "15" is not a maximum of 1.
    if (max && Number(max) < Number(shown.min)) return;
    commit();
  }, item.id, item.routine_day_id);

  const digits = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set(e.target.value.replace(/\D/g, "").slice(0, 3));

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
            maxLength={200}
            value={newName ?? name}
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
            onClick={remove}
          >
            <X size={16} aria-hidden />
          </Button>
        </div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-ink-2">
        <label className="flex items-center gap-2">
          Sets
          <input className={`${smallInput} w-14`} inputMode="numeric" value={shown.sets} onChange={digits(setSets)} onKeyDown={blurOnEnter} onBlur={commit} />
        </label>
        <span className="flex flex-wrap items-center gap-2">
          Reps
          <input className={`${smallInput} w-14`} inputMode="numeric" aria-label={`${name} minimum reps`} value={shown.min} onChange={digits(setMin)} onKeyDown={blurOnEnter} onBlur={commit} />
          {item.to_failure ? (
            <span>to failure</span>
          ) : (
            <>
              <span aria-hidden>to</span>
              <input className={`${smallInput} w-14`} inputMode="numeric" aria-label={`${name} maximum reps`} value={shown.max} onChange={digits(setMax)} onKeyDown={blurOnEnter} onBlur={commit} />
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

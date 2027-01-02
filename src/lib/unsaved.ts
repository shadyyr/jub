import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { ymd } from "./format";
import { editsSaved, onEditsSaved } from "./split-edits";
import { supabase } from "./supabase";
import type { Exercise, ExerciseStatus, RecentSession, SetLog, WorkoutSession } from "./types";

// Everything logged on the Workout screen goes through here. A change is written to this device
// first and sent to the database after, one at a time and in order, so a gym with no signal, a
// failed request or a closed tab does not lose a set.

/** A workout started here that the database does not have yet. */
type NewSession = Omit<WorkoutSession, "completed_at"> & { error?: string };

type Change = {
  session_id: string;
  exercise_id: string;
  /** Lets the exercise be made again, if adding it to the split was cut off before it was saved. */
  exercise_name?: string;
  /** Tells a newer change to the same set from the one already being sent. */
  stamp: string;
  /** Why the database refused it. Left alone until the user tries again or drops it. */
  error?: string;
} & (
  | {
      kind: "set";
      set_number: number;
      value: { weight: number; reps: number } | null;
      /**
       * For a set typed into an empty row: the id it is saved under. It is a set of its own, and never
       * written over one that another device has saved under the same number.
       */
      row?: string;
    }
  | { kind: "status"; value: ExerciseStatus | null }
);

export type Unsaved = {
  sessions: NewSession[];
  changes: Change[];
  /** The last attempt could not reach the database. */
  waiting: boolean;
};

const EMPTY: Unsaved = { sessions: [], changes: [], waiting: false };
const RETRY_MS = 10_000;
/** A request on a dying connection can hang for minutes; give up on it and try again. */
const TIMEOUT_MS = 15_000;
/** How long sets wait for edits to the split, which can hold the day or exercise they belong to. */
const EDITS_MS = 4_000;

let owner: string | null = null;
let client: QueryClient | null = null;
let state: Unsaved = EMPTY;
let storage = true;
let sending: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const storageKey = () => `jub-unsaved-${owner}`;
const sameTarget = (a: Change, b: Change) =>
  a.session_id === b.session_id &&
  a.exercise_id === b.exercise_id &&
  (a.kind === "set" ? b.kind === "set" && a.set_number === b.set_number : b.kind === "status");

/** What is on the device now, which another tab may have added to. */
function read(): Unsaved {
  if (!storage || !owner) return state;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey()) ?? "null") as Pick<Unsaved, "sessions" | "changes"> | null;
    return { sessions: saved?.sessions ?? [], changes: saved?.changes ?? [], waiting: state.waiting };
  } catch {
    return state;
  }
}

function update(change: (now: Unsaved) => Unsaved) {
  state = change(read());
  try {
    if (state.sessions.length || state.changes.length) {
      localStorage.setItem(storageKey(), JSON.stringify({ sessions: state.sessions, changes: state.changes }));
    } else {
      localStorage.removeItem(storageKey());
    }
  } catch {
    // Storage blocked or full: keep going from memory, for as long as the page is open.
    storage = false;
  }
  listeners.forEach((l) => l());
}

type Result = "saved" | "offline" | "again" | { refused: string };
type Response = { error: { message: string; code?: string } | null; status: number };

function resultOf({ error, status }: Response): Result {
  if (!error) return "saved";
  // No answer, a struggling server, or a sign-in being renewed: worth trying again as it is.
  if (!status || status >= 500 || status === 401 || status === 408 || status === 429) return "offline";
  if (error.code === "23503") return { refused: "That workout or exercise has since been deleted." };
  return { refused: error.message };
}

const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

/**
 * The same workout may be under way on another device, started before this one could know of it. Then
 * there is no second one: what was logged here joins it, as its next sets. Says "again" if so.
 */
async function joinOpen(s: NewSession): Promise<Result> {
  if (!s.routine_day_id) return "saved";
  const res = await supabase
    .from("workout_sessions")
    .select("*,set_logs(id,exercise_id,set_number),session_exercise_status(status)")
    .is("completed_at", null)
    .eq("routine_day_id", s.routine_day_id)
    .eq("session_date", s.session_date)
    .neq("id", s.id)
    .order("started_at", { ascending: false })
    .limit(1)
    .abortSignal(timeout());
  const result = resultOf(res);
  const there = res.data?.[0];
  if (result !== "saved" || !there) return result;
  // An earlier try may have made this one without hearing so. It is empty, as its sets wait for the answer.
  const own = resultOf(await supabase.from("workout_sessions").delete().eq("id", s.id).abortSignal(timeout()));
  if (own !== "saved") return own;
  // A set keeps its number unless the other device has used it. Then it comes after all the others.
  const numbers = (u: Unsaved, exercise: string) => {
    const theirs = there.set_logs.filter((x: SetLog) => x.exercise_id === exercise).map((x: SetLog) => x.set_number) as number[];
    const ours = u.changes.flatMap((c) => (c.kind === "set" && c.session_id === s.id && c.exercise_id === exercise ? [c.set_number] : []));
    let next = Math.max(0, ...theirs, ...ours);
    return new Map(ours.sort((a, b) => a - b).map((n) => [n, theirs.includes(n) ? ++next : n]));
  };
  await client?.cancelQueries({ queryKey: ["sessions-recent"] });
  client?.setQueryData<RecentSession[]>(["sessions-recent"], (old) => old && [there as RecentSession, ...old.filter((r) => r.id !== there.id)]);
  update((u) => ({
    ...u,
    sessions: u.sessions.filter((x) => x.id !== s.id),
    changes: u.changes.map((c) =>
      c.session_id !== s.id
        ? c
        : { ...c, session_id: there.id, ...(c.kind === "set" ? { set_number: numbers(u, c.exercise_id).get(c.set_number)! } : {}) },
    )
      // Taking back a mark made here says nothing about one made there.
      .filter((c) => !(c.kind === "status" && c.value === null && c.session_id === there.id)),
  }));
  void client?.invalidateQueries({ queryKey: ["sessions-recent"] });
  return "again";
}

async function sendSession(s: NewSession): Promise<Result> {
  const row: Omit<WorkoutSession, "completed_at"> = {
    id: s.id,
    routine_day_id: s.routine_day_id,
    day_name: s.day_name,
    session_date: s.session_date,
    started_at: s.started_at,
  };
  const joined = await joinOpen(s);
  if (joined !== "saved") return joined;
  // Only one workout is ever open; close any that were left unfinished.
  const closed = resultOf(
    await supabase
      .from("workout_sessions")
      .update({ completed_at: new Date().toISOString() })
      .is("completed_at", null)
      .neq("id", s.id)
      .abortSignal(timeout()),
  );
  if (closed !== "saved") return closed;
  const insert = (r: typeof row) =>
    supabase.from("workout_sessions").upsert(r, { onConflict: "id", ignoreDuplicates: true }).abortSignal(timeout());
  let res = await insert(row);
  // The day was removed from the split in the meantime. The workout still counts.
  if (res.error?.code === "23503" && row.routine_day_id) res = await insert({ ...row, routine_day_id: null });
  const result = resultOf(res);
  if (result === "saved" && client) {
    client.setQueryData<SetLog[]>(["sets", s.id], (old) => old ?? []);
    client.setQueryData<unknown[]>(["status", s.id], (old) => old ?? []);
    client.setQueryData<RecentSession[]>(["sessions-recent"], (old) =>
      old && !old.some((r) => r.id === s.id)
        ? [{ ...row, completed_at: null, set_logs: [], session_exercise_status: [] }, ...old]
        : old,
    );
    await refreshed(["sessions-recent"]);
    if (row.session_date < ymd()) await dropSkipped(row.session_date);
  }
  return result;
}

/**
 * Reads something again now that a change to it is saved. A first load still on its way may have been
 * answered before the change, and would otherwise be taken for the new answer.
 */
async function refreshed(queryKey: string[]) {
  if (client?.getQueryData(queryKey) === undefined) await client?.cancelQueries({ queryKey });
  void client?.invalidateQueries({ queryKey });
}

/** A day trained without signal can have been marked as missed on another device meanwhile. It wasn't. */
async function dropSkipped(date: string) {
  const noon = `${date}T12:00:00Z`; // What marking a missed day puts for a time, and nothing else does.
  const { data } = await supabase
    .from("workout_sessions")
    .select("id,set_logs(id),session_exercise_status(status)")
    .eq("session_date", date)
    .eq("started_at", noon)
    .eq("completed_at", noon)
    .abortSignal(timeout());
  const empty = (data ?? []).filter((s) => !s.set_logs.length && s.session_exercise_status.every((x) => x.status === "skipped"));
  if (!empty.length) return;
  await supabase.from("workout_sessions").delete().in("id", empty.map((s) => s.id)).abortSignal(timeout());
  void client?.invalidateQueries({ queryKey: ["sessions-recent"] });
  void client?.invalidateQueries({ queryKey: ["history"] });
}

/**
 * Makes the exercise a set was logged on, when the edit that added it never got through. If one of
 * that name exists by now, the waiting sets move to it.
 */
async function restoreExercise(c: Change): Promise<Result> {
  const name = c.exercise_name!;
  const made = await supabase
    .from("exercises")
    .upsert({ id: c.exercise_id, name }, { onConflict: "id", ignoreDuplicates: true })
    .abortSignal(timeout());
  if (!made.error) {
    client?.invalidateQueries({ queryKey: ["exercises"] });
    return "again";
  }
  if (made.error.code !== "23505") return resultOf(made);
  const all = await supabase.from("exercises").select("id,name").abortSignal(timeout());
  if (all.error) return resultOf(all);
  const same = all.data.find((e) => e.name.trim().toLowerCase() === name.trim().toLowerCase());
  if (!same) return resultOf(made);
  update((u) => ({ ...u, changes: u.changes.map((x) => (x.exercise_id === c.exercise_id ? { ...x, exercise_id: same.id } : x)) }));
  return "again";
}

/** Saves a set typed into an empty row. Its number goes to whoever saved it first, and it takes the next one. */
async function sendNewSet(c: Change & { kind: "set" }): Promise<Response | "again"> {
  const { session_id, exercise_id, set_number, value, row } = c;
  if (!value) return supabase.from("set_logs").delete().eq("id", row!).abortSignal(timeout());
  const added = await supabase.from("set_logs").insert({ id: row, session_id, exercise_id, set_number, ...value }).abortSignal(timeout());
  if (added.error?.code !== "23505") return added;
  const there = await supabase
    .from("set_logs")
    .select("id,set_number")
    .eq("session_id", session_id)
    .eq("exercise_id", exercise_id)
    .abortSignal(timeout());
  if (there.error) return there;
  // Saved by an earlier try whose answer was lost, and maybe changed here since.
  if (there.data.some((x) => x.id === row)) return supabase.from("set_logs").update(value).eq("id", row!).abortSignal(timeout());
  giveNumbers(session_id, there.data.map((x) => ({ ...x, exercise_id })));
  return "again";
}

/** Moves unsent new sets off numbers that other sets turn out to have. */
export function giveNumbers(session_id: string, saved: Pick<SetLog, "id" | "exercise_id" | "set_number">[]) {
  const clashes = (c: Change) =>
    c.kind === "set" && !!c.row && !!c.value && c.session_id === session_id &&
    saved.some((s) => s.exercise_id === c.exercise_id && s.set_number === c.set_number && s.id !== c.row);
  if (!read().changes.some(clashes)) return;
  update((u) => {
    const changes = [...u.changes];
    changes.forEach((c, i) => {
      if (clashes(c)) changes[i] = { ...c, set_number: nextNumber(changes, saved, session_id, c.exercise_id) } as Change;
    });
    return { ...u, changes };
  });
}

/** The number after every set of an exercise, saved or still waiting. */
const nextNumber = (changes: Change[], saved: Pick<SetLog, "exercise_id" | "set_number">[], session_id: string, exercise_id: string) =>
  1 +
  Math.max(
    0,
    ...saved.filter((s) => s.exercise_id === exercise_id).map((s) => s.set_number),
    ...changes.flatMap((c) => (c.kind === "set" && c.session_id === session_id && c.exercise_id === exercise_id ? [c.set_number] : [])),
  );

async function sendChange(c: Change): Promise<Result> {
  const { session_id, exercise_id } = c;
  const table = supabase.from(c.kind === "set" ? "set_logs" : "session_exercise_status");
  let res: Response;
  if (c.kind === "set" && c.row) {
    const sent = await sendNewSet(c);
    if (sent === "again") return sent;
    res = sent;
  } else if (c.kind === "set") {
    res = c.value
      ? await table
          .upsert(
            { session_id, exercise_id, set_number: c.set_number, ...c.value },
            { onConflict: "session_id,exercise_id,set_number" },
          )
          .abortSignal(timeout())
      : await table
          .delete()
          .eq("session_id", session_id)
          .eq("exercise_id", exercise_id)
          .eq("set_number", c.set_number)
          .abortSignal(timeout());
  } else {
    res = c.value
      ? await table.upsert({ session_id, exercise_id, status: c.value }).abortSignal(timeout())
      : await table.delete().eq("session_id", session_id).eq("exercise_id", exercise_id).abortSignal(timeout());
  }
  if (res.error?.code === "23503" && c.exercise_name && /exercise_id/.test(res.error.message)) return restoreExercise(c);
  const result = resultOf(res);
  if (result === "saved" && client) {
    const key = [c.kind === "set" ? "sets" : "status", session_id];
    if (client.getQueryData(key) !== undefined) {
      // A fetch that started before this was saved would put the old number back.
      await client.cancelQueries({ queryKey: key });
      if (c.kind === "set") client.setQueryData<SetLog[]>(key, (old = []) => applySets(old, [c]));
      else client.setQueryData<StatusRow[]>(key, (old = []) => applyStatuses(old, [c]));
    } else {
      await refreshed(key);
    }
    client.invalidateQueries({ queryKey: ["history"] });
    client.invalidateQueries({ queryKey: ["last"], refetchType: "none" });
  }
  return result;
}

const pending = (u: Unsaved) => {
  const session = u.sessions.find((s) => !s.error);
  if (session) return session;
  // A set waits for the workout it belongs to.
  return u.changes.find((c) => !c.error && !u.sessions.some((s) => s.id === c.session_id));
};

async function drain() {
  for (;;) {
    const sender = owner;
    const next = pending(read());
    if (!sender || !next) break;
    // The day or exercise may itself still be on its way, and has to get there first.
    if (!(await editsSaved(EDITS_MS))) {
      update((u) => ({ ...u, waiting: true }));
      return;
    }
    // Never write one person's sets under another's sign-in.
    const { data } = await supabase.auth.getSession();
    const mine = data.session?.user.id === sender && owner === sender;
    const isChange = "stamp" in next;
    const result: Result = !mine ? "offline" : isChange ? await sendChange(next) : await sendSession(next);
    if (owner !== sender) return;
    if (result === "again") continue;
    if (result === "offline") {
      update((u) => ({ ...u, waiting: true }));
      return;
    }
    update((u) => {
      const refused = result === "saved" ? undefined : result.refused;
      if (!isChange) {
        return {
          ...u,
          waiting: false,
          sessions: refused
            ? u.sessions.map((s) => (s.id === next.id ? { ...s, error: refused } : s))
            : u.sessions.filter((s) => s.id !== next.id),
        };
      }
      return {
        ...u,
        waiting: false,
        // A newer change to the same set has its own stamp and stays, to be sent next.
        changes: refused
          ? u.changes.map((c) => (c.stamp === next.stamp ? { ...c, error: refused } : c))
          : u.changes.filter((c) => c.stamp !== next.stamp),
      };
    });
  }
}

/** Sends what is waiting. Resolves once everything is sent, or the first time the database can't be reached. */
export function sendUnsaved(): Promise<void> {
  clearTimeout(timer);
  sending ??= drain().finally(() => {
    sending = null;
    if (owner && pending(read())) timer = setTimeout(sendUnsaved, state.waiting ? RETRY_MS : 0);
  });
  return sending;
}

/** Starts looking after one signed-in person's unsaved sets. Returns how to stop. */
export function startUnsaved(userId: string, qc: QueryClient) {
  owner = userId;
  client = qc;
  state = { ...read(), waiting: false };
  listeners.forEach((l) => l());
  const send = () => void sendUnsaved();
  const onVisible = () => document.visibilityState === "visible" && send();
  const onStorage = (e: StorageEvent) => {
    if (e.key !== storageKey()) return;
    state = read();
    listeners.forEach((l) => l());
    // The other tab may have started a workout or saved sets this one has not seen.
    for (const key of ["sessions-recent", "sets", "status"]) qc.invalidateQueries({ queryKey: [key] });
  };
  const stopWatching = onEditsSaved(send);
  window.addEventListener("online", send);
  window.addEventListener("storage", onStorage);
  document.addEventListener("visibilitychange", onVisible);
  send();
  return () => {
    stopWatching();
    window.removeEventListener("online", send);
    window.removeEventListener("storage", onStorage);
    document.removeEventListener("visibilitychange", onVisible);
    clearTimeout(timer);
    // What is unsent stays on the device for the next time this person signs in here.
    owner = null;
    client = null;
    state = EMPTY;
    listeners.forEach((l) => l());
  };
}

export function useUnsaved(): Unsaved {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
    () => EMPTY,
  );
}

/** False when this device won't store anything, so that what is unsent lasts only as long as the page. */
export const isKept = () => storage;

/** Starts a workout and returns its id straight away, signal or not. */
export function startSession(row: Pick<WorkoutSession, "routine_day_id" | "day_name" | "session_date">): string {
  const id = crypto.randomUUID();
  update((u) => ({ ...u, sessions: [...u.sessions, { id, ...row, started_at: new Date().toISOString() }] }));
  return id;
}

function queue(change: Change) {
  update((u) => ({ ...u, changes: [...u.changes.filter((c) => !sameTarget(c, change)), change] }));
  void sendUnsaved();
}

/**
 * Logs a set, or clears it when `value` is null. `isNew` is for one typed into an empty row: if its
 * number has been taken by then, it becomes the next set.
 */
export function saveSet(session_id: string, exercise: Exercise, set_number: number, value: { weight: number; reps: number } | null, isNew = false) {
  const change = { kind: "set" as const, session_id, exercise_id: exercise.id, exercise_name: exercise.name, set_number, value, stamp: crypto.randomUUID() };
  const { changes } = read();
  const queued = changes.find((c) => sameTarget(c, change)) as (Change & { kind: "set" }) | undefined;
  // A change to a set that is still waiting stays that set. So does one typed in again after clearing it.
  if (!isNew || (queued && queued.value === null)) return queue({ ...change, row: queued?.row });
  const saved = client?.getQueryData<SetLog[]>(["sets", session_id]) ?? [];
  const taken = !!queued || saved.some((s) => s.exercise_id === exercise.id && s.set_number === set_number);
  queue({
    ...change,
    row: crypto.randomUUID(),
    set_number: taken ? nextNumber(changes, saved, session_id, exercise.id) : set_number,
  });
}

export const saveStatus = (session_id: string, exercise: Exercise, value: ExerciseStatus | null) =>
  queue({ kind: "status", session_id, exercise_id: exercise.id, exercise_name: exercise.name, value, stamp: crypto.randomUUID() });

export const hasUnsaved = (sessionId: string) => {
  const u = read();
  return u.sessions.some((s) => s.id === sessionId) || u.changes.some((c) => c.session_id === sessionId);
};

/** Takes everything of a deleted account off this device. */
export function forgetDevice(user: string) {
  try {
    for (const k of ["unsaved", "import"]) localStorage.removeItem(`jub-${k}-${user}`);
  } catch {
    /* storage blocked: there was nothing in it */
  }
}

/** Whether a whole workout is still waiting to be sent, which makes its date look missed. */
export const workoutsWaiting = () => read().sessions.length > 0;

/** Forgets unsent changes to a workout, or to one exercise in it, because it is being deleted. */
export function forgetUnsaved(sessionId: string, exerciseId?: string) {
  update((u) => ({
    ...u,
    sessions: exerciseId ? u.sessions : u.sessions.filter((s) => s.id !== sessionId),
    changes: u.changes.filter((c) => c.session_id !== sessionId || (!!exerciseId && c.exercise_id !== exerciseId)),
  }));
}

/** Tries again with everything the database refused. */
export function retryRefused() {
  update((u) => ({
    ...u,
    sessions: u.sessions.map((s) => ({ ...s, error: undefined })),
    changes: u.changes.map((c) => ({ ...c, error: undefined })),
  }));
  void sendUnsaved();
}

/** Gives up on what the database refused. */
export function dropRefused() {
  update((u) => {
    const gone = new Set(u.sessions.filter((s) => s.error).map((s) => s.id));
    return {
      ...u,
      sessions: u.sessions.filter((s) => !s.error),
      changes: u.changes.filter((c) => !c.error && !gone.has(c.session_id)),
    };
  });
  client?.invalidateQueries({ queryKey: ["sessions-recent"] });
  client?.invalidateQueries({ queryKey: ["sets"] });
}

// --- What the screens show: the database's copy with the unsent changes on top -----------------

export type StatusRow = { exercise_id: string; status: ExerciseStatus };

export function applySets(saved: SetLog[], changes: Change[]): SetLog[] {
  return changes.reduce((sets, c) => {
    if (c.kind !== "set") return sets;
    const { session_id, exercise_id, set_number, value, stamp, row } = c;
    const rest = sets.filter((s) => !(s.exercise_id === exercise_id && s.set_number === set_number));
    return value ? [...rest, { id: row ?? stamp, session_id, exercise_id, set_number, ...value }] : rest;
  }, saved);
}

export function applyStatuses(saved: StatusRow[], changes: Change[]): StatusRow[] {
  return changes.reduce((rows, c) => {
    if (c.kind !== "status") return rows;
    const rest = rows.filter((s) => s.exercise_id !== c.exercise_id);
    return c.value ? [...rest, { exercise_id: c.exercise_id, status: c.value }] : rest;
  }, saved);
}

/** The recent workouts, newest first, including any not sent yet. */
export function withUnsaved(recent: RecentSession[], u: Unsaved): RecentSession[] {
  if (!u.sessions.length && !u.changes.length) return recent;
  const added = u.sessions
    .filter((s) => !recent.some((r) => r.id === s.id))
    .map((s): RecentSession => ({ ...s, completed_at: null, set_logs: [], session_exercise_status: [] }));
  return [...added, ...recent]
    .map((s) => {
      const mine = u.changes.filter((c) => c.session_id === s.id && c.kind === "set" && c.value);
      return mine.length ? { ...s, set_logs: [...s.set_logs, ...mine.map((c) => ({ id: c.stamp }))] } : s;
    })
    .sort(
      (a, b) =>
        b.session_date.localeCompare(a.session_date) || Date.parse(b.started_at) - Date.parse(a.started_at),
    );
}

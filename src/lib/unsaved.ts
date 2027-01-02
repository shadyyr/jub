import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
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
  | { kind: "set"; set_number: number; value: { weight: number; reps: number } | null }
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

async function sendSession(s: NewSession): Promise<Result> {
  const row: Omit<WorkoutSession, "completed_at"> = {
    id: s.id,
    routine_day_id: s.routine_day_id,
    day_name: s.day_name,
    session_date: s.session_date,
    started_at: s.started_at,
  };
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
    client.invalidateQueries({ queryKey: ["sessions-recent"] });
  }
  return result;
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

async function sendChange(c: Change): Promise<Result> {
  const { session_id, exercise_id } = c;
  const table = supabase.from(c.kind === "set" ? "set_logs" : "session_exercise_status");
  let res: Response;
  if (c.kind === "set") {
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
      client.invalidateQueries({ queryKey: key });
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

/** Logs a set, or clears it when `value` is null. */
export const saveSet = (session_id: string, exercise: Exercise, set_number: number, value: { weight: number; reps: number } | null) =>
  queue({ kind: "set", session_id, exercise_id: exercise.id, exercise_name: exercise.name, set_number, value, stamp: crypto.randomUUID() });

export const saveStatus = (session_id: string, exercise: Exercise, value: ExerciseStatus | null) =>
  queue({ kind: "status", session_id, exercise_id: exercise.id, exercise_name: exercise.name, value, stamp: crypto.randomUUID() });

export const hasUnsaved = (sessionId: string) => {
  const u = read();
  return u.sessions.some((s) => s.id === sessionId) || u.changes.some((c) => c.session_id === sessionId);
};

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
    const { session_id, exercise_id, set_number, value, stamp } = c;
    const rest = sets.filter((s) => !(s.exercise_id === exercise_id && s.set_number === set_number));
    return value ? [...rest, { id: stamp, session_id, exercise_id, set_number, ...value }] : rest;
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

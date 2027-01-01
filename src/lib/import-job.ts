import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { runImport, settleLeftover, type ImportRecord, type Journal, type RunOptions } from "./import-writes";
import type { ImportPlan } from "./run-import";
import type { Sheet } from "./sheet-import";
import { supabase } from "./supabase";

// The import being prepared or saved. It lives here and not in the page, so leaving the page does not
// lose it, and a record of what it writes is kept on the device, so one that is cut off can be sorted out.

/** What was chosen on the review screen. Null means nothing chosen, so the default follows the sheet. */
export type Choices = {
  name: string;
  weeks: number;
  startDate: string | null;
  plate: string;
  makeActive: boolean | null;
};

export type ImportJob = {
  /** Pasted text, kept so that starting over doesn't mean copying it again. */
  text: string;
  source: "paste" | "screenshot";
  sheet: Sheet | null;
  choices: Choices;
  phase: "editing" | "running" | "failed" | "done";
  error: string | null;
  done: { workouts: number; sets: number } | null;
  /** An import that was cut off is still to be finished or taken back. */
  leftover: boolean;
};

const CHOICES: Choices = { name: "Imported split", weeks: 0, startDate: null, plate: "45", makeActive: null };
const EMPTY: ImportJob = { text: "", source: "paste", sheet: null, choices: CHOICES, phase: "editing", error: null, done: null, leftover: false };
const RETRY_MS = 15_000;
/** After this many tries it is left for the next time the app is opened or signal comes back. */
const MAX_TRIES = 5;

let owner: string | null = null;
let client: QueryClient | null = null;
let job = EMPTY;
let working: Promise<unknown> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let tries = 0;
let settling = false;
let listening = false;
/** Stands in for the device's storage when that is blocked or full. */
const memory = new Map<string, ImportRecord | null>();
const listeners = new Set<() => void>();

export function updateImport(patch: Partial<ImportJob>) {
  job = { ...job, ...patch };
  listeners.forEach((l) => l());
}

export const chooseImport = (patch: Partial<Choices>) => updateImport({ choices: { ...job.choices, ...patch } });

/** Shows a sheet that `user` has just had read, unless an import has been started in the meantime. */
export function openSheet(user: string | undefined, sheet: Sheet, weeks: number) {
  if (owner === user && job.phase !== "running") updateImport({ sheet, choices: { ...CHOICES, weeks }, phase: "editing", error: null, done: null });
}

const storageKey = (user: string) => `jub-import-${user}`;

function readRecord(user: string): ImportRecord | null {
  if (memory.has(user)) return memory.get(user)!;
  try {
    const record = JSON.parse(localStorage.getItem(storageKey(user)) ?? "null") as ImportRecord | null;
    return record?.version === 2 ? record : null;
  } catch {
    return null;
  }
}

function writeRecord(user: string, record: ImportRecord | null) {
  try {
    if (record) localStorage.setItem(storageKey(user), JSON.stringify(record));
    else localStorage.removeItem(storageKey(user));
    memory.delete(user);
  } catch {
    memory.set(user, record);
  }
}

const BUSY = "An import is already running in another tab. Wait for it to finish, then try again.";

const sameUser = (user: string) => {
  if (owner !== user) throw new Error("You were signed out");
};

const journalOf = (user: string): Journal => ({
  read: () => readRecord(user),
  write: (record) => writeRecord(user, record),
  sameUser: () => sameUser(user),
});

/** Ids of workouts from an import that was cut off. That is about to be sorted out, so they don't count as logged. */
export const unsettled = () => (owner ? (readRecord(owner)?.workouts.map((w) => w.id) ?? []) : []);

/** Runs one thing at a time, across tabs too: a second tab must not clear up an import still running in the first. */
function alone(work: () => Promise<void>): Promise<void> {
  const next = working.then(async () => {
    if (!navigator.locks) return work();
    await navigator.locks.request("jub-import", { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error(BUSY);
      await work();
    });
  });
  working = next.catch(() => {});
  return next;
}

const countsOf = (record: ImportRecord) => ({ workouts: record.workouts.length, sets: record.workouts.reduce((n, w) => n + w.sets.length, 0) });

/** Brings an import that was cut off to an end, trying a few times if there is no answer. */
function settle() {
  const user = owner;
  clearTimeout(timer);
  if (!user || job.phase === "running" || settling) return;
  if (!readRecord(user)) {
    if (job.leftover) updateImport({ leftover: false });
    return;
  }
  settling = true;
  updateImport({ leftover: true });
  let result: Awaited<ReturnType<typeof settleLeftover>> = null;
  const counts = countsOf(readRecord(user)!);
  alone(async () => {
    result = await settleLeftover(journalOf(user));
  })
    .then(
      () => {
        if (owner !== user) return;
        tries = 0;
        const outcome: Partial<ImportJob> =
          job.phase !== "failed"
            ? {}
            : result === "done"
              ? { ...EMPTY, source: job.source, phase: "done", done: counts }
              : {
                  error:
                    result === "kept"
                      ? "The last try didn't finish. What it had saved has been cleared, apart from workouts you have changed since."
                      : "The last try didn't finish. What it had saved has been cleared, so you can try again.",
                };
        updateImport({ leftover: false, ...outcome });
        client?.invalidateQueries();
      },
      (e: Error) => {
        if (owner !== user) return;
        // Another tab may simply not be done with it yet.
        if (e.message === BUSY) updateImport({ leftover: false });
        if (++tries < MAX_TRIES) timer = setTimeout(settle, RETRY_MS);
      },
    )
    .finally(() => {
      settling = false;
    });
}

const settleNow = () => {
  tries = 0;
  settle();
};

/** Takes up the import of whoever is signed in, and sorts out one that was cut off. */
export function startImports(user: string, qc: QueryClient) {
  client = qc;
  if (owner !== user) {
    owner = user;
    updateImport(EMPTY);
  }
  if (!listening) {
    listening = true;
    // One person's sheet must never show up, or carry on saving, under another's account.
    supabase.auth.onAuthStateChange((_event, session) => {
      if (!owner || session?.user.id === owner) return;
      owner = null;
      clearTimeout(timer);
      updateImport(EMPTY);
    });
    window.addEventListener("online", settleNow);
  }
  settleNow();
}

/** Saves the sheet as shown. Carries on if the page is left, and never retries by itself. */
export function saveImport(sheet: Sheet, opts: RunOptions, shown: ImportPlan) {
  const user = owner;
  if (!user || job.phase === "running") return;
  clearTimeout(timer);
  let done = { workouts: shown.sessions.length, sets: shown.setCount };
  const before = job.phase === "failed" ? readRecord(user) : null;
  updateImport({ phase: "running", error: null });
  alone(async () => {
    if ((await runImport(sheet, opts, shown, journalOf(user))) === "done") return;
    // Pressing Import again after a try that had gone through after all. There is nothing more to do.
    if (!before) throw new Error("An earlier import has just been finished, so your log has changed. Look over the numbers, then press Import again.");
    done = countsOf(before);
  })
    .then(
      () => {
        if (owner !== user) return;
        updateImport({ ...EMPTY, source: job.source, phase: "done", done });
      },
      (e: unknown) => {
        if (owner !== user) return;
        const left = !!readRecord(user);
        updateImport({ phase: "failed", error: e instanceof Error ? e.message : String(e), leftover: left });
        tries = 0;
        if (left) timer = setTimeout(settle, RETRY_MS);
      },
    )
    // A failed import may still have changed something, so every screen reloads either way.
    .finally(() => {
      if (owner === user) client?.invalidateQueries();
    });
}

/** The import as it stands. Empty until `startImports` has run for this user. */
export function useImport(user: string | undefined): ImportJob {
  const now = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => job,
    () => EMPTY,
  );
  return user && owner === user ? now : EMPTY;
}

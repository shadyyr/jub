import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { runImport, undoImport, type ImportPlan, type RunOptions, type Undo } from "./run-import";
import type { Sheet } from "./sheet-import";
import { supabase } from "./supabase";

// The import being prepared or saved. It lives here and not in the page, so leaving the page does not
// lose it, and what has to be taken back if it fails is kept on the device, so a reload doesn't either.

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
  /** Something a failed import saved that is still to be taken back. */
  leftover: "clearing" | "waiting" | null;
};

const CHOICES: Choices = { name: "Imported split", weeks: 0, startDate: null, plate: "45", makeActive: null };
const EMPTY: ImportJob = { text: "", source: "paste", sheet: null, choices: CHOICES, phase: "editing", error: null, done: null, leftover: null };
const RETRY_MS = 15_000;

let owner: string | null = null;
let client: QueryClient | null = null;
let job = EMPTY;
/** Ids for the rows of this import, the same on every try until it succeeds. */
let ids = new Map<string, string>();
let working: Promise<unknown> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | undefined;
let listening = false;
/** Stands in for the device's storage when that is blocked or full. */
const memory = new Map<string, Undo | null>();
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

function readUndo(user: string): Undo | null {
  if (memory.has(user)) return memory.get(user)!;
  try {
    return JSON.parse(localStorage.getItem(storageKey(user)) ?? "null") as Undo | null;
  } catch {
    return null;
  }
}

function writeUndo(user: string, undo: Undo | null) {
  try {
    if (undo) localStorage.setItem(storageKey(user), JSON.stringify(undo));
    else localStorage.removeItem(storageKey(user));
    memory.delete(user);
  } catch {
    memory.set(user, undo);
  }
}

const BUSY = "An import is already running in another tab. Wait for it to finish, then try again.";

const sameUser = (user: string) => {
  if (owner !== user) throw new Error("You were signed out");
};

/** Ids of workouts that a failed import left behind. They are about to go, so they don't count as logged. */
export const leftBehind = () => (owner ? (readUndo(owner)?.sessionIds ?? []) : []);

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

/** Takes back what an import that didn't finish has saved, and keeps trying until it has. */
function clearLeftover() {
  const user = owner;
  clearTimeout(timer);
  if (!user || job.phase === "running" || job.leftover === "clearing") return;
  if (!readUndo(user)) {
    if (job.leftover) updateImport({ leftover: null });
    return;
  }
  updateImport({ leftover: "clearing" });
  alone(async () => {
    const undo = readUndo(user);
    sameUser(user);
    if (undo) await undoImport(undo);
    writeUndo(user, null);
  }).then(
    () => {
      if (owner !== user) return;
      const failed = job.phase === "failed" ? { error: "The last try didn't finish. What it had saved has been cleared, so you can try again." } : {};
      updateImport({ leftover: null, ...failed });
      client?.invalidateQueries();
    },
    (e: Error) => {
      if (owner !== user) return;
      // Another tab may simply not be done with it yet.
      updateImport({ leftover: e.message === BUSY ? null : "waiting" });
      timer = setTimeout(clearLeftover, RETRY_MS);
    },
  );
}

/** Takes up the import of whoever is signed in, and clears up after one that was cut off. */
export function startImports(user: string, qc: QueryClient) {
  client = qc;
  if (owner !== user) {
    owner = user;
    ids = new Map();
    updateImport(EMPTY);
  }
  if (!listening) {
    listening = true;
    // One person's sheet must never show up, or carry on saving, under another's account.
    supabase.auth.onAuthStateChange((_event, session) => {
      if (!owner || session?.user.id === owner) return;
      owner = null;
      ids = new Map();
      clearTimeout(timer);
      updateImport(EMPTY);
    });
    window.addEventListener("online", clearLeftover);
  }
  clearLeftover();
}

/** Saves the sheet as shown. Carries on if the page is left, and never retries by itself. */
export function saveImport(sheet: Sheet, opts: RunOptions, shown: ImportPlan) {
  const user = owner;
  if (!user || job.phase === "running") return;
  clearTimeout(timer);
  updateImport({ phase: "running", error: null });
  const journal = { read: () => readUndo(user), write: (undo: Undo | null) => writeUndo(user, undo), sameUser: () => sameUser(user) };
  alone(() => runImport(sheet, opts, shown, ids, journal))
    .then(
      () => {
        if (owner !== user) return;
        ids = new Map();
        updateImport({ ...EMPTY, source: job.source, phase: "done", done: { workouts: shown.sessions.length, sets: shown.setCount } });
      },
      (e: unknown) => {
        if (owner !== user) return;
        const left = !!readUndo(user);
        updateImport({ phase: "failed", error: e instanceof Error ? e.message : String(e), leftover: left ? "waiting" : null });
        if (left) timer = setTimeout(clearLeftover, RETRY_MS);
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

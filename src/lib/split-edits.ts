import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type { Routine } from "./types";

// Edits to a split that are still being saved. They are kept here rather than on the Edit split
// page, so that leaving it doesn't lose sight of them and every screen shows the split as edited.

/** Changes a list of splits the way an edit will, to show it before it is saved. */
export type Patch = (splits: Routine[]) => Routine[];

export type Edit = {
  /** Names the thing being changed. Saving it clears an earlier failure to save the same thing. */
  key: string;
  /** What to say if it fails, such as "Couldn't rename Push." */
  failed: string | (() => string);
  fn: () => Promise<unknown>;
  /** Left out when the change can only be shown once it is saved. */
  patch?: Patch;
  /** It also changes which day past workouts belong to. */
  sessions?: boolean;
};

export type WaitingEdit = Edit & { id: string };

// Every write to a split waits its turn, so each one starts from what the last one left behind.
// Without signal they wait, which Edit split says.
export const QUEUE = { mutationKey: ["split-edit"], scope: { id: "split-edit" }, networkMode: "online" as const };

const NONE: WaitingEdit[] = [];
let waiting = NONE;
let held = false;
const listeners = new Set<() => void>();

function set(next: WaitingEdit[]) {
  waiting = next;
  listeners.forEach((l) => l());
}

export const addEdit = (e: WaitingEdit) => set([...waiting, e]);
export const dropEdit = (id: string) => set(waiting.filter((e) => e.id !== id));
/** False once an edit is done, or when its person has signed out and it must not be sent. */
export const isWaiting = (id: string) => waiting.some((e) => e.id === id);

/** Resolves once every edit is saved, or after `ms` if some still are not. */
export const editsSaved = (ms: number) =>
  new Promise<boolean>((resolve) => {
    if (!waiting.length) return resolve(true);
    const done = (saved: boolean) => {
      clearTimeout(timer);
      listeners.delete(check);
      resolve(saved);
    };
    const check = () => !waiting.length && done(true);
    const timer = setTimeout(() => done(false), ms);
    listeners.add(check);
  });

/** Calls back whenever the last waiting edit is saved. Returns how to stop. */
export function onEditsSaved(f: () => void) {
  const check = () => !waiting.length && f();
  listeners.add(check);
  return () => void listeners.delete(check);
}

export function useWaitingEdits(): WaitingEdit[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => waiting,
    () => NONE,
  );
}

/** Asks before the tab is closed or reloaded, until everything in the queue is saved. Call it after queueing something. */
export function holdPage(qc: QueryClient) {
  if (held) return;
  held = true;
  const ask = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener("beforeunload", ask);
  const stop = qc.getMutationCache().subscribe(() => {
    if (qc.isMutating({ mutationKey: QUEUE.mutationKey })) return;
    stop();
    window.removeEventListener("beforeunload", ask);
    held = false;
    // Signing out empties the queue without finishing what was in it.
    notifyManager.schedule(() => {
      if (waiting.length && !qc.isMutating({ mutationKey: QUEUE.mutationKey })) set(NONE);
    });
  });
}

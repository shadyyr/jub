"use client";

import type { Mutation, MutationCache } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { UndoToast } from "./undo-toast";

// A save that fails says so on the screen it was made on. When that screen has been left by then,
// the message shows here instead, wherever the person is now.

type Notice = { key: string; message: string };
const NONE: Notice[] = [];
let notices = NONE;
const listeners = new Set<() => void>();

function set(next: Notice[]) {
  notices = next;
  listeners.forEach((l) => l());
}

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: {
      /** What to say if it fails after its screen has gone, such as "Oats wasn't logged." */
      failed?: string;
    };
  }
}

const failedText = (failed: string) => `${failed} Check your signal and try again.`;

/** Notes which saves still have a screen showing them, and speaks up for those that don't. */
export function watchSaves(cache: MutationCache) {
  const watched = new Map<Mutation<unknown, unknown, unknown>, number>();
  return cache.subscribe((e) => {
    const m = e.mutation as Mutation<unknown, unknown, unknown> | undefined;
    if (!m) return;
    if (e.type === "observerAdded") watched.set(m, (watched.get(m) ?? 0) + 1);
    if (e.type === "observerRemoved") watched.set(m, (watched.get(m) ?? 1) - 1);
    if (e.type === "removed") watched.delete(m);
    if (e.type === "updated" && e.action.type === "error" && !watched.get(m) && m.meta?.failed) {
      const message = failedText(m.meta.failed);
      set([...notices.filter((n) => n.message !== message), { key: String(m.mutationId), message }]);
    }
    // Done after all, on a later try.
    if (e.type === "updated" && e.action.type === "success" && m.meta?.failed) {
      const message = failedText(m.meta.failed);
      if (notices.some((n) => n.message === message)) set(notices.filter((n) => n.message !== message));
    }
  });
}

/** For a screen that can have been left by the time it knows. */
export const notice = (key: string, message: string) => set([...notices.filter((n) => n.key !== key), { key, message }]);

/** One person's messages are nobody else's. */
export const clearNotices = () => notices.length && set(NONE);

export function Notices() {
  const failures = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => notices,
    () => NONE,
  );
  return <UndoToast toast={null} onClose={() => {}} failures={failures} onDismiss={(key) => set(key ? notices.filter((n) => n.key !== key) : NONE)} />;
}

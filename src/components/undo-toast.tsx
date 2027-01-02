"use client";

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

/** One stack for every screen's notes, so that none can lie on top of another's button. */
function stack(): HTMLElement {
  const there = document.getElementById("notes");
  if (there) return there;
  const made = document.createElement("div");
  made.id = "notes";
  made.className =
    "pointer-events-none fixed inset-x-4 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] z-30 flex flex-col items-center gap-2 md:inset-x-auto md:right-6 md:bottom-6 md:w-sm";
  return document.body.appendChild(made);
}

export type Toast = { id: number; message: string; undo?: () => Promise<unknown> };

/** An error whose message is written for the person to read, and that trying again won't fix. */
export class Refused extends Error {}

const box =
  "anim-in pointer-events-auto flex w-full max-w-sm items-center gap-2 rounded-lg bg-ink py-2 pr-2 pl-4 text-sm font-medium text-bg shadow-float";

function Dismiss({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label="Dismiss" onClick={onClick} className="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-bg/15">
      <X size={16} aria-hidden />
    </button>
  );
}

/**
 * A short-lived note after a delete, with a button to put it back. Closes itself after 7 seconds.
 * Failed edits are listed above it, newest first, and stay until dismissed.
 */
export function UndoToast({
  toast,
  onClose,
  failures = [],
  onDismiss,
  note,
}: {
  toast: Toast | null;
  /** Given the id of the note to close, as another may have taken its place by then. */
  onClose: (id: number) => void;
  failures?: { key: string; message: string }[];
  /** Called without a key to dismiss every failure. */
  onDismiss?: (key?: string) => void;
  /** Something to know for as long as it is true, such as being offline. */
  note?: string;
}) {
  const [state, setState] = useState<{ id: number; busy: boolean; error: string | null }>({ id: 0, busy: false, error: null });
  const busy = state.id === toast?.id && state.busy;
  const error = state.id === toast?.id ? state.error : null;

  // It doesn't go away under a pointer or while the keyboard is on it.
  const [heldId, setHeldId] = useState<number | null>(null);
  const held = heldId === toast?.id;

  useEffect(() => {
    if (!toast || busy || error || held) return;
    const timer = setTimeout(() => onClose(toast.id), 7000);
    return () => clearTimeout(timer);
  }, [toast, busy, error, held, onClose]);

  if (!toast && !failures.length && !note) return null;
  const undo = toast?.undo;
  // More than two would cover most of a phone screen.
  const shown = failures.slice(-2).reverse();
  const more = failures.length - shown.length;
  // Rendered on the page body so it stays pinned to the corner of the screen
  // whatever is animating or scrolling underneath.
  return createPortal(
    <>
      {note ? (
        <div role="status" className={`${box} min-h-13 pr-4`}>
          {note}
        </div>
      ) : null}
      {shown.map((f) => (
        <div key={f.key} role="alert" className={box}>
          <span className="min-w-0 flex-1 break-words">{f.message}</span>
          <Dismiss onClick={() => onDismiss?.(f.key)} />
        </div>
      ))}
      {more ? (
        <div className={box}>
          <span className="min-w-0 flex-1">and {more} more</span>
          <button type="button" onClick={() => onDismiss?.()} className="h-9 shrink-0 rounded-full px-3.5 font-bold hover:bg-bg/15">
            Dismiss all
          </button>
        </div>
      ) : null}
      {toast ? (
        <div
          key={toast.id}
          role="status"
          className={box}
          onFocus={() => setHeldId(toast.id)}
          onBlur={() => setHeldId(null)}
          onPointerEnter={(e) => e.pointerType === "mouse" && setHeldId(toast.id)}
          onPointerLeave={() => setHeldId(null)}
        >
          <span className="min-w-0 flex-1 break-words">{error ?? toast.message}</span>
          {undo ? (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setState({ id: toast.id, busy: true, error: null });
                try {
                  await undo();
                  onClose(toast.id);
                } catch (e) {
                  setState({
                    id: toast.id,
                    busy: false,
                    error: e instanceof Refused ? e.message : "Could not undo that. Check your connection and try again.",
                  });
                }
              }}
              className="h-9 shrink-0 rounded-full bg-bg px-3.5 font-bold text-ink transition-opacity duration-150 hover:opacity-85 disabled:opacity-50"
            >
              {busy ? "Undoing…" : "Undo"}
            </button>
          ) : null}
          <Dismiss onClick={() => onClose(toast.id)} />
        </div>
      ) : null}
    </>,
    stack(),
  );
}

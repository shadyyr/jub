"use client";

import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

export type Toast = { id: number; message: string; undo: () => Promise<void> };

/** A short-lived note after a delete, with a button to put it back. Closes itself after 7 seconds. */
export function UndoToast({ toast, onClose }: { toast: Toast | null; onClose: () => void }) {
  const [state, setState] = useState<{ id: number; busy: boolean; error: string | null }>({ id: 0, busy: false, error: null });
  const busy = state.id === toast?.id && state.busy;
  const error = state.id === toast?.id ? state.error : null;

  useEffect(() => {
    if (!toast || busy || error) return;
    const timer = setTimeout(onClose, 7000);
    return () => clearTimeout(timer);
  }, [toast, busy, error, onClose]);

  if (!toast) return null;
  // Rendered on the page body so it stays pinned to the corner of the screen
  // whatever is animating or scrolling underneath.
  return createPortal(
    <div
      key={toast.id}
      role="status"
      className="anim-in fixed inset-x-4 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] z-30 mx-auto flex max-w-sm items-center gap-2 rounded-lg bg-ink py-2 pr-2 pl-4 text-sm font-medium text-bg shadow-float md:inset-x-auto md:right-6 md:bottom-6 md:mx-0"
    >
      <span className="min-w-0 flex-1">{error ?? toast.message}</span>
      <button
        type="button"
        disabled={busy}
        onClick={async () => {
          setState({ id: toast.id, busy: true, error: null });
          try {
            await toast.undo();
            onClose();
          } catch {
            setState({ id: toast.id, busy: false, error: "Could not undo that. Check your connection and try again." });
          }
        }}
        className="h-9 shrink-0 rounded-full bg-bg px-3.5 font-bold text-ink transition-opacity duration-150 hover:opacity-85 disabled:opacity-50"
      >
        {busy ? "Undoing…" : "Undo"}
      </button>
      <button type="button" aria-label="Dismiss" onClick={onClose} className="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-bg/15">
        <X size={16} aria-hidden />
      </button>
    </div>,
    document.body,
  );
}

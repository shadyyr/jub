"use client";

import type { UseQueryResult } from "@tanstack/react-query";
import Link from "next/link";
import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";

type Variant = "primary" | "secondary" | "quiet" | "danger" | "destroy";

const base =
  "inline-flex items-center justify-center gap-2 rounded-full font-semibold whitespace-nowrap select-none " +
  "transition-[background-color,color,opacity,transform] duration-150 active:scale-[0.98] " +
  "disabled:opacity-40 disabled:pointer-events-none";

const variants: Record<Variant, string> = {
  primary: "bg-ink text-bg hover:opacity-85",
  secondary: "bg-surface-2 text-ink hover:bg-surface-3",
  quiet: "text-ink-2 hover:bg-surface-2 hover:text-ink",
  danger: "text-bad hover:bg-bad-soft",
  // The last step of something that deletes.
  destroy: "bg-bad text-bg hover:opacity-85",
};

const sizes = { md: "h-12 px-5 text-base", sm: "h-9 px-3.5 text-sm", icon: "size-11", "icon-sm": "size-9" };

export function buttonClass(variant: Variant = "secondary", size: keyof typeof sizes = "md", extra = "") {
  return `${base} ${variants[variant]} ${sizes[size]} ${extra}`;
}

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  ...props
}: ComponentProps<"button"> & { variant?: Variant; size?: keyof typeof sizes }) {
  return <button type="button" {...props} className={buttonClass(variant, size, className)} />;
}

export function LinkButton({
  variant = "secondary",
  size = "md",
  className = "",
  ...props
}: ComponentProps<typeof Link> & { variant?: Variant; size?: keyof typeof sizes }) {
  return <Link {...props} className={buttonClass(variant, size, className)} />;
}

export const inputClass =
  "h-12 w-full rounded-md border border-transparent bg-surface-2 px-3.5 text-[1rem] text-ink " +
  "placeholder:text-ink-3 hover:bg-surface-3 focus:border-ink focus:bg-surface-2 focus:outline-none " +
  "disabled:opacity-50 transition-colors duration-150";

export function Field({
  label,
  hint,
  children,
  className = "",
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="mb-1.5 block text-sm font-semibold text-ink">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-ink-3">{hint}</span> : null}
    </label>
  );
}

export function PageHeader({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="mb-5 flex min-h-12 items-center justify-between gap-3">
      <h1 className="text-3xl font-bold">{title}</h1>
      {children ? <div className="flex items-center gap-1.5">{children}</div> : null}
    </header>
  );
}

/** A bordered group of rows separated by hairlines. */
export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-lg bg-surface ${className}`}>{children}</div>
  );
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  const raw = error instanceof Error ? error.message : String(error);
  // Each browser has its own words for a request that never got through.
  const message = /failed to fetch|load failed|networkerror|aborted|timed out/i.test(raw) ? "Couldn't connect. Check your signal and try again." : raw;
  return (
    <div role="alert" className="flex items-center justify-between gap-3 rounded-md bg-bad-soft px-3.5 py-3 text-sm text-bad">
      <span>{message}</span>
      {retry ? (
        <button type="button" onClick={retry} className="font-medium underline underline-offset-2">
          Try again
        </button>
      ) : null}
    </div>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
}) {
  const group = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLSpanElement>(null);

  // The dark pill slides to whichever option is chosen. It is positioned from the
  // chosen button's own box, so options can be any width.
  useLayoutEffect(() => {
    const place = () => {
      const el = group.current?.querySelector<HTMLElement>('[aria-checked="true"]');
      if (!pill.current) return;
      pill.current.style.opacity = el ? "1" : "0";
      if (el) {
        pill.current.style.width = `${el.offsetWidth}px`;
        pill.current.style.transform = `translateX(${el.offsetLeft}px)`;
      }
    };
    place();
    const ro = new ResizeObserver(place);
    if (group.current) ro.observe(group.current);
    return () => ro.disconnect();
  }, [value, options.length]);

  return (
    <div ref={group} role="radiogroup" aria-label={label} className="relative inline-flex max-w-full overflow-x-auto rounded-full bg-surface-2 p-1 [scrollbar-width:none]">
      <span
        ref={pill}
        aria-hidden
        className="pointer-events-none absolute top-1 left-0 h-9 rounded-full bg-ink opacity-0 transition-[transform,width,opacity] duration-300 ease-out-expo"
      />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={`relative h-9 rounded-full px-4 text-sm font-semibold whitespace-nowrap transition-colors duration-200 ${
            o.value === value ? "text-bg" : "text-ink-2 hover:text-ink"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Opens and shuts downwards over its contents, which stay where they are, at the pace of the weeks
 * in History. Shut, they can't be reached. Something to show in its place goes in the same cell of
 * a `grid`: above it, it would push the contents up or down.
 */
export function Fold({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      inert={!open}
      className={`col-start-1 row-start-1 grid self-start transition-[grid-template-rows,opacity] ease-out-expo ${
        open ? "grid-rows-[1fr] duration-300" : "grid-rows-[0fr] opacity-0 duration-[300ms,120ms]"
      }`}
    >
      <div className="min-h-0 min-w-0 overflow-hidden">{children}</div>
    </div>
  );
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div aria-hidden className="space-y-2">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="skeleton h-12" />
      ))}
    </div>
  );
}

/** Stands in for a screen whose data has not arrived: loading, offline or failed, but never "empty". */
export function NotLoaded({ queries, rows = 4 }: { queries: UseQueryResult[]; rows?: number }) {
  const retry = () => queries.forEach((q) => q.refetch());
  const error = queries.find((q) => q.error && q.data === undefined)?.error;
  if (error) return <ErrorNote error={error} retry={retry} />;
  if (queries.some((q) => q.data === undefined && q.fetchStatus === "paused")) {
    return <p className="rounded-lg bg-surface p-5 text-ink-2">You&apos;re offline, so this can&apos;t load yet. It will as soon as you have signal.</p>;
  }
  return <SkeletonRows rows={rows} />;
}

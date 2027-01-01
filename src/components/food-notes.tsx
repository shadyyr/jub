"use client";

import { Info, TriangleAlert } from "lucide-react";
import { num } from "@/lib/format";
import { unitLabel, type BaseUnit } from "@/lib/units";

export function Note({ tone, children }: { tone: "info" | "warn"; children: React.ReactNode }) {
  const Icon = tone === "warn" ? TriangleAlert : Info;
  return (
    <li className="anim-in flex gap-2.5 rounded-lg bg-surface px-4 py-3 text-sm text-ink-2">
      <Icon size={17} aria-hidden className={`mt-0.5 shrink-0 ${tone === "warn" ? "text-warn" : "text-ink-3"}`} />
      <span>{children}</span>
    </li>
  );
}

/** Typing grams into a servings box is the easiest way to log 100x too much. */
export const looksLikeWeight = (servings: number) => servings >= 10;

export const isLarge = (kcal: number, goal: number) => kcal >= Math.max(1000, goal * 0.5);

export function WeightNote({ typed, label, unit, onSwitch }: { typed: number; label: string; unit: BaseUnit; onSwitch: () => void }) {
  return (
    <Note tone="warn">
      That&apos;s {num(typed)} servings of {label}.{" "}
      <button type="button" className="font-semibold text-ink underline underline-offset-2" onClick={onSwitch}>
        Did you mean {num(typed)} {unitLabel(unit)}?
      </button>
    </Note>
  );
}

export function LargeNote({ kcal, goal, before }: { kcal: number; goal: number; before: string }) {
  return (
    <Note tone="warn">
      That&apos;s {Math.round(kcal).toLocaleString()} kcal, {kcal >= goal ? "more than your whole day" : "over half your day"}. Check the amount
      and unit before {before}.
    </Note>
  );
}

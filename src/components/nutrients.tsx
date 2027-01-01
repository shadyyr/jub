"use client";

import { ChevronRight } from "lucide-react";
import { num } from "@/lib/format";
import { NUTRIENTS, type NutrientKey, type Nutrients } from "@/lib/nutrients";

/**
 * "3 g", "3* g" when some foods don't list it so there may be more, or "not listed" when none do.
 * With a goal it reads "3* / 28 g". Nothing eaten is a real zero.
 */
export function NutrientAmount({ value, missing = 0, goal, unit }: { value?: number; missing?: number; goal?: number; unit: string }) {
  if (value == null && (missing > 0 || goal == null)) return <>not listed</>;
  return (
    <>
      {num(value ?? 0)}
      {missing > 0 ? <span aria-hidden>*</span> : null}
      {goal != null ? `/${goal}` : ""} {unit}
      {missing > 0 ? <span className="sr-only"> or more</span> : null}
    </>
  );
}

/**
 * The nutrients after protein, carbs and fat, folded away by default so the big three
 * stay the headline. Laid out like a nutrition label, with % of daily value where one exists.
 */
export function MoreNutrients({
  values,
  missing,
  empty,
  goals,
  pinned,
  className = "",
}: {
  /** Shown on the folded line, without goals: what this food adds. */
  pinned?: NutrientKey[];
  values: Nutrients;
  /** Daily targets: a floor to reach (fiber) or a ceiling to stay under (added sugar). */
  goals?: Partial<Record<NutrientKey, { amount: number; kind: "min" | "max" }>>;
  /** Per nutrient, how many foods don't list it; marks totals that may be higher. */
  missing?: Partial<Record<NutrientKey, number>>;
  /** Shown instead of the list when nothing is known. */
  empty: string;
  className?: string;
}) {
  const known = NUTRIENTS.filter((d) => values[d.key] != null);
  const partial = !!missing && known.some((d) => (missing[d.key] ?? 0) > 0);

  return (
    <details className={`group/more ${className}`}>
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-1.5 gap-y-1 text-sm font-medium text-ink-2 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronRight size={16} aria-hidden className="transition-transform duration-200 group-open/more:rotate-90" />
        More nutrients
        {goals ? (
          // The targets stay visible while the list is folded away.
          <span className="num flex basis-full gap-4 pl-[22px] text-xs font-normal whitespace-nowrap text-ink-3">
            {NUTRIENTS.filter((d) => goals[d.key]).map((d) => {
              const g = goals[d.key]!;
              const over = g.kind === "max" && (values[d.key] ?? 0) > g.amount;
              return (
                <span key={d.key} className={over ? "text-bad" : ""}>
                  {d.label.replace(/^Added sugars$/, "Added sugar")}{" "}
                  <NutrientAmount value={values[d.key]} missing={missing?.[d.key]} goal={g.amount} unit={d.unit} />
                </span>
              );
            })}
          </span>
        ) : pinned && known.length ? (
          <span className="num flex basis-full gap-4 pl-[22px] text-xs font-normal whitespace-nowrap text-ink-3">
            {NUTRIENTS.filter((d) => pinned.includes(d.key)).map((d) => (
              <span key={d.key}>
                {d.label.replace(/^Added sugars$/, "Added sugar")}{" "}
                <NutrientAmount value={values[d.key]} missing={missing?.[d.key]} unit={d.unit} />
              </span>
            ))}
          </span>
        ) : known.length ? null : (
          <span className="font-normal text-ink-3">· none listed</span>
        )}
      </summary>
      {known.length === 0 && !goals ? (
        <p className="mt-2 text-sm text-ink-3">{empty}</p>
      ) : (
        <>
          <dl className="mt-2 divide-y divide-line">
            {NUTRIENTS.map((d) => {
              const v = values[d.key];
              const gap = (missing?.[d.key] ?? 0) > 0;
              const goal = goals?.[d.key];
              const over = !!goal && goal.kind === "max" && (v ?? 0) > goal.amount;
              const pct = goal && goal.amount > 0 ? Math.min(100, ((v ?? 0) / goal.amount) * 100) : 0;
              return (
                <div key={d.key} className="py-2 text-sm">
                  <div className="flex items-baseline justify-between gap-3">
                    <dt className="text-ink-2">
                      {d.label}
                      {goal ? <span className="text-xs text-ink-3"> · {goal.kind === "min" ? "goal" : "limit"}</span> : null}
                    </dt>
                    <dd className="num flex items-baseline gap-3 text-right">
                      {v == null && (!goal || gap) ? (
                        <span className="text-ink-3">
                          Not listed{goal ? <span className="text-ink-2"> / {goal.amount} {d.unit}</span> : null}
                        </span>
                      ) : (
                        <>
                          <span className={`font-semibold ${over ? "text-bad" : ""}`}>
                            {d.unit === "mg" ? Math.round(v ?? 0).toLocaleString() : num(v ?? 0)}
                            {goal ? <span className="font-normal text-ink-2"> / {goal.amount}</span> : null} {d.unit}
                            {gap ? <span className="text-ink-3">*</span> : null}
                          </span>
                          <span className="w-11 text-xs text-ink-3">
                            {goal ? "" : d.dv && v != null ? `${Math.round((v / d.dv) * 100)}%` : ""}
                          </span>
                        </>
                      )}
                    </dd>
                  </div>
                  {goal ? (
                    <div aria-hidden className="mt-1.5 mr-14 h-1.5 overflow-hidden rounded-full bg-surface-2">
                      <div
                        className={`h-full rounded-full transition-[width] duration-500 ease-out-expo ${
                          goal.kind === "min" ? "bg-good" : over ? "bg-bad" : "bg-carbs"
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  ) : null}
                </div>
              );
            })}
          </dl>
          <p className="mt-1 text-xs text-ink-3">
            % is of the daily value on US nutrition labels.{goals ? " Goals are set in Settings." : ""}
            {partial ? " * Not every food here lists this, so the real amount may be higher." : ""}
          </p>
        </>
      )}
    </details>
  );
}

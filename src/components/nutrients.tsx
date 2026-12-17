"use client";

import { ChevronRight } from "lucide-react";
import { num } from "@/lib/format";
import { NUTRIENTS, type NutrientKey, type Nutrients } from "@/lib/nutrients";

/**
 * The nutrients after protein, carbs and fat, folded away by default so the big three
 * stay the headline. Laid out like a nutrition label, with % of daily value where one exists.
 */
export function MoreNutrients({
  values,
  missing,
  empty,
  className = "",
}: {
  values: Nutrients;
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
      <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-ink-2 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
        <ChevronRight size={16} aria-hidden className="transition-transform duration-200 group-open/more:rotate-90" />
        More nutrients
        {known.length ? null : <span className="font-normal text-ink-3">· none listed</span>}
      </summary>
      {known.length === 0 ? (
        <p className="mt-2 text-sm text-ink-3">{empty}</p>
      ) : (
        <>
          <dl className="mt-2 divide-y divide-line">
            {NUTRIENTS.map((d) => {
              const v = values[d.key];
              const gap = (missing?.[d.key] ?? 0) > 0;
              return (
                <div key={d.key} className="flex items-baseline justify-between gap-3 py-2 text-sm">
                  <dt className="text-ink-2">{d.label}</dt>
                  <dd className="num flex items-baseline gap-3 text-right">
                    {v == null ? (
                      <span className="text-ink-3">Not listed</span>
                    ) : (
                      <>
                        <span className="font-semibold">
                          {d.unit === "mg" ? Math.round(v).toLocaleString() : num(v)} {d.unit}
                          {gap ? <span className="text-ink-3">*</span> : null}
                        </span>
                        <span className="w-11 text-xs text-ink-3">{d.dv ? `${Math.round((v / d.dv) * 100)}%` : ""}</span>
                      </>
                    )}
                  </dd>
                </div>
              );
            })}
          </dl>
          <p className="mt-1 text-xs text-ink-3">
            % is of the daily value on US nutrition labels.
            {partial ? " * Not every food here lists this, so the real amount may be higher." : ""}
          </p>
        </>
      )}
    </details>
  );
}

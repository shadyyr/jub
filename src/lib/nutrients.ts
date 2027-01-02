// Nutrients beyond the big three. Stored per serving, like the macros. A key is only
// present when the label lists it, so "not listed" is never shown as zero.

export type NutrientKey = "sat_fat" | "trans_fat" | "cholesterol" | "sodium" | "fiber" | "sugar" | "added_sugar";
export type Nutrients = Partial<Record<NutrientKey, number>>;

type Def = {
  key: NutrientKey;
  label: string;
  unit: "g" | "mg";
  /** US daily value, where there is one. */
  dv?: number;
  /** Open Food Facts nutriment name; its values are in grams. */
  off: string;
};

/** In nutrition-label order. */
export const NUTRIENTS: Def[] = [
  { key: "sat_fat", label: "Saturated fat", unit: "g", dv: 20, off: "saturated-fat" },
  { key: "trans_fat", label: "Trans fat", unit: "g", off: "trans-fat" },
  { key: "cholesterol", label: "Cholesterol", unit: "mg", dv: 300, off: "cholesterol" },
  { key: "sodium", label: "Sodium", unit: "mg", dv: 2300, off: "sodium" },
  { key: "fiber", label: "Fiber", unit: "g", dv: 28, off: "fiber" },
  { key: "sugar", label: "Total sugars", unit: "g", off: "sugars" },
  { key: "added_sugar", label: "Added sugars", unit: "g", dv: 50, off: "added-sugars" },
];

/** Tidy a value for storage: whole milligrams, grams to one decimal. */
export function roundNutrient(key: NutrientKey, v: number): number {
  const def = NUTRIENTS.find((d) => d.key === key)!;
  return def.unit === "mg" ? Math.round(v) : Math.round(v * 10) / 10;
}

/** Keep only known keys with sensible values, so bad data never reaches the screen. */
export function cleanNutrients(n: unknown): Nutrients {
  const out: Nutrients = {};
  if (!n || typeof n !== "object") return out;
  for (const { key } of NUTRIENTS) {
    const v = Number((n as Record<string, unknown>)[key]);
    if ((n as Record<string, unknown>)[key] != null && Number.isFinite(v) && v >= 0) out[key] = v;
  }
  return out;
}

/**
 * A logged meal is one line, so the nutrients that some of its ingredients don't list are noted
 * next to the figures. Without it, the diary would show an incomplete total as the whole one.
 */
export const withPartial = (n: Nutrients, missing: Partial<Record<NutrientKey, number>> | undefined): Nutrients => {
  const keys = NUTRIENTS.map((d) => d.key).filter((k) => n[k] != null && (missing?.[k] ?? 0) > 0);
  return keys.length ? ({ ...n, partial: keys } as Nutrients) : n;
};
/** Marks figures the person went over themselves, so what they took out isn't filled in again from a listing. */
export const asEdited = (n: Nutrients): Nutrients => ({ ...n, edited: true }) as Nutrients;
const isPartial = (n: unknown, key: NutrientKey) => {
  const keys = (n as { partial?: unknown } | null | undefined)?.partial;
  return Array.isArray(keys) && keys.includes(key);
};

/**
 * Adds up nutrients across foods, each times its servings. `missing` counts, per
 * nutrient, the foods that don't list it, so a total can say it may be higher.
 */
export function sumNutrients(items: { nutrients?: Nutrients | null; servings: number }[]) {
  const total: Nutrients = {};
  const missing: Partial<Record<NutrientKey, number>> = {};
  for (const { key } of NUTRIENTS) {
    for (const item of items) {
      const v = cleanNutrients(item.nutrients)[key];
      if (v == null || isPartial(item.nutrients, key)) missing[key] = (missing[key] ?? 0) + 1;
      if (v != null) total[key] = (total[key] ?? 0) + v * item.servings;
    }
  }
  return { total, missing };
}

export function scaleNutrients(n: Nutrients | null | undefined, factor: number): Nutrients {
  const out: Nutrients = {};
  for (const [k, v] of Object.entries(cleanNutrients(n)) as [NutrientKey, number][]) out[k] = roundNutrient(k, v * factor);
  return out;
}

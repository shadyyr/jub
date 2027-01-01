// Checks on food data, so someone new to tracking isn't misled by a bad listing.
// Open Food Facts is filled in by volunteers: servings go missing, numbers get typed
// per pack instead of per 100 g, and macros are left blank.

import type { FoodDraft } from "./types";

export type FoodIssue = { kind: "no-serving" | "macros-mismatch" | "macros-missing"; text: string };

/** Protein and carbs are about 4 kcal a gram, fat about 9. */
export const kcalFromMacros = (f: Pick<FoodDraft, "protein" | "carbs" | "fat">) => f.protein * 4 + f.carbs * 4 + f.fat * 9;

/** Foods that really can have no calories: drinks, and things sold for having none. */
export const canBeZero = (f: Pick<FoodDraft, "serving_unit" | "name">) =>
  f.serving_unit === "ml" || /\b(zero|diet|(?:sugar|calorie)[ -]?free|water|tea|coffee|salt|sweetener|stevia|gum|spices?|seasoning|vinegar|mustard)\b/i.test(f.name);

/** True when the label is our "per 100 g / 100 ml" fallback rather than a real serving. */
export const isPer100 = (f: Pick<FoodDraft, "serving_label">) => /^100 (g|ml)$/.test(f.serving_label.trim());

export function foodIssues(f: FoodDraft): FoodIssue[] {
  const issues: FoodIssue[] = [];
  const unit = f.serving_unit === "ml" ? "ml" : "g";
  if (isPer100(f)) {
    issues.push({
      kind: "no-serving",
      text: `This listing doesn't say how big a serving is, so its numbers are per 100 ${unit}. Enter how much you had${
        unit === "ml" ? " (a can is usually 355 ml, or 12 fl oz)" : ""
      }.`,
    });
  }
  const fromMacros = kcalFromMacros(f);
  if (f.source === "off" && f.kcal === 0 && fromMacros === 0 && !canBeZero(f)) {
    issues.push({ kind: "macros-missing", text: "This listing says 0 calories, protein, carbs and fat. Its numbers may have been left blank." });
  } else if (f.kcal >= 40 && fromMacros === 0) {
    issues.push({ kind: "macros-missing", text: "This listing has calories but no protein, carbs or fat, so your macros won't count it." });
  } else if (f.kcal > 0 && fromMacros > 0 && Math.abs(f.kcal - fromMacros) > Math.max(25, f.kcal * 0.35)) {
    issues.push({
      kind: "macros-mismatch",
      text: `The numbers on this listing don't add up: its protein, carbs and fat come to about ${Math.round(fromMacros)} kcal, not ${f.kcal}.`,
    });
  }
  return issues;
}

/** The food's Open Food Facts page, which has photos of its nutrition label. */
export const labelUrl = (f: Pick<FoodDraft, "barcode" | "source">) =>
  f.source === "off" && f.barcode ? `https://world.openfoodfacts.org/product/${encodeURIComponent(f.barcode)}` : null;

/** Plausible per 100 g: nothing edible beats pure fat at about 900 kcal. */
export const plausiblePer100 = (kcal: number) => kcal >= 0 && kcal <= 900;

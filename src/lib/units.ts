// Measuring foods by weight or by volume. A food knows how much one serving is, in
// grams or millilitres; every other unit converts from that. Weight and volume never
// convert into each other, because that would need each food's density.

export type BaseUnit = "g" | "ml";

/** How much one serving is, in its base unit. */
export type Measure = { amount: number; unit: BaseUnit };

/** "serving" plus the units a food can be measured in. */
export type UnitId = "serving" | "g" | "oz" | "lb" | "ml" | "floz" | "cup" | "tbsp" | "tsp" | "l";

type UnitDef = { id: UnitId | "gal" | "qt" | "pt"; label: string; base: BaseUnit; size: number; hidden?: boolean };

/** US customary volumes, which is what American labels use. */
const UNITS: UnitDef[] = [
  { id: "g", label: "g", base: "g", size: 1 },
  { id: "oz", label: "oz", base: "g", size: 28.3495 },
  { id: "lb", label: "lb", base: "g", size: 453.592 },
  { id: "ml", label: "ml", base: "ml", size: 1 },
  { id: "floz", label: "fl oz", base: "ml", size: 29.5735 },
  { id: "cup", label: "cups", base: "ml", size: 236.588 },
  { id: "tbsp", label: "tbsp", base: "ml", size: 14.7868 },
  { id: "tsp", label: "tsp", base: "ml", size: 4.92892 },
  { id: "l", label: "liters", base: "ml", size: 1000 },
  // Read from labels ("1/2 gallon") but not offered as a unit to log in.
  { id: "gal", label: "gal", base: "ml", size: 3785.41, hidden: true },
  { id: "qt", label: "qt", base: "ml", size: 946.353, hidden: true },
  { id: "pt", label: "pt", base: "ml", size: 473.176, hidden: true },
];

const byId = new Map(UNITS.map((u) => [u.id, u]));

/** The serving size itself is shown beside the picker, so "servings" stays short. */
export function unitLabel(id: UnitId): string {
  return id === "serving" ? "servings" : byId.get(id)!.label;
}

/** The units offered for a food: servings first, then every unit of its kind. */
export function unitsFor(measure: Measure | null): UnitId[] {
  if (!measure) return ["serving"];
  return ["serving", ...UNITS.filter((u) => u.base === measure.unit && !u.hidden).map((u) => u.id as UnitId)];
}

/** How many servings an amount in a unit comes to. */
export function toServings(amount: number, unit: UnitId, measure: Measure | null): number {
  if (unit === "serving" || !measure) return amount;
  const u = byId.get(unit)!;
  return (amount * u.size) / measure.amount;
}

/** The amount in a unit that makes the given number of servings. */
export function fromServings(servings: number, unit: UnitId, measure: Measure | null): number {
  if (unit === "serving" || !measure) return servings;
  const u = byId.get(unit)!;
  return (servings * measure.amount) / u.size;
}

/** "2 cups", "250 ml", "1.5 fl oz": an amount in a unit, for display. */
export function amountText(amount: number, unit: Exclude<UnitId, "serving">): string {
  const singular: Partial<Record<UnitId, string>> = { cup: "cup", l: "liter" };
  const word = amount === 1 && singular[unit] ? singular[unit]! : byId.get(unit)!.label;
  return `${roundAmount(amount)} ${word}`;
}

/** Tidy rounding for an amount shown in an input. */
export function roundAmount(n: number): string {
  if (!Number.isFinite(n)) return "";
  const places = n >= 100 ? 0 : n >= 10 ? 1 : 2;
  return String(Math.round(n * 10 ** places) / 10 ** places);
}

// Reading a measure out of label text such as "1 cup (240 ml)", "2 tbsp", "8 fl oz" or "30 g".
const LABEL_UNITS: [RegExp, UnitDef["id"]][] = [
  [/^(ml|millilit(?:er|re)s?)$/, "ml"],
  [/^(l|lit(?:er|re)s?)$/, "l"],
  [/^floz$/, "floz"],
  [/^(cups?|c)$/, "cup"],
  [/^(tbsps?|tablespoons?|tbs|tbl)$/, "tbsp"],
  [/^(tsps?|teaspoons?)$/, "tsp"],
  [/^(g|grams?|gr)$/, "g"],
  [/^(oz|ounces?)$/, "oz"],
  [/^(lbs?|pounds?)$/, "lb"],
  [/^(gal|gallons?)$/, "gal"],
  [/^(qts?|quarts?)$/, "qt"],
  [/^(pts?|pints?)$/, "pt"],
];

/** A comma before exactly three digits groups thousands ("1,360 g"); otherwise it is a decimal ("1,5 l"). */
const THOUSANDS = /^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/;

function parseNumber(s: string, unit: UnitDef["id"]): number | null {
  const t = s.trim();
  // Nobody labels a pack in thousands of these, so "1,500 l" is a litre and a half.
  const large = ["l", "gal", "qt", "pt", "lb"].includes(unit);
  if (!large && THOUSANDS.test(t)) return Number(t.replace(/,/g, ""));
  const frac = t.match(/^(\d+)\s+(\d+)\/(\d+)$/) ?? t.match(/^()(\d+)\/(\d+)$/);
  if (frac) return Number(frac[1] || 0) + Number(frac[2]) / Number(frac[3]);
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function measureFromLabel(label: string): Measure | null {
  // Two-word units become one word so the reader below sees them whole.
  const text = label.toLowerCase().replace(/fl\.?\s*oz\.?|fluid\s*ounces?/g, "floz");
  // A metric amount in brackets is the most exact: "1 cup (240 ml)".
  const candidates = [...text.matchAll(/([1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?(?!\d)|\d+(?:[.,]\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)\s*([a-z][a-z.\s]*?[a-z.]?)(?=$|[\s)(,;])/g)];
  let best: Measure | null = null;
  for (const m of candidates) {
    const word = m[2].trim();
    const hit = LABEL_UNITS.find(([re]) => re.test(word));
    const amount = hit ? parseNumber(m[1], hit[1]) : null;
    if (!amount || !hit) continue;
    const u = byId.get(hit[1])!;
    const measure: Measure = { amount: amount * u.size, unit: u.base };
    // Prefer grams or millilitres when the label gives both.
    if (u.id === "g" || u.id === "ml") return roundMeasure(measure);
    best ??= measure;
  }
  return best ? roundMeasure(best) : null;
}

const roundMeasure = (m: Measure): Measure => ({ amount: Math.round(m.amount * 10) / 10, unit: m.unit });

/** A food's serving measure: what was saved with it, or failing that, read from its label. */
export function measureOf(food: { serving_amount: number | null; serving_unit?: BaseUnit | null; serving_label: string }): Measure | null {
  if (food.serving_amount && food.serving_amount > 0) return { amount: Number(food.serving_amount), unit: food.serving_unit ?? "g" };
  return measureFromLabel(food.serving_label);
}

/** The unit a food is easiest to measure in by default: its base unit, or servings. */
export function defaultUnit(measure: Measure | null): UnitId {
  return measure ? measure.unit : "serving";
}

// Daily calorie and macro targets from body stats and a goal.
// These are standard estimates, not medical advice; the user can edit the result.

export type Sex = "male" | "female";
export type Activity = "sedentary" | "light" | "moderate" | "very";
export type Goal = "lose" | "maintain" | "gain";

export type GoalInput = {
  sex: Sex;
  age: number;
  heightIn: number;
  weightLb: number;
  goalWeightLb: number;
  activity: Activity;
  goal: Goal;
  /** Pounds per week. Ignored when maintaining. */
  rate: number;
};

export const ACTIVITY: { id: Activity; label: string; detail: string; factor: number }[] = [
  { id: "sedentary", label: "Mostly sitting", detail: "Desk job, little exercise", factor: 1.2 },
  { id: "light", label: "Lightly active", detail: "Training 1 to 3 days a week", factor: 1.375 },
  { id: "moderate", label: "Active", detail: "Training 3 to 5 days a week", factor: 1.55 },
  { id: "very", label: "Very active", detail: "Training 6 to 7 days, or a physical job", factor: 1.725 },
];

export const RATES: Record<Exclude<Goal, "maintain">, { value: number; label: string; detail: string }[]> = {
  lose: [
    { value: 0.5, label: "0.5 lb a week", detail: "Gentle" },
    { value: 1, label: "1 lb a week", detail: "Steady" },
    { value: 1.5, label: "1.5 lb a week", detail: "Fast" },
    { value: 2, label: "2 lb a week", detail: "Hardest to sustain" },
  ],
  gain: [
    { value: 0.25, label: "0.25 lb a week", detail: "Leanest" },
    { value: 0.5, label: "0.5 lb a week", detail: "Steady" },
    { value: 1, label: "1 lb a week", detail: "Fastest, more fat gain" },
  ],
};

const KCAL_PER_LB = 3500;
/** Common lower bounds for unsupervised dieting. */
const FLOOR: Record<Sex, number> = { male: 1500, female: 1200 };

export type GoalResult = {
  /** Calories burned at rest. */
  bmr: number;
  /** Calories burned in a normal day, including activity. */
  maintenance: number;
  /** Daily change from maintenance; negative when losing. */
  adjustment: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  /** True when the pace asked for would go under the safe minimum, so calories were held there. */
  floored: boolean;
  /** True when that safe minimum is about what they burn, or more, so no weight would come off. */
  cannotLose: boolean;
  /** Pace the final calorie target actually works out to, lb per week. */
  effectiveRate: number;
  /** Weeks to reach the desired weight at that pace, or null when it does not apply. */
  weeks: number | null;
};

/** A smaller daily deficit than this is lost in the noise of any estimate. */
const MIN_DEFICIT = 50;

export function calculateGoals(i: GoalInput): GoalResult {
  const kg = i.weightLb * 0.45359237;
  const cm = i.heightIn * 2.54;
  // Mifflin-St Jeor.
  const bmr = 10 * kg + 6.25 * cm - 5 * i.age + (i.sex === "male" ? 5 : -161);
  const factor = ACTIVITY.find((a) => a.id === i.activity)!.factor;
  const maintenance = bmr * factor;

  const perDay = i.goal === "maintain" ? 0 : (i.rate * KCAL_PER_LB) / 7;
  const wanted = maintenance + (i.goal === "lose" ? -perDay : i.goal === "gain" ? perDay : 0);
  const floor = FLOOR[i.sex];
  const floored = i.goal === "lose" && wanted < floor;
  const calories = Math.round((floored ? floor : wanted) / 10) * 10;
  const adjustment = calories - maintenance;
  // Someone small can burn less than the safe minimum. Eating at it would then not lose anything.
  const cannotLose = i.goal === "lose" && adjustment > -MIN_DEFICIT;
  const effectiveRate = cannotLose ? 0 : Math.abs(adjustment) * 7 / KCAL_PER_LB;

  // Protein per pound of body weight: higher when cutting to hold on to muscle, and
  // based on the target weight then so it is not inflated by weight still to lose.
  const proteinPerLb = i.goal === "lose" ? 1 : i.goal === "gain" ? 0.9 : 0.8;
  const proteinBase = i.goal === "lose" ? Math.min(i.weightLb, i.goalWeightLb || i.weightLb) : i.weightLb;
  let protein = Math.round((proteinBase * proteinPerLb) / 5) * 5;
  // Fat at a quarter of calories, carbs take the rest.
  let fat = Math.round((calories * 0.25) / 9 / 5) * 5;
  // On very low targets protein and fat must still leave room for some carbs.
  if (protein * 4 + fat * 9 > calories * 0.85) {
    protein = Math.round((calories * 0.4) / 4 / 5) * 5;
    fat = Math.round((calories * 0.3) / 9 / 5) * 5;
  }
  const carbs = Math.max(0, Math.round((calories - protein * 4 - fat * 9) / 4 / 5) * 5);

  const diff = Math.abs(i.weightLb - i.goalWeightLb);
  const rightDirection =
    (i.goal === "lose" && i.goalWeightLb < i.weightLb) || (i.goal === "gain" && i.goalWeightLb > i.weightLb);
  const weeks = rightDirection && effectiveRate > 0.05 ? Math.ceil(diff / effectiveRate) : null;

  return {
    bmr: Math.round(bmr),
    maintenance: Math.round(maintenance),
    adjustment: Math.round(adjustment),
    calories,
    protein,
    carbs,
    fat,
    floored,
    cannotLose,
    effectiveRate: Math.round(effectiveRate * 100) / 100,
    weeks,
  };
}

/**
 * Fiber and added-sugar targets that scale with calories: 14 g of fiber per 1,000 kcal,
 * and added sugar under 10% of calories (US dietary guidelines).
 */
export function fiberAndSugarFor(calories: number) {
  return {
    fiber: Math.round((calories / 1000) * 14),
    addedSugar: Math.floor((calories * 0.1) / 4),
  };
}

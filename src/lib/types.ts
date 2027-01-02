import type { Nutrients } from "./nutrients";

export type Meal = "breakfast" | "lunch" | "dinner" | "snack";
export const MEALS: { id: Meal; label: string }[] = [
  { id: "breakfast", label: "Breakfast" },
  { id: "lunch", label: "Lunch" },
  { id: "dinner", label: "Dinner" },
  { id: "snack", label: "Snacks" },
];

export type Profile = {
  id: string;
  calorie_goal: number;
  protein_goal: number;
  carb_goal: number;
  fat_goal: number;
  /** Grams of fiber to reach each day. */
  fiber_goal: number;
  /** Grams of added sugar to stay under each day. */
  added_sugar_goal: number;
  /** Null until the user has finished or skipped setup. */
  onboarded_at: string | null;
  sex: "male" | "female" | null;
  age: number | null;
  height_in: number | null;
  weight_lb: number | null;
  goal_weight_lb: number | null;
  activity: "sedentary" | "light" | "moderate" | "very" | null;
  goal: "lose" | "maintain" | "gain" | null;
  rate_lb_per_week: number | null;
};

export type Macros = { kcal: number; protein: number; carbs: number; fat: number };

export type Food = Macros & {
  id: string;
  barcode: string | null;
  name: string;
  brand: string | null;
  serving_label: string;
  /** How much one serving is, in `serving_unit`, when known. Lets the user log by weight or volume. */
  serving_amount: number | null;
  /** Grams for solids, millilitres for drinks and other liquids. */
  serving_unit: "g" | "ml";
  source: "custom" | "off";
  /** Fiber, sugars, sodium and the rest, per serving; only what the label lists. */
  nutrients: Nutrients;
};

/** A food that may not be saved yet (search result, scan, or new custom food). */
export type FoodDraft = Omit<Food, "id"> & {
  id?: string;
  /** From a listing, and not saved with the food: which macros it leaves out. */
  unlisted?: ("protein" | "carbs" | "fat")[];
  /** From a listing, and not saved with the food: whether it says there is alcohol in it. */
  alcohol?: boolean;
};

/** What of a food is saved. */
export const savedPart = (f: FoodDraft): Omit<FoodDraft, "unlisted" | "alcohol"> => {
  const row = { ...f };
  delete row.unlisted;
  delete row.alcohol;
  return row;
};

export type FoodEntry = Macros & {
  id: string;
  entry_date: string;
  meal: Meal;
  food_id: string | null;
  name: string;
  brand: string | null;
  serving_label: string;
  servings: number;
  /** The amount and unit it was logged in ("2" "cup"); null when logged in servings. */
  logged_amount: number | null;
  logged_unit: "g" | "oz" | "lb" | "ml" | "floz" | "cup" | "tbsp" | "tsp" | "l" | null;
  nutrients: Nutrients;
};

export type Exercise = { id: string; name: string };

export type RoutineDayExercise = {
  id: string;
  routine_day_id: string;
  exercise_id: string;
  position: number;
  target_sets: number;
  rep_min: number;
  rep_max: number | null;
  to_failure: boolean;
  exercises: Exercise;
};

export type RoutineDay = {
  id: string;
  routine_id: string;
  position: number;
  name: string;
  is_rest: boolean;
  routine_day_exercises: RoutineDayExercise[];
};

export type Routine = {
  id: string;
  name: string;
  is_active: boolean;
  /** When the split was last put into use; missed days are only counted from here. */
  schedule_from: string | null;
  /** Missed days are dealt with up to and including this date. */
  skips_through: string | null;
  /** The date the first day of the split falls on, if one was chosen, and when it was chosen. */
  starts_on: string | null;
  starts_on_set_at: string | null;
  routine_days: RoutineDay[];
};

export type WorkoutSession = {
  id: string;
  routine_day_id: string | null;
  day_name: string;
  session_date: string;
  started_at: string;
  completed_at: string | null;
};

/** A recent workout with just enough to tell whether anything was done in it. */
export type RecentSession = WorkoutSession & {
  set_logs: { id: string }[];
  session_exercise_status: { status: ExerciseStatus }[];
};

export type SetLog = {
  id: string;
  session_id: string;
  exercise_id: string;
  set_number: number;
  weight: number;
  reps: number;
};

export type LastSet = {
  exercise_id: string;
  session_id: string;
  session_date: string;
  day_name: string;
  set_number: number;
  weight: number;
  reps: number;
};

export type ExerciseStatus = "skipped" | "injury";

/** A workout with everything logged in it, as History shows it. */
export type HistorySession = WorkoutSession & {
  set_logs: { exercise_id: string; set_number: number; weight: number; reps: number; exercises: { name: string } }[];
  session_exercise_status: { exercise_id: string; status: ExerciseStatus; exercises: { name: string } }[];
};

/** One ingredient of a saved meal. Macros are per serving; `servings` is how much goes into the whole batch. */
export type MealItem = Macros & {
  id: string;
  name: string;
  brand: string | null;
  serving_label: string;
  serving_amount: number | null;
  serving_unit: "g" | "ml";
  servings: number;
  position: number;
  nutrients: Nutrients;
};

/** A saved combination of foods, such as a recipe or a meal-prep batch. */
export type SavedMeal = {
  id: string;
  name: string;
  servings_made: number;
  meal_items: MealItem[];
};

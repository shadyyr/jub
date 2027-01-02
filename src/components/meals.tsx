"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, X } from "lucide-react";
import { useRef, useState } from "react";
import { NewFoodForm, ScanTab, SearchTab } from "@/components/food-pickers";
import { MoreNutrients, NutrientAmount } from "@/components/nutrients";
import { Button, ErrorNote, Field, NotLoaded, Panel, Segmented, inputClass } from "@/components/ui";
import { num, numberChars, typedNumber } from "@/lib/format";
import { useSavedMeals } from "@/lib/hooks";
import { scaleNutrients, sumNutrients } from "@/lib/nutrients";
import { supabase, unwrap } from "@/lib/supabase";
import { savedPart, type FoodDraft, type Macros, type MealItem, type SavedMeal } from "@/lib/types";
import {
  amountServings,
  amountShown,
  defaultUnit,
  exact,
  measureOf,
  roundAmount,
  switchUnit,
  typeAmount,
  unitLabel,
  unitsFor,
  type Amount,
  type UnitId,
} from "@/lib/units";

const ZERO: Macros = { kcal: 0, protein: 0, carbs: 0, fat: 0 };

function totals(items: Pick<MealItem, keyof Macros | "servings">[]): Macros {
  return items.reduce(
    (t, i) => ({
      kcal: t.kcal + i.kcal * i.servings,
      protein: t.protein + i.protein * i.servings,
      carbs: t.carbs + i.carbs * i.servings,
      fat: t.fat + i.fat * i.servings,
    }),
    ZERO,
  );
}

/** One serving of a meal, in the same shape as a food, so it logs the same way. */
export function mealAsFood(meal: SavedMeal): FoodDraft {
  const t = totals(meal.meal_items);
  const n = meal.servings_made;
  // A serving has a weight (or volume) only if every ingredient is measured the same way.
  const measures = meal.meal_items.map((i) => measureOf(i));
  const unit = measures[0]?.unit;
  const sameKind = measures.length > 0 && measures.every((m) => m && m.unit === unit);
  const amount = sameKind ? meal.meal_items.reduce((t, i, k) => t + measures[k]!.amount * i.servings, 0) / n : null;
  return {
    barcode: null,
    name: meal.name,
    brand: "Meal",
    serving_label: amount ? `1 serving (${roundAmount(amount)} ${unit})` : "1 serving",
    serving_amount: amount ? exact(amount) : null,
    serving_unit: unit ?? "g",
    // Not rounded: a batch split into 1,400 one-gram servings would lose a third of its calories.
    kcal: exact(t.kcal / n),
    protein: exact(t.protein / n),
    carbs: exact(t.carbs / n),
    fat: exact(t.fat / n),
    source: "custom",
    // What the ingredients list, added up. `mealMissing` says where that may fall short.
    nutrients: Object.fromEntries(Object.entries(sumNutrients(meal.meal_items).total).map(([k, v]) => [k, exact(v / n)])),
  };
}

/** Per nutrient, how many ingredients don't list it. */
export const mealMissing = (meal: SavedMeal) => sumNutrients(meal.meal_items).missing;

/** Fiber and added sugar under a meal's name. Said in one go when nothing in it lists either. */
function MealNutrients({ meal, one }: { meal: SavedMeal; one: FoodDraft }) {
  const { fiber, added_sugar } = one.nutrients;
  const missing = mealMissing(meal);
  return (
    <span className="num mt-0.5 flex flex-wrap gap-x-3 text-xs text-ink-3">
      {fiber == null && added_sugar == null ? (
        <span>Fiber and added sugar not listed</span>
      ) : (
        <>
          <span>
            Fiber <NutrientAmount value={fiber} missing={missing.fiber} unit="g" />
          </span>
          <span>
            Added sugar <NutrientAmount value={added_sugar} missing={missing.added_sugar} unit="g" />
          </span>
        </>
      )}
    </span>
  );
}

/** Whether a meal shows a "*" in the list. */
const isPartial = (meal: SavedMeal) => {
  const { total, missing } = sumNutrients(meal.meal_items);
  return (["fiber", "added_sugar"] as const).some((k) => total[k] != null && missing[k]);
};

export function MealsTab({
  onLog,
  onBuild,
}: {
  onLog: (meal: SavedMeal, oneServing: FoodDraft) => void;
  onBuild: (meal: SavedMeal | "new") => void;
}) {
  const meals = useSavedMeals();

  return (
    <div className="space-y-4">
      <ErrorNote error={meals.data ? meals.error : null} retry={() => meals.refetch()} />
      {meals.data === undefined ? (
        <NotLoaded queries={[meals]} rows={3} />
      ) : meals.data.length ? (
        <Panel>
          <ul className="divide-y divide-line">
            {meals.data.map((meal) => {
              const one = mealAsFood(meal);
              return (
                <li key={meal.id} className="flex items-stretch">
                  <button
                    type="button"
                    onClick={() => onLog(meal, one)}
                    className="flex min-h-16 min-w-0 flex-1 items-center gap-3 py-2.5 pr-2 pl-4 text-left transition-colors duration-150 hover:bg-surface-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{meal.name}</span>
                      <span className="num block truncate text-sm text-ink-2">
                        Makes {num(meal.servings_made, 2)} · {meal.meal_items.length}{" "}
                        {meal.meal_items.length === 1 ? "ingredient" : "ingredients"}
                      </span>
                      {meal.meal_items.length ? <MealNutrients meal={meal} one={one} /> : null}
                    </span>
                    <span className="num text-right">
                      <span className="block font-semibold">{Math.round(one.kcal)}</span>
                      <span className="block text-xs text-ink-2">kcal a serving</span>
                    </span>
                  </button>
                  <div className="flex items-center pr-2">
                    <Button variant="quiet" size="icon-sm" aria-label={`Edit ${meal.name}`} onClick={() => onBuild(meal)}>
                      <Pencil size={16} aria-hidden />
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : (
        <div className="rounded-lg bg-surface p-5">
          <p className="font-bold">Save what you cook often</p>
          <p className="mt-1 text-ink-2">
            Add the ingredients of a recipe or a meal-prep batch and how many servings it makes. After that, logging a
            serving is one tap.
          </p>
        </div>
      )}
      {meals.data?.some(isPartial) ? (
        <p className="px-4 text-xs text-ink-3">* Not every ingredient lists this, so the real amount may be higher.</p>
      ) : null}
      <Button variant={meals.data?.length ? "secondary" : "primary"} className="w-full" onClick={() => onBuild("new")}>
        <Plus size={18} aria-hidden />
        New meal
      </Button>
    </div>
  );
}

type Row = Omit<MealItem, "servings" | "position"> & { amount: Amount };

const rowServings = (r: Row) => amountServings(r.amount, measureOf(r));

const toRow = ({ servings, ...i }: Omit<MealItem, "position">): Row => {
  // Weigh it (or measure its volume) when the food says how big a serving is; otherwise count servings.
  return { ...i, amount: { unit: defaultUnit(measureOf(i)), servings: Number(servings) } };
};

export function MealBuilder({ meal, onDone }: { meal: SavedMeal | null; onDone: () => void }) {
  const qc = useQueryClient();
  // Chosen before saving, so trying again after a lost reply doesn't make a second meal.
  const [id] = useState(() => meal?.id ?? crypto.randomUUID());
  const [name, setName] = useState(meal?.name ?? "");
  // Null until typed in, so a saved meal keeps the exact number.
  const [makesText, setMakes] = useState<string | null>(meal ? null : "1");
  const makes = makesText ?? num(meal!.servings_made, 2);
  const [rows, setRows] = useState<Row[]>(() => (meal?.meal_items ?? []).map(toRow));
  const [adding, setAdding] = useState(!meal);
  const [picker, setPicker] = useState<"search" | "scan" | "new">("search");
  const [barcode, setBarcode] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const makesN = makesText == null ? Number(meal!.servings_made) : typedNumber(makesText);
  const makesOk = Number.isFinite(makesN) && makesN > 0;
  const amountsOk = rows.every((r) => rowServings(r) > 0);
  const valid = name.trim() !== "" && makesOk && rows.length > 0 && amountsOk;

  const batch = totals(rows.map((r) => ({ ...r, servings: rowServings(r) })));
  const per = makesOk ? { kcal: batch.kcal / makesN, protein: batch.protein / makesN, carbs: batch.carbs / makesN, fat: batch.fat / makesN } : ZERO;

  const add = (f: FoodDraft) => {
    setRows((old) => [
      ...old,
      toRow({
        id: crypto.randomUUID(),
        name: f.name,
        brand: f.brand,
        serving_label: f.serving_label,
        serving_amount: f.serving_amount,
        serving_unit: f.serving_unit,
        servings: 1,
        kcal: f.kcal,
        protein: f.protein,
        carbs: f.carbs,
        fat: f.fat,
        nutrients: f.nutrients ?? {},
      }),
    ]);
    setAdding(false);
    setBarcode(null);
  };
  /** A food made from a label keeps its barcode, so scanning it again finds it. */
  const keep = useMutation({
    mutationFn: async ({ food, id }: { food: FoodDraft; id: string }) =>
      unwrap(await supabase.from("foods").upsert({ ...savedPart(food), id }, { onConflict: "id" }).select("id")),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["foods"] }),
  });
  const create = (f: FoodDraft, foodId: string) => {
    if (f.barcode) keep.mutate({ food: f, id: foodId });
    add(f);
  };
  const edit = (id: string, patch: Partial<Row>) => setRows((old) => old.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  // Everything a save here has tried to write, by ingredient id or field, as one that failed may have got that far.
  const sent = useRef(new Set<string>());
  const save = useMutation({
    meta: { failed: `Your meal ${name.trim()} wasn't saved.` },
    mutationFn: async () => {
      // The meal may have been changed on another device since it was opened here, so only what was
      // changed on this screen is written, and the rest is left as it is now.
      const now = meal
        ? (unwrap(await supabase.from("meals").select("id,meal_items(id,position)").eq("id", id).retry(false).maybeSingle()) as {
            meal_items: { id: string; position: number }[];
          } | null)
        : null;
      if (makesText != null) sent.current.add("makes");
      if (name.trim() !== meal?.name) sent.current.add("name");
      const makesChanged = sent.current.has("makes");
      const renamed = sent.current.has("name");
      if (!now) {
        unwrap(await supabase.from("meals").upsert({ id, name: name.trim(), servings_made: makesN }, { onConflict: "id" }).select("id"));
      } else if (makesChanged || renamed) {
        unwrap(
          await supabase
            .from("meals")
            .update({ ...(renamed ? { name: name.trim() } : {}), ...(makesChanged ? { servings_made: makesN } : {}) })
            .eq("id", id)
            .select("id"),
        );
      }
      const before = new Map((meal?.meal_items ?? []).map((i) => [i.id, rowServings(toRow(i))]));
      const last = Math.max(-1, ...(now?.meal_items ?? []).map((i) => i.position));
      const written = rows
        .map((r, i) => ({ r, position: now ? (now.meal_items.find((x) => x.id === r.id)?.position ?? last + 1 + i) : i }))
        // One sent before is sent again, even if put back since: the try that seemed to fail may have got through.
        .filter(({ r }) => !now || sent.current.has(r.id) || before.get(r.id) !== rowServings(r));
      // Ingredients are changed in place, in one go, and only then are removed ones deleted. If the
      // connection drops at any point, the meal still has its ingredients and saving again finishes it.
      if (written.length) {
        written.forEach(({ r }) => sent.current.add(r.id));
        unwrap(
          await supabase
            .from("meal_items")
            .upsert(
              written.map(({ r, position }) => ({
                id: r.id,
                meal_id: id,
                position,
                name: r.name,
                brand: r.brand,
                serving_label: r.serving_label,
                serving_amount: r.serving_amount,
                serving_unit: r.serving_unit,
                servings: rowServings(r),
                kcal: r.kcal,
                protein: r.protein,
                carbs: r.carbs,
                fat: r.fat,
                nutrients: r.nutrients ?? {},
              })),
              { onConflict: "id" },
            )
            .select("id"),
        );
      }
      const gone = [...before.keys(), ...sent.current].filter((x) => x !== "makes" && x !== "name").filter((x) => !rows.some((r) => r.id === x));
      if (gone.length) unwrap(await supabase.from("meal_items").delete().in("id", gone).select("id"));
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["meals"] });
      onDone();
    },
    onError: async () => {
      // A new meal that got no further than its name is not worth keeping. Saving again makes it afresh.
      if (!meal) await supabase.from("meals").delete().eq("id", id);
      qc.invalidateQueries({ queryKey: ["meals"] });
    },
  });

  const remove = useMutation({
    mutationFn: async () => unwrap(await supabase.from("meals").delete().eq("id", meal!.id).select("id")),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["meals"] });
      onDone();
    },
  });

  if (adding) {
    return (
      <div className="anim-in">
        <div className="mb-4 flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Add an ingredient</h2>
          {rows.length > 0 || meal ? (
            <Button
              size="sm"
              onClick={() => {
                setAdding(false);
                setBarcode(null);
              }}
            >
              Cancel
            </Button>
          ) : (
            <Button size="sm" onClick={onDone}>
              Cancel
            </Button>
          )}
        </div>
        <Segmented
          label="Find the ingredient by"
          value={picker}
          onChange={(next) => {
            // A barcode belongs to the food it was scanned for, not whatever is added next.
            if (next !== picker) setBarcode(null);
            setPicker(next);
          }}
          options={[
            { value: "search", label: "Search" },
            { value: "scan", label: "Scan" },
            { value: "new", label: "New food" },
          ]}
        />
        <div key={picker} className="anim-in mt-5">
          {picker === "search" ? <SearchTab onPick={add} /> : null}
          {picker === "scan" ? (
            <ScanTab
              onPick={add}
              onUnknown={(code) => {
                setBarcode(code);
                setPicker("new");
              }}
            />
          ) : null}
          {picker === "new" ? <NewFoodForm barcode={barcode} onDropBarcode={() => setBarcode(null)} onCreate={create} /> : null}
        </div>
      </div>
    );
  }

  return (
    <form
      className="anim-in space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="grid grid-cols-[1fr_7rem] gap-3">
        <Field label="Meal name">
          <input className={inputClass} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} placeholder="Chicken and rice" />
        </Field>
        <Field label="Servings it makes">
          <input
            className={`${inputClass} num`}
            inputMode="decimal"
            value={makes}
            onChange={(e) => setMakes(numberChars(e.target.value))}
            aria-invalid={!makesOk}
          />
        </Field>
      </div>

      {keep.error ? (
        <ErrorNote error={new Error("The barcode couldn't be saved with that food, so scanning it won't find it yet.")} retry={() => keep.variables && keep.mutate(keep.variables)} />
      ) : null}

      <section aria-labelledby="ingredients">
        <h2 id="ingredients" className="mb-2 text-lg font-bold">
          Ingredients
        </h2>
        {rows.length ? (
          <Panel>
            <ul className="divide-y divide-line">
              {rows.map((r) => {
                const s = rowServings(r);
                return (
                  <li key={r.id} className="py-3 pr-1.5 pl-4">
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{r.name}</span>
                        <span className="num block truncate text-sm text-ink-2">
                          {[r.brand, `${Math.round(r.kcal * s)} kcal`].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <Button variant="quiet" size="icon-sm" aria-label={`Remove ${r.name}`} onClick={() => setRows(rows.filter((x) => x.id !== r.id))}>
                        <X size={16} aria-hidden />
                      </Button>
                    </div>
                    <div className="mt-2 flex items-center gap-2 pr-2.5">
                      <span className="w-24 shrink-0">
                        <input
                          className={`${inputClass} num h-11 font-semibold`}
                          inputMode="decimal"
                          aria-label={`Amount of ${r.name}`}
                          aria-invalid={s <= 0}
                          value={amountShown(r.amount, measureOf(r))}
                          onChange={(e) => edit(r.id, { amount: typeAmount(r.amount, numberChars(e.target.value)) })}
                        />
                      </span>
                      {measureOf(r) ? (
                        <select
                          className={`${inputClass} h-11 min-w-0 flex-1`}
                          aria-label={`Unit for ${r.name}`}
                          value={r.amount.unit}
                          onChange={(e) => edit(r.id, { amount: switchUnit(r.amount, e.target.value as UnitId, measureOf(r)) })}
                        >
                          {unitsFor(measureOf(r)).map((u) => (
                            <option key={u} value={u}>
                              {unitLabel(u)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-sm text-ink-2">× {r.serving_label}</span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
        ) : (
          <p className="rounded-lg bg-surface p-5 text-ink-2">No ingredients yet.</p>
        )}
        <Button className="mt-3 w-full" onClick={() => setAdding(true)}>
          <Plus size={18} aria-hidden />
          Add ingredient
        </Button>
      </section>

      <section aria-labelledby="per-serving">
        <h2 id="per-serving" className="mb-2 text-lg font-bold">
          One serving
        </h2>
        <dl className="grid grid-cols-4 divide-x divide-line rounded-lg bg-surface">
          {(
            [
              ["Calories", Math.round(per.kcal), ""],
              ["Protein", num(per.protein), "g"],
              ["Carbs", num(per.carbs), "g"],
              ["Fat", num(per.fat), "g"],
            ] as const
          ).map(([label, value, suffix]) => (
            <div key={label} className="px-3 py-3">
              <dd className="tally text-2xl">
                {value}
                <span className="text-base font-normal text-ink-2">{suffix}</span>
              </dd>
              <dt className="mt-1 text-xs font-medium text-ink-2">{label}</dt>
            </div>
          ))}
        </dl>
        {(() => {
          const sums = sumNutrients(rows.map((r) => ({ nutrients: r.nutrients, servings: rowServings(r) })));
          return (
            <MoreNutrients
              values={scaleNutrients(sums.total, makesOk ? 1 / makesN : 0)}
              missing={sums.missing}
              pinned={["fiber", "added_sugar"]}
              empty="None of these ingredients list nutrients beyond calories, protein, carbs and fat."
              className="mt-3 rounded-lg bg-surface px-4 py-3"
            />
          );
        })()}
        <p className="num mt-2 text-sm text-ink-2">
          The whole batch is {Math.round(batch.kcal).toLocaleString()} kcal, split into {makesOk ? num(makesN, 2) : "?"}.
        </p>
      </section>

      <ErrorNote error={save.error ?? remove.error} />

      <div className="flex gap-2">
        <Button onClick={onDone} disabled={save.isPending}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" className="flex-1" disabled={!valid || save.isPending}>
          {save.isPending ? "Saving…" : "Save meal"}
        </Button>
      </div>

      {meal ? (
        <div className="border-t border-line pt-5">
          {confirmDelete ? (
            <div className="anim-in flex flex-wrap items-center gap-2">
              <span className="text-sm text-ink-2">Delete “{meal.name}”? Days you already logged it keep their entries.</span>
              <Button variant="danger" size="sm" className="bg-bad-soft" disabled={remove.isPending} onClick={() => remove.mutate()}>
                Yes, delete
              </Button>
              <Button size="sm" onClick={() => setConfirmDelete(false)}>
                Keep
              </Button>
            </div>
          ) : (
            <Button variant="danger" size="sm" className="bg-bad-soft" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={15} aria-hidden />
              Delete this meal
            </Button>
          )}
        </div>
      ) : null}
    </form>
  );
}

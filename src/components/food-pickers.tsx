"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, ScanBarcode, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LargeNote, Note, WeightNote, isLarge, looksLikeWeight } from "@/components/food-notes";
import { MoreNutrients } from "@/components/nutrients";
import { Scanner } from "@/components/scanner";
import { Button, ErrorNote, Field, NotLoaded, Panel, inputClass } from "@/components/ui";
import { barcodeForms, canonicalBarcode } from "@/lib/barcode";
import { num, numberChars, shortDate, typedNumber, ymd } from "@/lib/format";
import { foodIssues, isPer100, labelUrl } from "@/lib/food-checks";
import { words, wordsFound } from "@/lib/food-words";
import { NUTRIENTS, asEdited, cleanNutrients, scaleNutrients, sumNutrients, type NutrientKey, type Nutrients, withPartial } from "@/lib/nutrients";
import { FOODS_AT_HAND, useEntries, useMyFoods, useProfile } from "@/lib/hooks";
import { supabase, unwrap } from "@/lib/supabase";
import { MEALS, savedPart, type Food, type FoodDraft, type Macros, type Meal } from "@/lib/types";
import {
  amountServings,
  amountShown,
  measureFromLabel,
  measureOf,
  roundAmount,
  switchUnit,
  typeAmount,
  unitLabel,
  unitsFor,
  type Amount,
  type UnitId,
} from "@/lib/units";

async function api<T>(query: string): Promise<T> {
  const { data } = await supabase.auth.getSession();
  const res = await fetch(`/api/food?${query}`, { headers: { Authorization: `Bearer ${data.session?.access_token ?? ""}` } });
  // A server that gave up answers with a page of its own rather than ours.
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new Error(json?.error ?? "Food search isn't answering right now. Try again, or add the food by hand.");
  return json as T;
}

export function FoodList({ foods, onPick }: { foods: FoodDraft[]; onPick: (f: FoodDraft) => void }) {
  return (
    <Panel>
      <ul className="divide-y divide-line">
        {foods.map((f, i) => (
          <li key={f.id ?? `${f.barcode}-${i}`}>
            <button
              type="button"
              onClick={() => onPick(f)}
              className="flex min-h-16 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-surface-2"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{f.name}</span>
                <span className="block truncate text-sm text-ink-2">
                  {[f.brand, f.serving_label].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="num text-right">
                <span className="block font-semibold">{Math.round(f.kcal)}</span>
                <span className="block text-xs text-ink-2">kcal</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * Swaps a search result for the copy already in the user's foods, so numbers they
 * corrected stay corrected. Skipped when the serving differs, as the numbers would too.
 */
function preferSaved(found: FoodDraft, mine: Food[]): FoodDraft {
  const code = found.barcode ? canonicalBarcode(found.barcode) : null;
  const saved = code ? mine.find((f) => f.barcode && canonicalBarcode(f.barcode) === code) : undefined;
  if (!saved || saved.serving_label !== found.serving_label) return found;
  // Copies saved before nutrients were tracked have none; the listing may. None left after an edit means none.
  return Object.keys(saved.nutrients ?? {}).length ? saved : { ...saved, nutrients: found.nutrients };
}

/**
 * The most recent foods are always at hand. Someone with more than that gets the rest once they look
 * for something, so that an old food is found by the same rules and keeps its corrected numbers.
 */
function useAllFoods(mine: Food[] | undefined, looking: boolean) {
  const rest = useQuery({
    queryKey: ["foods", "all"],
    enabled: looking && (mine?.length ?? 0) >= FOODS_AT_HAND,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const all: Food[] = [];
      // The database sends 1,000 at most at a time.
      for (;;) {
        const page = unwrap(
          await supabase.from("foods").select("*").order("last_used_at", { ascending: false }).order("id").range(all.length, all.length + 999),
        ) as Food[];
        all.push(...page);
        if (page.length < 1000) return all;
      }
    },
  }).data;
  return [...new Map([...(mine ?? []), ...(rest ?? [])].map((f) => [f.id, f])).values()];
}

export function SearchTab({ onPick }: { onPick: (f: FoodDraft) => void }) {
  const mine = useMyFoods();
  const [text, setText] = useState("");
  const [submitted, setSubmitted] = useState("");

  const remote = useQuery({
    queryKey: ["off-search", submitted],
    enabled: submitted.length >= 2,
    staleTime: 10 * 60_000,
    queryFn: async () => (await api<{ foods: FoodDraft[] }>(`q=${encodeURIComponent(submitted)}`)).foods,
  });

  const needle = text.trim().toLowerCase();
  const wanted = words(needle);
  const all = useAllFoods(mine.data, needle !== "" || submitted !== "");
  const myMatches = all.filter((f) => {
    if (!needle || f.name.toLowerCase().includes(needle) || f.brand?.toLowerCase().includes(needle)) return true;
    const has = words(`${f.name} ${f.brand ?? ""}`);
    return wanted.length > 0 && wordsFound(has, wanted).length === wanted.length;
  });

  return (
    <div className="space-y-6">
      <form
        role="search"
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(text.trim());
        }}
      >
        <input
          className={inputClass}
          type="search"
          enterKeyHint="search"
          placeholder="Chicken breast, oats, a brand…"
          aria-label="Search foods"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" variant="primary" disabled={text.trim().length < 2} aria-label="Search the food database">
          <Search size={18} aria-hidden />
          <span className="hidden sm:inline">Search</span>
        </Button>
      </form>

      {submitted ? (
        <section aria-live="polite">
          <h2 className="mb-2 text-lg font-bold">Results for “{submitted}”</h2>
          {remote.data === undefined ? (
            <NotLoaded queries={[remote]} />
          ) : remote.data.length ? (
            <FoodList foods={remote.data.map((f) => preferSaved(f, all))} onPick={onPick} />
          ) : (
            <p className="text-ink-2">No matches with nutrition data. Try fewer words, or add it under New food.</p>
          )}
        </section>
      ) : null}

      <section>
        <h2 className="mb-2 text-lg font-bold">{needle ? "From your foods" : "Your recent foods"}</h2>
        {mine.data === undefined ? (
          <NotLoaded queries={[mine]} rows={3} />
        ) : myMatches.length ? (
          <FoodList foods={myMatches.slice(0, 30)} onPick={onPick} />
        ) : (
          <p className="text-ink-2">
            {needle
              ? "Nothing saved matches. Press Search to look it up."
              : "Foods you log are saved here, so the second time is one tap."}
          </p>
        )}
      </section>
    </div>
  );
}

export function ScanTab({ onPick, onUnknown }: { onPick: (f: FoodDraft) => void; onUnknown: (code: string) => void }) {
  const [manual, setManual] = useState("");
  const [scanKey, setScanKey] = useState(0);

  const lookup = useMutation({
    mutationFn: async (code: string): Promise<{ code: string; food: FoodDraft | null }> => {
      // A food you have logged before wins: your edits and no network lookup.
      const saved = unwrap(
        await supabase.from("foods").select("*").in("barcode", barcodeForms(code)).order("last_used_at", { ascending: false }).limit(1).retry(false),
      ) as Food[];
      if (saved[0]) return { code, food: saved[0] };
      return { code, food: (await api<{ food: FoodDraft | null }>(`barcode=${code}`)).food };
    },
  });
  // Tied to this call, so an answer that arrives after the user has moved on is dropped.
  const look = (code: string) =>
    lookup.mutate(code, {
      onSuccess: ({ food }) => {
        if (food) onPick(food);
      },
    });

  const unknown = lookup.data && !lookup.data.food ? lookup.data.code : null;

  return (
    <div className="space-y-4">
      {lookup.isPending ? (
        <div className="flex aspect-[4/3] items-center justify-center rounded-lg bg-surface text-ink-2">
          Looking up {lookup.variables}…
        </div>
      ) : unknown || lookup.error ? null : (
        <Scanner key={scanKey} onDetected={look} />
      )}

      {unknown ? (
        <div className="rounded-lg bg-surface p-5">
          <p className="font-medium">
            No nutrition data for <span className="num">{unknown}</span>
          </p>
          <p className="mt-1 text-sm text-ink-2">Enter it from the label once and the barcode will work from then on.</p>
          <div className="mt-3 flex gap-2">
            <Button variant="primary" onClick={() => onUnknown(unknown)}>
              Enter the label
            </Button>
            <Button
              onClick={() => {
                lookup.reset();
                setScanKey((k) => k + 1);
              }}
            >
              Scan again
            </Button>
          </div>
        </div>
      ) : null}

      {lookup.error ? (
        <ErrorNote
          error={lookup.error}
          retry={() => {
            lookup.reset();
            setScanKey((k) => k + 1);
          }}
        />
      ) : null}

      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          look(manual.trim());
        }}
      >
        <Field label="Or type the barcode number" className="flex-1">
          <input
            className={`${inputClass} num`}
            inputMode="numeric"
            pattern="\d{6,14}"
            placeholder="0 12345 67890 5"
            value={manual}
            onChange={(e) => setManual(e.target.value.replace(/\D/g, ""))}
          />
        </Field>
        <Button type="submit" disabled={!/^\d{6,14}$/.test(manual) || lookup.isPending}>
          <ScanBarcode size={18} aria-hidden />
          Look up
        </Button>
      </form>
    </div>
  );
}

type MacroKey = keyof Macros;
type NutrientText = Partial<Record<NutrientKey, string>>;

const orZero = (s: string) => (s.trim() === "" ? 0 : typedNumber(s));
const isAmount = (s: string) => Number.isFinite(orZero(s)) && orZero(s) >= 0;

/** Blank means "not on the label", which is different from zero, so blanks are left out. */
const typedNutrients = (t: NutrientText) =>
  Object.fromEntries(
    Object.entries(t)
      .filter(([, x]) => x.trim() !== "")
      .map(([k, x]) => [k, typedNumber(x)]),
  ) as Nutrients;

function MacroInputs({
  legend,
  values,
  onChange,
}: {
  legend: string;
  values: Record<MacroKey, string>;
  onChange: (key: MacroKey, value: string) => void;
}) {
  return (
    <fieldset>
      <legend className="[overflow-wrap:anywhere] mb-1.5 text-sm font-medium text-ink-2">{legend}</legend>
      <div className="grid grid-cols-4 gap-2">
        {(
          [
            ["kcal", "Calories"],
            ["protein", "Protein g"],
            ["carbs", "Carbs g"],
            ["fat", "Fat g"],
          ] as const
        ).map(([k, label]) => (
          <label key={k}>
            <input
              className={`${inputClass} num`}
              inputMode="decimal"
              required={k === "kcal"}
              value={values[k]}
              onChange={(e) => onChange(k, numberChars(e.target.value))}
              aria-label={label}
            />
            <span className="mt-1 block text-xs text-ink-2">{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function NutrientInputs({ values, onChange }: { values: NutrientText; onChange: (v: NutrientText) => void }) {
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-2">
      {NUTRIENTS.map((d) => (
        <label key={d.key}>
          <span className="mb-1 block text-xs text-ink-2">
            {d.label}, {d.unit}
          </span>
          <input
            className={`${inputClass} num`}
            inputMode="decimal"
            value={values[d.key] ?? ""}
            onChange={(e) => onChange({ ...values, [d.key]: numberChars(e.target.value) })}
          />
        </label>
      ))}
    </div>
  );
}

/** Fills in or corrects what a listing says, from the package. Figures are for one serving. */
function EditNutrition({
  food,
  onSave,
  onCancel,
}: {
  food: FoodDraft;
  onSave: (v: Macros & { nutrients: Nutrients }) => void;
  onCancel: () => void;
}) {
  const [macros, setMacros] = useState<Record<MacroKey, string>>({
    kcal: String(food.kcal),
    protein: String(food.protein),
    carbs: String(food.carbs),
    fat: String(food.fat),
  });
  const [extra, setExtra] = useState<NutrientText>(
    () => Object.fromEntries(Object.entries(cleanNutrients(food.nutrients)).map(([k, x]) => [k, String(x)])) as NutrientText,
  );
  const numbersOk = [...Object.values(macros), ...Object.values(extra)].every(isAmount);
  const nutrients = numbersOk ? typedNutrients(extra) : {};
  const sugarsOk = nutrients.added_sugar == null || nutrients.sugar == null || nutrients.added_sugar <= nutrients.sugar;
  const valid = numbersOk && sugarsOk && macros.kcal.trim() !== "";

  return (
    <form
      className="anim-in space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onSave({
          kcal: orZero(macros.kcal),
          protein: orZero(macros.protein),
          carbs: orZero(macros.carbs),
          fat: orZero(macros.fat),
          nutrients: asEdited(nutrients),
        });
      }}
    >
      <div>
        <h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{food.name}</h2>
        <p className="text-ink-2">Copy these from the package. Leave blank anything it doesn&apos;t list.</p>
      </div>
      <MacroInputs
        legend={isPer100(food) ? `Per ${food.serving_label}` : `For 1 serving, ${food.serving_label}`}
        values={macros}
        onChange={(k, x) => setMacros({ ...macros, [k]: x })}
      />
      <NutrientInputs values={extra} onChange={setExtra} />
      {!numbersOk ? <p className="text-sm text-bad">Use plain numbers, zero or more.</p> : null}
      {!sugarsOk ? (
        <p className="text-sm text-bad">Added sugars are part of total sugars, so they can&apos;t be higher than the total.</p>
      ) : null}
      <div className="flex gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!valid} className="flex-1">
          Use these numbers
        </Button>
      </div>
    </form>
  );
}

export function NewFoodForm({
  barcode,
  onDropBarcode,
  onCreate,
}: {
  barcode: string | null;
  onDropBarcode: () => void;
  /** `id` is the id to save it under, the same one however often the form is come back to. */
  onCreate: (f: FoodDraft, id: string) => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [v, setV] = useState({ name: "", brand: "", serving: "1 serving", amount: "", kcal: "", protein: "", carbs: "", fat: "" });
  const [unit, setUnit] = useState<"g" | "ml">("g");
  const [extra, setExtra] = useState<NutrientText>({});
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  const n = orZero;
  const numbersOk = [v.kcal, v.protein, v.carbs, v.fat, v.amount, ...Object.values(extra)].every(isAmount);
  // Left blank, the amount is read from the serving size when it names one ("1 cup", "250 ml").
  const fromLabel = measureFromLabel(v.serving);
  const valid = v.name.trim() !== "" && v.kcal.trim() !== "" && numbersOk;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        const typed = n(v.amount) > 0 ? { amount: n(v.amount), unit } : fromLabel;
        onCreate({
          barcode: barcode && canonicalBarcode(barcode),
          name: v.name.trim(),
          brand: v.brand.trim() || null,
          serving_label: v.serving.trim() || "1 serving",
          serving_amount: typed?.amount ?? null,
          serving_unit: typed?.unit ?? unit,
          kcal: n(v.kcal),
          protein: n(v.protein),
          carbs: n(v.carbs),
          fat: n(v.fat),
          source: "custom",
          nutrients: typedNutrients(extra),
        }, id);
      }}
    >
      {barcode ? (
        <p className="text-sm text-ink-2">
          Saving for barcode <span className="num font-medium text-ink">{barcode}</span>.{" "}
          <button type="button" className="font-semibold text-ink underline underline-offset-2" onClick={onDropBarcode}>
            Remove barcode
          </button>
        </p>
      ) : null}
      <Field label="Name">
        <input className={inputClass} required maxLength={200} value={v.name} onChange={set("name")} />
      </Field>
      <Field label="Brand (optional)">
        <input className={inputClass} maxLength={200} value={v.brand} onChange={set("brand")} />
      </Field>
      <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
        <Field label="Serving size" hint="As the label says it, e.g. 1 cup">
          <input className={inputClass} maxLength={200} value={v.serving} onChange={set("serving")} />
        </Field>
        <Field
          label="Amount per serving"
          hint={
            v.amount.trim() === "" && fromLabel
              ? `Will use ${roundAmount(fromLabel.amount)} ${fromLabel.unit} from the serving size.`
              : "Optional. Grams for food, ml for drinks."
          }
        >
          <span className="flex gap-2">
            <input
              className={`${inputClass} num min-w-0 flex-1`}
              inputMode="decimal"
              aria-label="Amount per serving"
              value={v.amount}
              onChange={(e) => setV({ ...v, amount: numberChars(e.target.value) })}
            />
            {/* The wrapper sets the width; inputClass makes the select fill it. */}
            <span className="w-20 shrink-0">
              <select
                className={inputClass}
                aria-label="Measured in"
                value={unit}
                onChange={(e) => setUnit(e.target.value as "g" | "ml")}
              >
                <option value="g">g</option>
                <option value="ml">ml</option>
              </select>
            </span>
          </span>
        </Field>
      </div>
      <MacroInputs legend="Per serving" values={v} onChange={(k, x) => setV({ ...v, [k]: x })} />
      <details className="group/extra">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-ink-2 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
          <ChevronRight size={16} aria-hidden className="transition-transform duration-200 group-open/extra:rotate-90" />
          More nutrients (optional)
        </summary>
        <p className="mt-2 text-xs text-ink-3">Per serving. Leave blank anything the label doesn&apos;t list.</p>
        <div className="mt-2">
          <NutrientInputs values={extra} onChange={setExtra} />
        </div>
      </details>
      {!numbersOk ? <p className="text-sm text-bad">Use plain numbers, zero or more.</p> : null}
      <Button type="submit" variant="primary" disabled={!valid} className="w-full">
        Continue
      </Button>
    </form>
  );
}

type ConfirmProps = {
  food: FoodDraft;
  /** The id to save a food made in New food under. */
  newFoodId?: string;
  date: string;
  initialMeal: Meal;
  back: string;
  onCancel: () => void;
  /** False for a saved meal, which is logged as one line without becoming a food. */
  saveFood?: boolean;
  /** For a saved meal: how many of its ingredients don't list each nutrient. */
  missing?: Partial<Record<NutrientKey, number>>;
  /** Part of logging, and repeated with it if that is tried again. */
  onLogged?: () => Promise<unknown>;
  /** Once it is safely logged. */
  onDone?: () => void;
};

/**
 * The last step before the diary. What was tapped came from a list that may be hours old, so the saved
 * food is read again here: numbers corrected since, maybe on another device, are the ones to log.
 */
export function Confirm(props: ConfirmProps) {
  const { food: picked, newFoodId, saveFood = true } = props;
  const codes = picked.barcode ? barcodeForms(picked.barcode) : [];
  const latest = useQuery({
    queryKey: ["food-now", picked.id ?? picked.barcode],
    enabled: saveFood && !newFoodId && (!!picked.id || codes.length > 0),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    queryFn: async () => {
      const q = supabase.from("foods").select("*");
      const rows = await (picked.id ? q.eq("id", picked.id) : q.in("barcode", codes).order("last_used_at", { ascending: false }).limit(1)).retry(false);
      return (unwrap(rows) as Food[])[0] ?? null;
    },
  });
  const now = latest.data;
  const food = !now
    ? picked
    : !picked.id
      ? preferSaved(picked, [now])
      : // The list may have filled in what a copy saved long ago doesn't have.
        Object.keys(now.nutrients ?? {}).length || now.serving_label !== picked.serving_label
        ? now
        : { ...now, nutrients: picked.nutrients };
  // Another serving makes an amount already typed mean something else, so that starts the form again.
  return (
    <ConfirmForm {...props} key={`${food.serving_label}|${food.serving_amount}|${food.serving_unit}`} food={food} checking={latest.isLoading} />
  );
}

function ConfirmForm({
  food: listed,
  checking,
  newFoodId,
  date,
  initialMeal,
  back,
  onCancel,
  saveFood = true,
  missing,
  onLogged,
  onDone,
}: ConfirmProps & { checking: boolean }) {
  const router = useRouter();
  const qc = useQueryClient();
  const [meal, setMeal] = useState<Meal>(initialMeal);
  // The user's own figures, once they correct the listing. Kept with the food when it's logged.
  const [edits, setEdits] = useState<(Macros & { nutrients: Nutrients }) | null>(null);
  const [editing, setEditing] = useState(false);
  // Chosen before sending, so a save repeated after a lost reply lands on the same rows.
  const [ids] = useState(() => ({ food: newFoodId ?? crypto.randomUUID(), entry: crypto.randomUUID() }));
  const food: FoodDraft = edits ? { ...listed, ...edits, unlisted: undefined } : listed;
  const measure = measureOf(food);
  const issues = foodIssues(food);
  // With no real serving, "1 serving" would silently mean 100 g, so ask for the amount instead.
  const per100 = isPer100(food) && !!measure;
  const [amount, setAmount] = useState<Amount>(() => {
    const unit = per100 ? measure!.unit : "serving";
    return { unit, typed: per100 ? "" : "1", typedIn: unit };
  });
  const unit = amount.unit;
  const shown = amountShown(amount, measure);
  const profile = useProfile().data;
  const goal = profile?.calorie_goal ?? 2000;
  const today = useEntries(date).data;

  const servings = amountServings(amount, measure);
  const valid = servings > 0;
  const totalKcal = food.kcal * servings;
  const asWeight = unit === "serving" && "typed" in amount && amount.typedIn === "serving" && !!measure && looksLikeWeight(servings);
  const large = valid && isLarge(totalKcal, goal);
  const adds = scaleNutrients(food.nutrients, servings);
  // Where the day's added sugar ends up if this is logged, against the user's limit.
  const sugarBefore = today ? (sumNutrients(today).total.added_sugar ?? 0) : null;
  const sugarAfter = sugarBefore != null && adds.added_sugar ? sugarBefore + adds.added_sugar : null;
  const sugarOver = !!profile && sugarAfter != null && sugarAfter > profile.added_sugar_goal;

  const log = useMutation({
    meta: { failed: `${food.name} wasn't logged.` },
    mutationFn: async () => {
      let foodId = food.id ?? null;
      if (!saveFood) {
        foodId = null;
      } else if (foodId) {
        unwrap(
          await supabase
            .from("foods")
            .update({ ...edits, last_used_at: new Date().toISOString() })
            .eq("id", foodId)
            .select("id"),
        );
      } else {
        // Reuse a saved copy of the same barcode, however it was written then, instead of saving it twice.
        if (food.barcode) {
          const dupe = unwrap(
            await supabase
              .from("foods")
              .select("id")
              .in("barcode", barcodeForms(food.barcode))
              .order("last_used_at", { ascending: false })
              .limit(1)
              // The save as a whole is tried again, so this alone is not, or a failure takes half a minute to show.
              .retry(false),
          ) as { id: string }[];
          foodId = dupe[0]?.id ?? null;
          if (foodId) {
            // The saved copy may use another serving size, so the serving goes along with the numbers.
            const { serving_label, serving_amount, serving_unit } = food;
            const serving = { serving_label, serving_amount, serving_unit };
            // One typed in by hand may have been saved already by a try that got only that far, and been put right since.
            const typed = newFoodId ? { name: food.name, brand: food.brand, kcal: food.kcal, protein: food.protein, carbs: food.carbs, fat: food.fat, nutrients: food.nutrients } : {};
            const corrected = edits || newFoodId ? { ...typed, ...edits, ...serving } : {};
            unwrap(
              await supabase
                .from("foods")
                .update({ ...corrected, last_used_at: new Date().toISOString() })
                .eq("id", foodId)
                .select("id"),
            );
          }
        }
        if (!foodId) {
          const saved = unwrap(await supabase.from("foods").upsert({ ...savedPart(food), id: ids.food }, { onConflict: "id" }).select("id").single()) as { id: string };
          foodId = saved.id;
        }
      }
      unwrap(
        await supabase
          .from("food_entries")
          .upsert({
            id: ids.entry,
            entry_date: date,
            meal,
            food_id: foodId,
            name: food.name,
            brand: food.brand,
            serving_label: food.serving_label,
            servings,
            // As the user saw it. Servings hold the exact amount.
            logged_amount: unit === "serving" ? null : typedNumber(shown),
            logged_unit: unit === "serving" ? null : unit,
            kcal: food.kcal,
            protein: food.protein,
            carbs: food.carbs,
            fat: food.fat,
            nutrients: withPartial(food.nutrients ?? {}, missing),
          }, { onConflict: "id" })
          .select("id")
          .single(),
      );
      await onLogged?.();
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entries", date] });
      qc.invalidateQueries({ queryKey: ["foods"] });
    },
  });
  const ready = valid && !checking && !log.isPending && !log.isSuccess;

  if (editing) {
    return (
      <EditNutrition
        food={food}
        onCancel={() => setEditing(false)}
        onSave={(v) => {
          setEdits(v);
          setEditing(false);
        }}
      />
    );
  }

  return (
    <form
      className="anim-in space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        // Tied to this screen, so someone who has gone elsewhere since isn't pulled away from it.
        log.mutate(undefined, {
          onSuccess: () => {
            onDone?.();
            router.push(back);
          },
        });
      }}
    >
      <div>
        <h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{food.name}</h2>
        <p className="text-ink-2 [overflow-wrap:anywhere]">
          {[food.brand, per100 ? `per ${food.serving_label}` : `1 serving = ${food.serving_label}`].filter(Boolean).join(" · ")}
        </p>
      </div>

      {issues.length ? (
        <ul className="space-y-2">
          {issues.map((i) => (
            <Note key={i.kind} tone={i.kind === "no-serving" ? "info" : "warn"}>
              {i.text}
              {i.kind === "no-serving" ? null : labelUrl(food) ? (
                <>
                  {" "}
                  <a
                    href={labelUrl(food)!}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-ink underline underline-offset-2"
                  >
                    Compare with the label photos
                  </a>
                </>
              ) : (
                " Check it against the package if you can."
              )}
            </Note>
          ))}
        </ul>
      ) : null}

      <dl className="grid grid-cols-4 divide-x divide-line rounded-lg bg-surface">
        {(
          [
            ["Calories", food.kcal * servings, ""],
            ["Protein", food.protein * servings, "g"],
            ["Carbs", food.carbs * servings, "g"],
            ["Fat", food.fat * servings, "g"],
          ] as const
        ).map(([label, value, suffix]) => (
          <div key={label} className="px-3 py-3">
            <dd className="tally text-2xl">
              {label === "Calories" ? Math.round(value) : num(value)}
              <span className="text-base font-normal text-ink-2">{suffix}</span>
            </dd>
            <dt className="mt-1 text-xs font-medium text-ink-2">{label}</dt>
          </div>
        ))}
      </dl>

      <div>
        <MoreNutrients
          key={food.name}
          values={adds}
          missing={missing}
          pinned={["fiber", "added_sugar"]}
          empty="This listing only gives calories, protein, carbs and fat."
          className="rounded-lg bg-surface px-4 py-3"
        />
        {/* A saved meal's numbers come from its ingredients, so they're edited there. */}
        {saveFood ? (
          <p className="mt-2 px-4 text-sm text-ink-2">
            {edits ? "Using your numbers. They're saved when you log this." : "Something missing or wrong?"}{" "}
            <button
              type="button"
              className="font-semibold text-ink underline underline-offset-2"
              onClick={() => setEditing(true)}
            >
              Edit nutrition
            </button>
          </p>
        ) : null}
      </div>

      <div className="flex items-end gap-3">
        <Field label="Amount" className="w-28">
          <input
            className={`${inputClass} num`}
            inputMode="decimal"
            autoFocus
            value={shown}
            onChange={(e) => setAmount(typeAmount(amount, numberChars(e.target.value)))}
            onFocus={(e) => e.target.select()}
            placeholder={per100 ? (unit === "ml" ? "e.g. 355" : unit === "g" ? "e.g. 50" : undefined) : undefined}
            aria-invalid={shown !== "" && !valid}
          />
        </Field>
        {measure ? (
          <Field label="Unit" className="min-w-0 flex-1">
            <select
              className={inputClass}
              value={unit}
              onChange={(e) => setAmount(switchUnit(amount, e.target.value as UnitId, measure))}
            >
              {unitsFor(measure).map((u) => (
                <option key={u} value={u}>
                  {unitLabel(u)}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <span className="min-w-0 flex-1 pb-3 text-ink-2 [overflow-wrap:anywhere]">× {food.serving_label}</span>
        )}
      </div>

      {asWeight || large || sugarOver ? (
        <ul className="space-y-2">
          {asWeight ? (
            <WeightNote
              typed={servings}
              label={food.serving_label}
              unit={measure!.unit}
              onSwitch={() => setAmount({ unit: measure!.unit, typed: shown, typedIn: measure!.unit })}
            />
          ) : null}
          {sugarOver ? (
            <Note tone="warn">
              This takes your added sugar to {num(sugarAfter!)} g {date === ymd() ? "today" : `on ${shortDate(date)}`}, over your {profile!.added_sugar_goal} g limit.
            </Note>
          ) : null}
          {large ? <LargeNote kcal={totalKcal} goal={goal} before="logging" /> : null}
        </ul>
      ) : null}

      <Field label="Add to">
        <select className={inputClass} value={meal} onChange={(e) => setMeal(e.target.value as Meal)}>
          {MEALS.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>

      <ErrorNote error={log.error} />

      <div className="flex gap-2">
        {/* Going back can't stop what has been sent, so it waits for the answer. */}
        <Button onClick={onCancel} disabled={log.isPending || log.isSuccess}>Back</Button>
        <Button type="submit" variant="primary" disabled={!ready} className="flex-1">
          {/* Still busy until the diary has opened, which can take a moment. */}
          {log.isPending || log.isSuccess ? "Logging…" : "Log food"}
        </Button>
      </div>
    </form>
  );
}

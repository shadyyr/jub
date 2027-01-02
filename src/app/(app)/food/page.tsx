"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { LargeNote, WeightNote, isLarge, looksLikeWeight } from "@/components/food-notes";
import { Button, ErrorNote, LinkButton, NotLoaded, PageHeader, Panel, SkeletonRows, inputClass } from "@/components/ui";
import { addDays, dayLabel, isYmd, numberChars, typedNumber } from "@/lib/format";
import { notice } from "@/components/notices";
import { MoreNutrients } from "@/components/nutrients";
import { sumNutrients } from "@/lib/nutrients";
import { amountText, exact, measureFromLabel, measureOf, roundAmount, unitLabel, type BaseUnit } from "@/lib/units";
import { useEntries, useProfile, useToday } from "@/lib/hooks";
import { supabase, unwrap } from "@/lib/supabase";
import { MEALS, type Food, type FoodEntry, type Macros, type Profile } from "@/lib/types";

export default function FoodPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={6} />}>
      <Diary />
    </Suspense>
  );
}

function total(entries: FoodEntry[]): Macros {
  return entries.reduce(
    (t, e) => ({
      kcal: t.kcal + e.kcal * e.servings,
      protein: t.protein + e.protein * e.servings,
      carbs: t.carbs + e.carbs * e.servings,
      fat: t.fat + e.fat * e.servings,
    }),
    { kcal: 0, protein: 0, carbs: 0, fat: 0 },
  );
}

function Diary() {
  const router = useRouter();
  const params = useSearchParams();
  // Moves on at midnight, or when the app is opened again the next day.
  const today = useToday();
  const asked = params.get("date");
  const date = isYmd(asked) ? asked : today;
  const go = (d: string) => router.replace(d === today ? "/food" : `/food?date=${d}`, { scroll: false });

  const profile = useProfile();
  const entries = useEntries(date);
  const [openId, setOpenId] = useState<string | null>(null);

  const all = entries.data;
  const waiting = [entries, profile].filter((q) => q.data === undefined);
  // Failed or offline, as opposed to on its way.
  const stuck = waiting.some((q) => q.error || q.fetchStatus === "paused");
  // A refresh that failed behind data that is still good to show.
  const stale = [entries, profile].filter((q) => q.data !== undefined && q.error);

  return (
    <>
      <PageHeader title={dayLabel(date)}>
        {date !== today ? (
          <Button size="sm" onClick={() => go(today)}>
            Today
          </Button>
        ) : null}
        <Button size="icon-sm" aria-label="Previous day" onClick={() => go(addDays(date, -1))}>
          <ChevronLeft size={18} aria-hidden />
        </Button>
        <Button size="icon-sm" aria-label="Next day" onClick={() => go(addDays(date, 1))}>
          <ChevronRight size={18} aria-hidden />
        </Button>
      </PageHeader>

      {stale.length ? (
        <div className="mb-4">
          <ErrorNote error={stale[0].error} retry={() => stale.forEach((q) => q.refetch())} />
        </div>
      ) : null}

      {/* Until both are here there is nothing true to say about the day, so no zeros and no full budget. */}
      {all && profile.data ? (
        <Summary eaten={total(all)} goal={profile.data} entries={all} />
      ) : stuck ? (
        <NotLoaded queries={waiting} />
      ) : (
        <div className="skeleton h-44" />
      )}

      <div key={date} className="anim-in mt-7 space-y-6">
        {all || !stuck ? MEALS.map((meal) => {
          const rows = (all ?? []).filter((e) => e.meal === meal.id);
          const kcal = total(rows).kcal;
          return (
            <section key={meal.id} aria-labelledby={`meal-${meal.id}`}>
              <div className="mb-2 flex items-center justify-between">
                <h2 id={`meal-${meal.id}`} className="text-lg font-semibold">
                  {meal.label}
                  {rows.length ? <span className="num ml-2 text-sm font-normal text-ink-2">{Math.round(kcal)} kcal</span> : null}
                </h2>
                <LinkButton
                  href={`/food/add?date=${date}&meal=${meal.id}`}
                  variant="secondary"
                  size="sm"
                  aria-label={`Add food to ${meal.label}`}
                >
                  <Plus size={16} aria-hidden />
                  Add
                </LinkButton>
              </div>
              {!all ? (
                <div className="skeleton h-12" />
              ) : rows.length === 0 ? (
                <p className="rounded-lg bg-surface px-4 py-3.5 text-sm text-ink-3">Nothing logged.</p>
              ) : (
                <Panel>
                  <ul className="divide-y divide-line">
                    {rows.map((e) => (
                      <EntryRow
                        key={e.id}
                        entry={e}
                        open={openId === e.id}
                        goal={profile.data?.calorie_goal ?? 2000}
                        onToggle={() => setOpenId(openId === e.id ? null : e.id)}
                        onClose={() => setOpenId((id) => (id === e.id ? null : id))}
                      />
                    ))}
                  </ul>
                </Panel>
              )}
            </section>
          );
        }) : null}
      </div>
    </>
  );
}

function Summary({
  eaten,
  goal,
  entries,
}: {
  eaten: Macros;
  goal: Pick<Profile, "calorie_goal" | "protein_goal" | "carb_goal" | "fat_goal" | "fiber_goal" | "added_sugar_goal">;
  entries: FoodEntry[];
}) {
  const more = sumNutrients(entries);
  // From the rounded figure shown, so the sum on screen adds up.
  const remaining = goal.calorie_goal - Math.round(eaten.kcal);
  const over = remaining < 0;
  const pct = goal.calorie_goal > 0 ? Math.min(100, (eaten.kcal / goal.calorie_goal) * 100) : 0;
  const fmt = (n: number) => Math.round(n).toLocaleString();

  return (
    <Panel className="p-5">
      {/* The diary equation: goal minus food equals what is left. */}
      <div className="flex items-end justify-between gap-2">
        <Term label="Goal" value={fmt(goal.calorie_goal)} />
        <span aria-hidden className="pb-1 text-xl text-ink-3">−</span>
        <Term label="Food" value={fmt(eaten.kcal)} />
        <span aria-hidden className="pb-1 text-xl text-ink-3">=</span>
        <div className="text-right">
          <div className={`tally text-4xl ${over ? "text-bad" : "text-ink"}`}>{fmt(Math.abs(remaining))}</div>
          <div className={`mt-1 text-xs font-medium ${over ? "text-bad" : "text-ink-2"}`}>
            {over ? "kcal over" : "kcal left"}
          </div>
        </div>
      </div>
      <div
        role="progressbar"
        aria-label="Calories eaten"
        aria-valuemin={0}
        aria-valuemax={goal.calorie_goal}
        aria-valuenow={Math.round(eaten.kcal)}
        className="mt-5 h-2.5 overflow-hidden rounded-full bg-surface-2"
      >
        <div
          className={`anim-grow h-full rounded-full transition-[width] duration-500 ease-out-expo ${over ? "bg-bad" : "bg-good"}`}
          style={{ width: `${pct}%` }}
        />
      </div>

      <dl className="mt-5 grid grid-cols-3 gap-4">
        <Macro label="Protein" value={eaten.protein} goal={goal.protein_goal} color="bg-protein" />
        <Macro label="Carbs" value={eaten.carbs} goal={goal.carb_goal} color="bg-carbs" />
        <Macro label="Fat" value={eaten.fat} goal={goal.fat_goal} color="bg-fat" />
      </dl>

      <MoreNutrients
        values={more.total}
        missing={more.missing}
        goals={{
          fiber: { amount: goal.fiber_goal, kind: "min" },
          added_sugar: { amount: goal.added_sugar_goal, kind: "max" },
        }}
        empty={entries.length ? "None of the foods logged today list more than calories, protein, carbs and fat." : "Log a food to see fiber, sugars, sodium and more."}
        className="mt-5 border-t border-line pt-4"
      />
    </Panel>
  );
}

function Term({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="tally text-xl text-ink">{value}</div>
      <div className="mt-1 text-xs font-medium text-ink-2">{label}</div>
    </div>
  );
}

function Macro({ label, value, goal, color }: { label: string; value: number; goal: number; color: string }) {
  const pct = goal > 0 ? Math.min(100, (value / goal) * 100) : 0;
  return (
    <div>
      <dt className="text-xs font-medium text-ink-2">{label}</dt>
      <dd className="num mt-0.5 text-base">
        <span className="font-semibold">{Math.round(value)}</span>
        <span className="text-ink-2"> / {goal} g</span>
      </dd>
      <div aria-hidden className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2">
        <div className={`anim-grow h-full rounded-full ${color} transition-[width] duration-500 ease-out-expo`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

type Portion = Pick<FoodEntry, "servings" | "logged_amount" | "logged_unit">;

/** The amount as it was logged: 200 g, or 1.5 servings. */
const loggedIn = (e: FoodEntry) =>
  e.logged_amount && e.logged_unit ? { amount: Number(e.logged_amount), unit: e.logged_unit } : null;

function EntryRow({
  entry,
  open,
  goal,
  onToggle,
  onClose,
}: {
  entry: FoodEntry;
  open: boolean;
  goal: number;
  onToggle: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const key = ["entries", entry.entry_date];
  const invalidate = () => qc.invalidateQueries({ queryKey: key });
  const logged = loggedIn(entry);

  const save = useMutation({
    meta: { failed: `Your change to ${entry.name} wasn't saved.` },
    mutationFn: async (p: Portion) =>
      (unwrap(await supabase.from("food_entries").update(p).eq("id", entry.id).select("id")) as { id: string }[]).length > 0,
    onSuccess: (there, p) => {
      if (!there) {
        notice(`gone:${entry.id}`, `${entry.name} was already deleted, maybe on another device.`);
        return void invalidate();
      }
      // Shown at once, so opening it again straight away starts from the new amount.
      qc.setQueryData<FoodEntry[]>(key, (old) => old?.map((e) => (e.id === entry.id ? { ...e, ...p } : e)));
      invalidate();
      onClose();
    },
  });
  const remove = useMutation({
    meta: { failed: `${entry.name} wasn't deleted.` },
    mutationFn: async () => unwrap(await supabase.from("food_entries").delete().eq("id", entry.id).select()),
    onSuccess: invalidate,
  });

  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex min-h-16 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-surface-2"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{entry.name}</span>
          <span className="block truncate text-sm text-ink-2">
            {[
              entry.brand,
              logged ? amountText(logged.amount, logged.unit) : `${roundAmount(entry.servings)} × ${entry.serving_label}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </span>
        <span className="num text-right">
          <span className="block font-semibold">{Math.round(entry.kcal * entry.servings)}</span>
          <span className="block text-xs text-ink-2">
            {Math.round(entry.protein * entry.servings)}P {Math.round(entry.carbs * entry.servings)}C{" "}
            {Math.round(entry.fat * entry.servings)}F
          </span>
        </span>
      </button>
      {open ? (
        <EntryForm
          entry={entry}
          goal={goal}
          saving={save.isPending}
          onSave={(p) => (p ? save.mutate(p) : onClose())}
          deleting={remove.isPending}
          onDelete={() => remove.mutate()}
        />
      ) : null}
      {save.error || remove.error ? (
        <div className="px-4 pb-3">
          <ErrorNote error={save.error ?? remove.error} />
        </div>
      ) : null}
    </li>
  );
}

/** Changes how much of an entry was had, in the unit it was logged in. */
function EntryForm({
  entry,
  goal,
  saving,
  onSave,
  deleting,
  onDelete,
}: {
  entry: FoodEntry;
  goal: number;
  saving: boolean;
  /** Null when nothing was changed. */
  onSave: (p: Portion | null) => void;
  deleting: boolean;
  onDelete: () => void;
}) {
  const logged = loggedIn(entry);
  // Null until something is typed: the box shows a rounded number, which is not a change.
  const [typed, setTyped] = useState<string | null>(null);
  // Set when servings typed here turn out to be grams or ml.
  const [weighed, setWeighed] = useState<BaseUnit | null>(null);

  const before = logged ? logged.amount : entry.servings;
  const shown = typed ?? (logged ? String(logged.amount) : roundAmount(entry.servings));
  const amount = typed == null ? before : typedNumber(typed);
  const valid = Number.isFinite(amount) && amount > 0;
  // "1 cup" of cereal is 40 g, which only the food itself knows. Reading it as 240 ml would be a guess.
  const food = useQuery({
    queryKey: ["foods", "serving", entry.food_id],
    enabled: !!entry.food_id && !logged,
    retry: false,
    queryFn: async () =>
      (unwrap(await supabase.from("foods").select("serving_label,serving_amount,serving_unit").eq("id", entry.food_id!)) as Pick<
        Food,
        "serving_label" | "serving_amount" | "serving_unit"
      >[])[0] ?? null,
  });
  const serving = !entry.food_id || (food.isFetched && /\d\s*(?:g|ml)\b/i.test(entry.serving_label))
    ? measureFromLabel(entry.serving_label)
    : food.data && food.data.serving_label === entry.serving_label
      ? measureOf(food.data)
      : null;
  const servings = !valid ? 0 : weighed && serving ? amount / serving.amount : logged ? (entry.servings * amount) / logged.amount : amount;
  const changed = weighed != null || amount !== before;
  const kcal = entry.kcal * servings;
  const asWeight = changed && !logged && !weighed && !!serving && looksLikeWeight(servings);
  const large = changed && valid && isLarge(kcal, goal);

  const submit = () => {
    if (!valid) return;
    const unit = weighed ?? logged?.unit ?? null;
    onSave(changed ? { servings: exact(servings), logged_amount: unit ? amount : null, logged_unit: unit } : null);
  };

  return (
    <form
      className="anim-in space-y-3 border-t border-line px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-2">
            {weighed || logged ? `Amount, ${unitLabel(weighed ?? logged!.unit)}` : `Servings of ${entry.serving_label}`}
          </span>
          <input
            className={`${inputClass} num`}
            inputMode="decimal"
            value={shown}
            onChange={(e) => setTyped(numberChars(e.target.value))}
            aria-invalid={!valid}
          />
        </label>
        <Button type="submit" variant="primary" disabled={!valid || saving}>
          Save
        </Button>
        <Button variant="danger" size="icon" aria-label={`Delete ${entry.name}`} disabled={deleting} onClick={onDelete}>
          <Trash2 size={18} aria-hidden />
        </Button>
      </div>
      {asWeight || large ? (
        <ul className="-mx-4 space-y-2">
          {asWeight ? (
            <WeightNote typed={servings} label={entry.serving_label} unit={serving!.unit} onSwitch={() => setWeighed(serving!.unit)} />
          ) : null}
          {large ? <LargeNote kcal={kcal} goal={goal} before="saving" /> : null}
        </ul>
      ) : null}
    </form>
  );
}

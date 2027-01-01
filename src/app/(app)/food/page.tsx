"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button, ErrorNote, LinkButton, PageHeader, Panel, SkeletonRows, inputClass } from "@/components/ui";
import { addDays, dayLabel, num } from "@/lib/format";
import { MoreNutrients } from "@/components/nutrients";
import { sumNutrients } from "@/lib/nutrients";
import { amountText } from "@/lib/units";
import { useEntries, useProfile, useToday } from "@/lib/hooks";
import { supabase, unwrap } from "@/lib/supabase";
import { MEALS, type FoodEntry, type Macros, type Profile } from "@/lib/types";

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
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date")! : today;
  const go = (d: string) => router.replace(d === today ? "/food" : `/food?date=${d}`, { scroll: false });

  const profile = useProfile();
  const entries = useEntries(date);
  const [openId, setOpenId] = useState<string | null>(null);

  const all = entries.data ?? [];
  const eaten = total(all);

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

      <ErrorNote error={entries.error ?? profile.error} retry={() => entries.refetch()} />

      {profile.data ? <Summary eaten={eaten} goal={profile.data} entries={all} /> : <div className="skeleton h-44" />}

      <div key={date} className="anim-in mt-7 space-y-6">
        {MEALS.map((meal) => {
          const rows = all.filter((e) => e.meal === meal.id);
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
              {entries.isLoading ? (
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
                        onToggle={() => setOpenId(openId === e.id ? null : e.id)}
                      />
                    ))}
                  </ul>
                </Panel>
              )}
            </section>
          );
        })}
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
  const remaining = goal.calorie_goal - eaten.kcal;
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

function EntryRow({ entry, open, onToggle }: { entry: FoodEntry; open: boolean; onToggle: () => void }) {
  const qc = useQueryClient();
  const [servings, setServings] = useState(String(entry.servings));
  const invalidate = () => qc.invalidateQueries({ queryKey: ["entries", entry.entry_date] });

  const save = useMutation({
    mutationFn: async (s: number) =>
      unwrap(await supabase.from("food_entries").update({ servings: s, logged_amount: null, logged_unit: null }).eq("id", entry.id).select().single()),
    onSuccess: () => {
      invalidate();
      onToggle();
    },
  });
  const remove = useMutation({
    mutationFn: async () => unwrap(await supabase.from("food_entries").delete().eq("id", entry.id).select()),
    onSuccess: invalidate,
  });

  const parsed = Number(servings);
  const valid = Number.isFinite(parsed) && parsed > 0;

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
              entry.logged_amount && entry.logged_unit
                ? amountText(Number(entry.logged_amount), entry.logged_unit)
                : `${num(entry.servings, 2)} × ${entry.serving_label}`,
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
        <form
          className="anim-in flex items-end gap-2 border-t border-line px-4 py-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) save.mutate(parsed);
          }}
        >
          <label className="flex-1">
            <span className="mb-1 block text-xs font-medium text-ink-2">Servings of {entry.serving_label}</span>
            <input
              className={`${inputClass} num`}
              inputMode="decimal"
              value={servings}
              onChange={(e) => setServings(e.target.value)}
              aria-invalid={!valid}
            />
          </label>
          <Button type="submit" variant="primary" disabled={!valid || save.isPending}>
            Save
          </Button>
          <Button variant="danger" size="icon" aria-label={`Delete ${entry.name}`} disabled={remove.isPending} onClick={() => remove.mutate()}>
            <Trash2 size={18} aria-hidden />
          </Button>
        </form>
      ) : null}
      {save.error || remove.error ? (
        <div className="px-4 pb-3">
          <ErrorNote error={save.error ?? remove.error} />
        </div>
      ) : null}
    </li>
  );
}

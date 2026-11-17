"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ScanBarcode, Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Scanner } from "@/components/scanner";
import { Button, ErrorNote, Field, LinkButton, Panel, Segmented, SkeletonRows, inputClass } from "@/components/ui";
import { dayLabel, num, ymd } from "@/lib/format";
import { useMyFoods } from "@/lib/hooks";
import { supabase, unwrap } from "@/lib/supabase";
import { MEALS, type Food, type FoodDraft, type Meal } from "@/lib/types";

type Tab = "search" | "scan" | "new";

export default function AddFoodPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={5} />}>
      <AddFood />
    </Suspense>
  );
}

async function api<T>(query: string): Promise<T> {
  const res = await fetch(`/api/food?${query}`);
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "Something went wrong.");
  return json as T;
}

function AddFood() {
  const params = useSearchParams();
  const date = /^\d{4}-\d{2}-\d{2}$/.test(params.get("date") ?? "") ? params.get("date")! : ymd();
  const initialMeal = MEALS.find((m) => m.id === params.get("meal"))?.id ?? "snack";
  const back = date === ymd() ? "/food" : `/food?date=${date}`;

  const [tab, setTab] = useState<Tab>("search");
  const [picked, setPicked] = useState<FoodDraft | null>(null);
  const [prefillBarcode, setPrefillBarcode] = useState<string | null>(null);

  return (
    <>
      <header className="mb-5 flex min-h-11 items-center gap-1">
        <LinkButton href={back} variant="quiet" size="icon" aria-label="Back to diary" className="-ml-2.5">
          <ArrowLeft size={20} aria-hidden />
        </LinkButton>
        <h1 className="text-2xl font-semibold tracking-tight [font-stretch:88%]">Add food</h1>
        <span className="ml-auto text-sm text-ink-2">{dayLabel(date)}</span>
      </header>

      {picked ? (
        <Confirm food={picked} date={date} initialMeal={initialMeal} back={back} onCancel={() => setPicked(null)} />
      ) : (
        <>
          <Segmented
            label="How to add"
            value={tab}
            onChange={setTab}
            options={[
              { value: "search", label: "Search" },
              { value: "scan", label: "Scan barcode" },
              { value: "new", label: "New food" },
            ]}
          />
          <div className="mt-5">
            {tab === "search" ? <SearchTab onPick={setPicked} /> : null}
            {tab === "scan" ? (
              <ScanTab
                onPick={setPicked}
                onUnknown={(code) => {
                  setPrefillBarcode(code);
                  setTab("new");
                }}
              />
            ) : null}
            {tab === "new" ? <NewFoodForm barcode={prefillBarcode} onCreate={setPicked} /> : null}
          </div>
        </>
      )}
    </>
  );
}

function FoodList({ foods, onPick }: { foods: FoodDraft[]; onPick: (f: FoodDraft) => void }) {
  return (
    <Panel>
      <ul className="divide-y divide-line">
        {foods.map((f, i) => (
          <li key={f.id ?? `${f.barcode}-${i}`}>
            <button
              type="button"
              onClick={() => onPick(f)}
              className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left transition-colors duration-150 hover:bg-surface-2"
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

function SearchTab({ onPick }: { onPick: (f: FoodDraft) => void }) {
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
  const myMatches = (mine.data ?? []).filter(
    (f) => !needle || f.name.toLowerCase().includes(needle) || f.brand?.toLowerCase().includes(needle),
  );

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
          <h2 className="mb-2 text-lg font-semibold">Results for “{submitted}”</h2>
          {remote.isLoading ? (
            <SkeletonRows rows={4} />
          ) : remote.error ? (
            <ErrorNote error={remote.error} retry={() => remote.refetch()} />
          ) : remote.data?.length ? (
            <FoodList foods={remote.data} onPick={onPick} />
          ) : (
            <p className="text-ink-2">No matches with nutrition data. Try fewer words, or add it under New food.</p>
          )}
        </section>
      ) : null}

      <section>
        <h2 className="mb-2 text-lg font-semibold">{needle ? "From your foods" : "Your recent foods"}</h2>
        {mine.isLoading ? (
          <SkeletonRows rows={3} />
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

function ScanTab({ onPick, onUnknown }: { onPick: (f: FoodDraft) => void; onUnknown: (code: string) => void }) {
  const [manual, setManual] = useState("");
  const [scanKey, setScanKey] = useState(0);

  const lookup = useMutation({
    mutationFn: async (code: string): Promise<{ code: string; food: FoodDraft | null }> => {
      // A food you have logged before wins: your edits and no network lookup.
      const saved = unwrap(await supabase.from("foods").select("*").eq("barcode", code).limit(1)) as Food[];
      if (saved[0]) return { code, food: saved[0] };
      return { code, food: (await api<{ food: FoodDraft | null }>(`barcode=${code}`)).food };
    },
    onSuccess: ({ food }) => {
      if (food) onPick(food);
    },
  });

  const unknown = lookup.data && !lookup.data.food ? lookup.data.code : null;

  return (
    <div className="space-y-4">
      {lookup.isPending ? (
        <div className="flex aspect-[4/3] items-center justify-center rounded-lg border border-line bg-surface text-ink-2">
          Looking up {lookup.variables}…
        </div>
      ) : unknown || lookup.error ? null : (
        <Scanner key={scanKey} onDetected={(code) => lookup.mutate(code)} />
      )}

      {unknown ? (
        <div className="rounded-lg border border-line-strong bg-surface p-4">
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
          lookup.mutate(manual.trim());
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

function NewFoodForm({ barcode, onCreate }: { barcode: string | null; onCreate: (f: FoodDraft) => void }) {
  const [v, setV] = useState({ name: "", brand: "", serving: "1 serving", grams: "", kcal: "", protein: "", carbs: "", fat: "" });
  const set = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });
  const n = (s: string) => (s.trim() === "" ? 0 : Number(s));
  const numbersOk = [v.kcal, v.protein, v.carbs, v.fat, v.grams].every((s) => Number.isFinite(n(s)) && n(s) >= 0);
  const valid = v.name.trim() !== "" && v.kcal.trim() !== "" && numbersOk;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onCreate({
          barcode,
          name: v.name.trim(),
          brand: v.brand.trim() || null,
          serving_label: v.serving.trim() || "1 serving",
          serving_grams: n(v.grams) > 0 ? n(v.grams) : null,
          kcal: n(v.kcal),
          protein: n(v.protein),
          carbs: n(v.carbs),
          fat: n(v.fat),
          source: "custom",
        });
      }}
    >
      {barcode ? (
        <p className="text-sm text-ink-2">
          Saving for barcode <span className="num font-medium text-ink">{barcode}</span>
        </p>
      ) : null}
      <Field label="Name">
        <input className={inputClass} required value={v.name} onChange={set("name")} />
      </Field>
      <Field label="Brand (optional)">
        <input className={inputClass} value={v.brand} onChange={set("brand")} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Serving size" hint="As the label says it, e.g. 1 cup">
          <input className={inputClass} value={v.serving} onChange={set("serving")} />
        </Field>
        <Field label="Grams per serving" hint="Optional. Lets you log by weight.">
          <input className={`${inputClass} num`} inputMode="decimal" value={v.grams} onChange={set("grams")} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-sm font-medium text-ink-2">Per serving</legend>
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
                value={v[k]}
                onChange={set(k)}
                aria-label={label}
              />
              <span className="mt-1 block text-xs text-ink-2">{label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {!numbersOk ? <p className="text-sm text-bad">Use plain numbers, zero or more.</p> : null}
      <Button type="submit" variant="primary" disabled={!valid} className="w-full">
        Continue
      </Button>
    </form>
  );
}

function Confirm({
  food,
  date,
  initialMeal,
  back,
  onCancel,
}: {
  food: FoodDraft;
  date: string;
  initialMeal: Meal;
  back: string;
  onCancel: () => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const [meal, setMeal] = useState<Meal>(initialMeal);
  const [unit, setUnit] = useState<"servings" | "grams">("servings");
  const [amount, setAmount] = useState("1");

  const parsed = Number(amount);
  const valid = Number.isFinite(parsed) && parsed > 0;
  const servings = !valid ? 0 : unit === "grams" && food.serving_grams ? parsed / food.serving_grams : parsed;

  const log = useMutation({
    mutationFn: async () => {
      let foodId = food.id ?? null;
      if (foodId) {
        await supabase.from("foods").update({ last_used_at: new Date().toISOString() }).eq("id", foodId);
      } else {
        // Reuse a saved copy of the same barcode instead of saving it twice.
        if (food.barcode) {
          const dupe = unwrap(await supabase.from("foods").select("id").eq("barcode", food.barcode).limit(1)) as { id: string }[];
          foodId = dupe[0]?.id ?? null;
        }
        if (!foodId) {
          const saved = unwrap(await supabase.from("foods").insert(food).select("id").single()) as { id: string };
          foodId = saved.id;
        }
      }
      unwrap(
        await supabase
          .from("food_entries")
          .insert({
            entry_date: date,
            meal,
            food_id: foodId,
            name: food.name,
            brand: food.brand,
            serving_label: food.serving_label,
            servings: Math.round(servings * 1000) / 1000,
            kcal: food.kcal,
            protein: food.protein,
            carbs: food.carbs,
            fat: food.fat,
          })
          .select("id")
          .single(),
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entries", date] });
      qc.invalidateQueries({ queryKey: ["foods"] });
      router.push(back);
    },
  });

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) log.mutate();
      }}
    >
      <div>
        <h2 className="text-xl font-semibold">{food.name}</h2>
        <p className="text-ink-2">{[food.brand, `per ${food.serving_label}`].filter(Boolean).join(" · ")}</p>
      </div>

      <dl className="grid grid-cols-4 divide-x divide-line rounded-lg border border-line bg-surface">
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

      <div className="flex items-end gap-3">
        <Field label="Amount" className="w-28">
          <input
            className={`${inputClass} num`}
            inputMode="decimal"
            autoFocus
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            onFocus={(e) => e.target.select()}
            aria-invalid={!valid}
          />
        </Field>
        {food.serving_grams ? (
          <Segmented
            label="Unit"
            value={unit}
            onChange={(u) => {
              setUnit(u);
              setAmount(u === "grams" ? String(food.serving_grams) : "1");
            }}
            options={[
              { value: "servings", label: "Servings" },
              { value: "grams", label: "Grams" },
            ]}
          />
        ) : (
          <span className="pb-3 text-ink-2">servings</span>
        )}
      </div>

      <Field label="Meal">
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
        <Button onClick={onCancel}>Back</Button>
        <Button type="submit" variant="primary" disabled={!valid || log.isPending} className="flex-1">
          {log.isPending ? "Logging…" : "Log food"}
        </Button>
      </div>
    </form>
  );
}

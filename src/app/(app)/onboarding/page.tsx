"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, ErrorNote, Field, NotLoaded, Segmented, inputClass } from "@/components/ui";
import { numberChars, typedNumber } from "@/lib/format";
import { ACTIVITY, RATES, calculateGoals, fiberAndSugarFor, type Activity, type Goal, type Sex } from "@/lib/goals";
import { useProfile } from "@/lib/hooks";
import { supabase, unwrap } from "@/lib/supabase";
import type { Profile } from "@/lib/types";

const GOALS: { id: Goal; label: string; detail: string }[] = [
  { id: "lose", label: "Lose weight", detail: "Eat a little under what you burn" },
  { id: "maintain", label: "Stay where I am", detail: "Eat about what you burn" },
  { id: "gain", label: "Build muscle", detail: "Eat a little over what you burn" },
];

export default function OnboardingPage() {
  const profile = useProfile();
  // A failed refresh in the background must not take the form away.
  if (!profile.data) return <NotLoaded queries={[profile]} rows={6} />;
  return <Setup profile={profile.data} />;
}

type Form = {
  goal: Goal | null;
  sex: Sex | null;
  age: string;
  feet: string;
  inches: string;
  weight: string;
  activity: Activity | null;
  target: string;
  rate: number | null;
};

const STEPS = ["goal", "about", "activity", "target", "result"] as const;
type Step = (typeof STEPS)[number];

function Setup({ profile }: { profile: Profile }) {
  const router = useRouter();
  const qc = useQueryClient();
  const returning = !!profile.onboarded_at;

  const [step, setStep] = useState<Step>("goal");
  const [f, setF] = useState<Form>(() => ({
    goal: profile.goal,
    sex: profile.sex,
    age: profile.age?.toString() ?? "",
    feet: profile.height_in ? String(Math.floor(profile.height_in / 12)) : "",
    inches: profile.height_in ? String(Math.round(profile.height_in % 12)) : "",
    weight: profile.weight_lb?.toString() ?? "",
    activity: profile.activity,
    target: profile.goal_weight_lb?.toString() ?? "",
    rate: profile.rate_lb_per_week,
  }));
  // The targets on the last step; filled from the calculation, then editable.
  const [targets, setTargets] = useState<Record<"calories" | "protein" | "carbs" | "fat" | "fiber" | "sugar", string> | null>(null);
  // The calculation those were filled from. Going back and changing nothing keeps what was typed.
  const [filledFrom, setFilledFrom] = useState("");
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((old) => ({ ...old, [k]: v }));

  const steps = STEPS.filter((s) => s !== "target" || f.goal !== "maintain");
  const index = steps.indexOf(step);

  const age = Number(f.age);
  const heightIn = Number(f.feet) * 12 + Number(f.inches || 0);
  const weight = typedNumber(f.weight);
  const target = typedNumber(f.target);

  const aboutProblem =
    !f.sex || !f.age || !f.feet || !f.weight
      ? null
      : age < 13 || age > 100
        ? "Enter an age between 13 and 100."
        : heightIn < 36 || heightIn > 96 || Number(f.inches || 0) > 11
          ? "Check your height. Inches go from 0 to 11."
          : !(weight >= 50 && weight <= 700)
            ? "Enter a weight between 50 and 700 lb."
            : null;
  const aboutDone = !!f.sex && !!f.age && !!f.feet && !!f.weight && !aboutProblem;

  const targetProblem =
    !f.target
      ? null
      : !(target >= 50 && target <= 700)
        ? "Enter a weight between 50 and 700 lb."
        : f.goal === "lose" && target >= weight
          ? `To lose weight, pick a number under your current ${weight} lb.`
          : f.goal === "gain" && target <= weight
            ? `To build, pick a number over your current ${weight} lb.`
            : null;
  const rates = f.goal && f.goal !== "maintain" ? RATES[f.goal] : [];
  const rate = rates.some((r) => r.value === f.rate) ? f.rate : null;
  const targetDone = !!f.target && !targetProblem && rate != null;

  const ready: Record<Step, boolean> = {
    goal: !!f.goal,
    about: aboutDone,
    activity: !!f.activity,
    target: targetDone,
    result: true,
  };

  const result =
    f.goal && f.sex && f.activity && aboutDone && (f.goal === "maintain" || targetDone)
      ? calculateGoals({
          sex: f.sex,
          age,
          heightIn,
          weightLb: weight,
          goalWeightLb: f.goal === "maintain" ? weight : target,
          activity: f.activity,
          goal: f.goal,
          rate: rate ?? 0,
        })
      : null;

  function next() {
    const to = steps[index + 1];
    const worked = JSON.stringify(result);
    if (to === "result" && result && worked !== filledFrom) {
      setFilledFrom(worked);
      setTargets({
        calories: String(result.calories),
        protein: String(result.protein),
        carbs: String(result.carbs),
        fat: String(result.fat),
        fiber: String(fiberAndSugarFor(result.calories).fiber),
        sugar: String(fiberAndSugarFor(result.calories).addedSugar),
      });
    }
    setStep(to);
    window.scrollTo(0, 0);
  }

  const parsed = targets
    ? {
        c: Number(targets.calories),
        p: Number(targets.protein),
        cb: Number(targets.carbs),
        ft: Number(targets.fat),
        fb: Number(targets.fiber),
        sg: Number(targets.sugar),
      }
    : null;
  const targetsValid =
    !!targets &&
    Object.entries(targets).every(
      ([k, v]) => v !== "" && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= (k === "fiber" || k === "sugar" ? 1000 : 20000),
    );

  const save = useMutation({
    meta: { failed: "Your setup wasn't saved." },
    mutationFn: async (skip: boolean) =>
      unwrap(
        await supabase
          .from("profiles")
          .update(
            skip
              ? { onboarded_at: new Date().toISOString() }
              : {
                  onboarded_at: new Date().toISOString(),
                  calorie_goal: parsed!.c,
                  protein_goal: parsed!.p,
                  carb_goal: parsed!.cb,
                  fat_goal: parsed!.ft,
                  fiber_goal: parsed!.fb,
                  added_sugar_goal: parsed!.sg,
                  sex: f.sex,
                  age,
                  height_in: heightIn,
                  weight_lb: weight,
                  goal_weight_lb: f.goal === "maintain" ? weight : target,
                  activity: f.activity,
                  goal: f.goal,
                  rate_lb_per_week: f.goal === "maintain" ? 0 : rate,
                },
          )
          .eq("id", profile.id)
          .select()
          .single(),
      ) as Profile,
    onSuccess: async (row) => {
      // A refresh that started before this save would put the old answers back.
      await qc.cancelQueries({ queryKey: ["profile", profile.id] });
      qc.setQueryData(["profile", profile.id], row);
    },
  });
  // Tied to this screen, so someone who has gone elsewhere since isn't pulled back.
  const submit = (skip: boolean) => save.mutate(skip, { onSuccess: () => router.replace(returning ? "/settings" : "/food") });

  return (
    <>
      <div className="mb-8 flex h-11 items-center gap-3">
        {index > 0 ? (
          <Button variant="secondary" size="icon-sm" aria-label="Back" onClick={() => setStep(steps[index - 1])}>
            <ArrowLeft size={18} aria-hidden />
          </Button>
        ) : (
          <span className="w-9" />
        )}
        <div
          role="progressbar"
          aria-label="Setup progress"
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuenow={index + 1}
          className="flex flex-1 gap-1.5"
        >
          {steps.map((s, i) => (
            <span key={s} className={`h-1 flex-1 rounded-full transition-colors duration-200 ${i <= index ? "bg-ink" : "bg-surface-3"}`} />
          ))}
        </div>
        <button
          type="button"
          className="h-9 px-1 text-sm font-semibold text-ink-2 hover:text-ink"
          disabled={save.isPending}
          onClick={() => (returning ? router.replace("/settings") : submit(true))}
        >
          {returning ? "Cancel" : "Skip"}
        </button>
      </div>

      <form
        key={step}
        className="anim-in"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === "result") {
            if (targetsValid) submit(false);
          } else if (ready[step]) {
            next();
          }
        }}
      >
        {step === "goal" ? (
          <>
            <Heading title="What are you aiming for?" blurb="This sets whether your daily calories sit under, at, or over what you burn." />
            <Options
              name="goal"
              value={f.goal}
              onChange={(v) => {
                set("goal", v);
                set("rate", null);
              }}
              options={GOALS.map((g) => ({ value: g.id, label: g.label, detail: g.detail }))}
            />
          </>
        ) : null}

        {step === "about" ? (
          <>
            <Heading title="A few numbers about you" blurb="These estimate how many calories your body uses in a day." />
            <div className="space-y-5">
              <div>
                <span className="mb-1.5 block text-sm font-semibold">Sex</span>
                <Segmented
                  label="Sex"
                  value={f.sex ?? ("" as Sex)}
                  onChange={(v) => set("sex", v)}
                  options={[
                    { value: "male", label: "Male" },
                    { value: "female", label: "Female" },
                  ]}
                />
                <span className="mt-1.5 block text-xs text-ink-3">The formula uses this for resting calorie burn.</span>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Age">
                  <input className={`${inputClass} num`} inputMode="numeric" value={f.age} onChange={(e) => set("age", e.target.value.replace(/\D/g, ""))} />
                </Field>
                <Field label="Weight, lb">
                  <input className={`${inputClass} num`} inputMode="decimal" value={f.weight} onChange={(e) => set("weight", numberChars(e.target.value))} />
                </Field>
              </div>
              <fieldset>
                <legend className="mb-1.5 text-sm font-semibold">Height</legend>
                <div className="grid grid-cols-2 gap-3">
                  <label className="relative block">
                    <input className={`${inputClass} num pr-10`} inputMode="numeric" aria-label="Height, feet" value={f.feet} onChange={(e) => set("feet", e.target.value.replace(/\D/g, ""))} />
                    <span className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-sm text-ink-3">ft</span>
                  </label>
                  <label className="relative block">
                    <input className={`${inputClass} num pr-10`} inputMode="numeric" aria-label="Height, inches" value={f.inches} onChange={(e) => set("inches", e.target.value.replace(/\D/g, ""))} />
                    <span className="pointer-events-none absolute top-1/2 right-3.5 -translate-y-1/2 text-sm text-ink-3">in</span>
                  </label>
                </div>
              </fieldset>
              {aboutProblem ? <p role="alert" className="text-sm text-bad">{aboutProblem}</p> : null}
            </div>
          </>
        ) : null}

        {step === "activity" ? (
          <>
            <Heading title="How active is a normal week?" blurb="Count your training and your day job. If you are between two, pick the lower one." />
            <Options
              name="activity"
              value={f.activity}
              onChange={(v) => set("activity", v)}
              options={ACTIVITY.map((a) => ({ value: a.id, label: a.label, detail: a.detail }))}
            />
          </>
        ) : null}

        {step === "target" && f.goal && f.goal !== "maintain" ? (
          <>
            <Heading
              title={f.goal === "lose" ? "Where do you want to get to?" : "How much do you want to add?"}
              blurb={`You are at ${weight} lb now.`}
            />
            <Field label="Desired weight, lb">
              <input className={`${inputClass} num`} inputMode="decimal" value={f.target} onChange={(e) => set("target", numberChars(e.target.value))} />
            </Field>
            {targetProblem ? <p role="alert" className="mt-2 text-sm text-bad">{targetProblem}</p> : null}
            <p className="mt-7 mb-2 text-sm font-semibold">{f.goal === "lose" ? "How fast?" : "How fast do you want to gain?"}</p>
            <Options
              name="rate"
              value={rate == null ? null : String(rate)}
              onChange={(v) => set("rate", Number(v))}
              options={rates.map((r) => ({ value: String(r.value), label: r.label, detail: r.detail }))}
            />
          </>
        ) : null}

        {step === "result" && result && targets ? (
          <>
            <Heading title="Your daily targets" blurb="Worked out from what you told us. Change any number you disagree with." />

            <div className="rounded-lg bg-surface p-5">
              <label className="block">
                <span className="text-sm font-semibold text-ink-2">Calories a day</span>
                <input
                  className="tally mt-1 block w-full bg-transparent text-4xl focus:outline-none"
                  inputMode="numeric"
                  aria-label="Calories a day"
                  value={targets.calories}
                  onChange={(e) => setTargets({ ...targets, calories: e.target.value.replace(/\D/g, "") })}
                />
              </label>
              <div className="mt-5 grid grid-cols-3 gap-3">
                {(
                  [
                    ["protein", "Protein", "bg-protein"],
                    ["carbs", "Carbs", "bg-carbs"],
                    ["fat", "Fat", "bg-fat"],
                  ] as const
                ).map(([k, label, color]) => (
                  <label key={k} className="block">
                    <span className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-ink-2">
                      <span aria-hidden className={`size-2 rounded-full ${color}`} />
                      {label}, g
                    </span>
                    <input
                      className={`${inputClass} num font-semibold`}
                      inputMode="numeric"
                      value={targets[k]}
                      onChange={(e) => setTargets({ ...targets, [k]: e.target.value.replace(/\D/g, "") })}
                    />
                  </label>
                ))}
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4">
                {(
                  [
                    ["fiber", "Fiber, g", "At least this much"],
                    ["sugar", "Added sugar, g", "No more than this"],
                  ] as const
                ).map(([k, label, hint]) => (
                  <label key={k} className="block">
                    <span className="mb-1.5 block text-xs font-semibold text-ink-2">{label}</span>
                    <input
                      className={`${inputClass} num font-semibold`}
                      inputMode="numeric"
                      value={targets[k]}
                      onChange={(e) => setTargets({ ...targets, [k]: e.target.value.replace(/\D/g, "") })}
                    />
                    <span className="mt-1 block text-xs text-ink-3">{hint}</span>
                  </label>
                ))}
              </div>
            </div>

            <dl className="num mt-5 space-y-2 text-sm">
              <Line label="You burn about" value={`${result.maintenance.toLocaleString()} kcal a day`} />
              {result.adjustment !== 0 && f.goal !== "maintain" && !result.cannotLose ? (
                <Line
                  label={`${result.adjustment < 0 ? "Minus" : "Plus"} for ${result.effectiveRate} lb a week`}
                  value={`${Math.abs(result.adjustment).toLocaleString()} kcal`}
                />
              ) : null}
              {result.weeks ? (
                <Line label={`Reaching ${target} lb`} value={`about ${result.weeks} ${result.weeks === 1 ? "week" : "weeks"}`} />
              ) : null}
            </dl>

            {result.cannotLose ? (
              <p className="mt-4 rounded-md bg-surface-2 px-3.5 py-3 text-sm">
                You burn about {result.maintenance.toLocaleString()} kcal a day, and {result.calories.toLocaleString()} is the least that is
                safe without medical supervision. Eating that much won&apos;t lose weight on its own. Being more active would, or
                you could go back and choose to maintain.
              </p>
            ) : result.floored ? (
              <p className="mt-4 rounded-md bg-surface-2 px-3.5 py-3 text-sm">
                {rate} lb a week would put you under {result.calories.toLocaleString()} kcal, which is too low to run on without
                medical supervision. Calories are held there, which works out to about {result.effectiveRate} lb a week.
              </p>
            ) : null}

            <p className="mt-4 text-xs text-ink-3">
              These are estimates from a standard formula, not medical advice. You can change them any time in Settings.
            </p>
          </>
        ) : null}

        <div className="mt-8">
          <ErrorNote error={save.error} />
          <Button
            type="submit"
            variant="primary"
            className="mt-3 w-full"
            disabled={step === "result" ? !targetsValid || save.isPending : !ready[step]}
          >
            {step === "result" ? (save.isPending ? "Saving…" : returning ? "Save targets" : "Start tracking") : "Next"}
          </Button>
        </div>
      </form>
    </>
  );
}

function Heading({ title, blurb }: { title: string; blurb: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-3xl leading-tight font-bold text-balance">{title}</h1>
      <p className="mt-2 text-ink-2">{blurb}</p>
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-ink-2">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}

function Options<T extends string>({
  name,
  value,
  onChange,
  options,
}: {
  name: string;
  value: T | null;
  onChange: (v: T) => void;
  options: { value: T; label: string; detail: string }[];
}) {
  return (
    <div role="radiogroup" className="space-y-2">
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <label
            key={o.value}
            className={`flex min-h-16 cursor-pointer items-center justify-between gap-3 rounded-lg px-4 py-3 transition-colors duration-150 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent ${
              selected ? "bg-ink text-bg" : "bg-surface-2 hover:bg-surface-3"
            }`}
          >
            <input type="radio" name={name} className="sr-only" checked={selected} onChange={() => onChange(o.value)} />
            <span className="font-semibold">{o.label}</span>
            <span className={`text-right text-sm ${selected ? "opacity-75" : "text-ink-2"}`}>{o.detail}</span>
          </label>
        );
      })}
    </div>
  );
}

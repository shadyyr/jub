"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { applyTheme, readTheme, useAuth, type ThemeChoice } from "@/components/providers";
import { Button, ErrorNote, PageHeader, Segmented, SkeletonRows, inputClass } from "@/components/ui";
import { useProfile } from "@/lib/hooks";
import { supabase, unwrap } from "@/lib/supabase";
import type { Profile } from "@/lib/types";

export default function SettingsPage() {
  const { user } = useAuth();
  const profile = useProfile();
  // This page only mounts in the browser after sign-in, so reading storage here is safe.
  const [theme, setTheme] = useState<ThemeChoice>(readTheme);

  return (
    <>
      <PageHeader title="Settings" />

      <section aria-labelledby="goals">
        <h2 id="goals" className="mb-1 text-lg font-semibold">Daily goals</h2>
        <p className="mb-4 text-ink-2">The food diary measures each day against these.</p>
        {profile.data ? <GoalsForm profile={profile.data} /> : profile.error ? <ErrorNote error={profile.error} /> : <SkeletonRows rows={2} />}
      </section>

      <section aria-labelledby="appearance" className="mt-10">
        <h2 id="appearance" className="mb-3 text-lg font-semibold">Appearance</h2>
        <Segmented
          label="Theme"
          value={theme}
          onChange={(t) => {
            setTheme(t);
            applyTheme(t);
          }}
          options={[
            { value: "system", label: "Match device" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
        />
      </section>

      <section aria-labelledby="account" className="mt-10">
        <h2 id="account" className="mb-1 text-lg font-semibold">Account</h2>
        <p className="mb-4 text-ink-2">Signed in as {user?.email}</p>
        <Button onClick={() => supabase.auth.signOut()}>Sign out</Button>
      </section>
    </>
  );
}

const FIELDS = [
  ["calorie_goal", "Calories", "kcal"],
  ["protein_goal", "Protein", "g"],
  ["carb_goal", "Carbs", "g"],
  ["fat_goal", "Fat", "g"],
] as const;

function GoalsForm({ profile }: { profile: Profile }) {
  const qc = useQueryClient();
  const [v, setV] = useState(() => Object.fromEntries(FIELDS.map(([k]) => [k, String(profile[k])])) as Record<(typeof FIELDS)[number][0], string>);
  const [saved, setSaved] = useState(false);

  const parsed = Object.fromEntries(FIELDS.map(([k]) => [k, Number(v[k])])) as Record<(typeof FIELDS)[number][0], number>;
  const valid = FIELDS.every(([k]) => v[k] !== "" && Number.isInteger(parsed[k]) && parsed[k] >= 0 && parsed[k] <= 20000);
  const dirty = FIELDS.some(([k]) => parsed[k] !== profile[k]);
  const macroKcal = parsed.protein_goal * 4 + parsed.carb_goal * 4 + parsed.fat_goal * 9;

  const save = useMutation({
    mutationFn: async () => unwrap(await supabase.from("profiles").update(parsed).eq("id", profile.id).select().single()) as Profile,
    onSuccess: (row) => {
      qc.setQueryData(["profile", profile.id], row);
      setSaved(true);
    },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate();
      }}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {FIELDS.map(([k, label, unit]) => (
          <label key={k} className="block">
            <span className="mb-1.5 block text-sm font-medium text-ink-2">
              {label}, {unit}
            </span>
            <input
              className={`${inputClass} num`}
              inputMode="numeric"
              value={v[k]}
              onChange={(e) => {
                setV({ ...v, [k]: e.target.value.replace(/\D/g, "") });
                setSaved(false);
              }}
            />
          </label>
        ))}
      </div>
      {valid && Math.abs(macroKcal - parsed.calorie_goal) > parsed.calorie_goal * 0.1 ? (
        <p className="num mt-3 text-sm text-ink-2">
          Those macros add up to about {macroKcal.toLocaleString()} kcal, which is not the same as your calorie goal. That
          is fine if it is on purpose.
        </p>
      ) : null}
      <div className="mt-3">
        <ErrorNote error={save.error} />
      </div>
      <div className="mt-4 flex items-center gap-3">
        <Button type="submit" variant="primary" disabled={!valid || !dirty || save.isPending}>
          {save.isPending ? "Saving…" : "Save goals"}
        </Button>
        {saved && !dirty ? <span role="status" className="text-sm text-ink-2">Saved.</span> : null}
      </div>
    </form>
  );
}

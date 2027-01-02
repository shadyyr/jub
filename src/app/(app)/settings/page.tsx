"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { applyTheme, readTheme, useAuth, type ThemeChoice } from "@/components/providers";
import { Button, ErrorNote, LinkButton, NotLoaded, PageHeader, Segmented, inputClass } from "@/components/ui";
import { useProfile } from "@/lib/hooks";
import { QUEUE, editsSaved } from "@/lib/split-edits";
import { supabase, unwrap } from "@/lib/supabase";
import { forgetDevice } from "@/lib/unsaved";
import type { Profile } from "@/lib/types";

export default function SettingsPage() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const profile = useProfile();
  // This page only mounts in the browser after sign-in, so reading storage here is safe.
  const [theme, setTheme] = useState<ThemeChoice>(readTheme);
  // Signing out a second time means it, unsaved changes or not.
  const warned = useRef(false);
  const signOut = useMutation({
    // Works without signal, and leaves the user's other devices signed in.
    networkMode: "always",
    retry: 0,
    mutationFn: async () => {
      // Edits to the split live only in this tab until they are saved, so give them a moment.
      // That counts putting something back and making a new split too.
      const unsaved = async () => !(await editsSaved(5_000)) || qc.isMutating({ mutationKey: QUEUE.mutationKey }) > 0;
      if (!warned.current && (await unsaved())) {
        warned.current = true;
        throw new Error("Changes to your split are still being saved. Wait until you have signal, or sign out again to drop them.");
      }
      const { error } = await supabase.auth.signOut({ scope: "local" });
      // Only worth saying if this device is still signed in; the rest sorts itself out.
      if (error && (await supabase.auth.getSession()).data.session) throw new Error(error.message);
    },
  });

  return (
    <>
      <PageHeader title="Settings" />

      <section aria-labelledby="goals">
        <h2 id="goals" className="mb-1 text-lg font-semibold">Daily goals</h2>
        <p className="mb-4 text-ink-2">The food diary measures each day against these.</p>
        {profile.data ? <GoalsForm profile={profile.data} /> : <NotLoaded queries={[profile]} rows={2} />}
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

      <section aria-labelledby="import" className="mt-10">
        <h2 id="import" className="mb-1 text-lg font-bold">Import workouts</h2>
        <p className="mb-4 text-ink-2">Bring in your split and past weeks from a spreadsheet, by pasting the cells or from a screenshot.</p>
        <LinkButton href="/import">Import from a spreadsheet</LinkButton>
      </section>

      <section aria-labelledby="account" className="mt-10">
        <h2 id="account" className="mb-1 text-lg font-semibold">Account</h2>
        <p className="mb-4 text-ink-2">Signed in as {user?.email}</p>
        <Button disabled={signOut.isPending} onClick={() => signOut.mutate()}>
          {signOut.isPending ? "Signing out…" : "Sign out"}
        </Button>
        {signOut.error ? (
          <div className="mt-3">
            <ErrorNote error={signOut.error} />
          </div>
        ) : null}
      </section>

      <DeleteAccount id={user?.id ?? ""} email={user?.email ?? ""} />
    </>
  );
}

const FIELDS = [
  ["calorie_goal", "Calories", "kcal", ""],
  ["protein_goal", "Protein", "g", ""],
  ["carb_goal", "Carbs", "g", ""],
  ["fat_goal", "Fat", "g", ""],
  ["fiber_goal", "Fiber", "g", "At least this much"],
  ["added_sugar_goal", "Added sugar", "g", "No more than this"],
] as const;
type Goal = (typeof FIELDS)[number][0];
const MAX: Record<Goal, number> = {
  calorie_goal: 20000,
  protein_goal: 20000,
  carb_goal: 20000,
  fat_goal: 20000,
  fiber_goal: 1000,
  added_sugar_goal: 1000,
};

function GoalsForm({ profile }: { profile: Profile }) {
  const qc = useQueryClient();
  // Only what has been typed here. The rest follows the profile, which another device may have changed.
  const [typed, setTyped] = useState<Partial<Record<Goal, string>>>({});
  const v = Object.fromEntries(FIELDS.map(([k]) => [k, typed[k] ?? String(profile[k])])) as Record<Goal, string>;
  const [saved, setSaved] = useState(false);

  const parsed = Object.fromEntries(FIELDS.map(([k]) => [k, Number(v[k])])) as Record<Goal, number>;
  const valid = FIELDS.every(([k]) => v[k] !== "" && Number.isInteger(parsed[k]) && parsed[k] >= 0 && parsed[k] <= MAX[k]);
  const changes = Object.fromEntries(FIELDS.filter(([k]) => parsed[k] !== profile[k]).map(([k]) => [k, parsed[k]]));
  const dirty = Object.keys(changes).length > 0;
  const macroKcal = parsed.protein_goal * 4 + parsed.carb_goal * 4 + parsed.fat_goal * 9;

  const save = useMutation({
    meta: { failed: "Your goals weren't saved." },
    mutationFn: async (sent: Partial<Record<Goal, number>>) =>
      unwrap(await supabase.from("profiles").update(sent).eq("id", profile.id).select().single()) as Profile,
    onSuccess: async (row, sent) => {
      // A refresh that started before this save would put the old goals back.
      await qc.cancelQueries({ queryKey: ["profile", profile.id] });
      qc.setQueryData(["profile", profile.id], row);
      // Anything typed since it was sent stays.
      setTyped((now) => Object.fromEntries(Object.entries(now).filter(([k, x]) => Number(x) !== sent[k as Goal])));
      setSaved(true);
    },
  });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save.mutate(changes);
      }}
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {FIELDS.map(([k, label, unit, hint]) => (
          <label key={k} className="block">
            <span className="mb-1.5 block text-sm font-medium text-ink-2">
              {label}, {unit}
            </span>
            <input
              className={`${inputClass} num`}
              inputMode="numeric"
              value={v[k]}
              onChange={(e) => {
                setTyped({ ...typed, [k]: e.target.value.replace(/\D/g, "") });
                setSaved(false);
              }}
            />
            {hint ? <span className="mt-1 block text-xs text-ink-3">{hint}</span> : null}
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
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={!valid || !dirty || save.isPending}>
          {save.isPending ? "Saving…" : "Save goals"}
        </Button>
        <LinkButton href="/onboarding">Work them out for me</LinkButton>
        {saved && !dirty ? <span role="status" className="text-sm text-ink-2">Saved.</span> : null}
      </div>
    </form>
  );
}

function DeleteAccount({ id, email }: { id: string; email: string }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const matches = typed.trim().toLowerCase() === "delete";

  const remove = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("delete_own_account");
      if (error) throw new Error(error.message);
      // The account no longer exists, so only the copy of the session on this device is left to clear.
      await supabase.auth.signOut({ scope: "local" });
      // Nor will what was waiting to be sent ever be needed. Last, so that nothing writes it again.
      forgetDevice(id);
    },
  });

  return (
    <section aria-labelledby="delete" className="mt-10 border-t border-line pt-8">
      <h2 id="delete" className="mb-1 text-lg font-bold">Delete account</h2>
      <p className="mb-4 text-ink-2">
        Removes your account and everything in it: food diary, saved foods, splits, and every logged workout. This cannot
        be undone.
      </p>
      {open ? (
        <form
          className="anim-in rounded-lg bg-surface p-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (matches) remove.mutate();
          }}
        >
          <label className="block">
            <span className="mb-1.5 block text-sm font-semibold">
              Type <span className="text-bad">delete</span> to permanently remove {email}
            </span>
            <input
              className={inputClass}
              autoFocus
              autoCapitalize="none"
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
            />
          </label>
          <div className="mt-3">
            <ErrorNote error={remove.error} />
          </div>
          <div className="mt-3 flex gap-2">
            <Button
              type="submit"
              disabled={!matches || remove.isPending}
              variant="destroy"
            >
              {remove.isPending ? "Deleting…" : "Delete my account"}
            </Button>
            <Button
              onClick={() => {
                setOpen(false);
                setTyped("");
              }}
            >
              Keep my account
            </Button>
          </div>
        </form>
      ) : (
        <Button variant="danger" className="bg-bad-soft" onClick={() => setOpen(true)}>
          Delete account…
        </Button>
      )}
    </section>
  );
}

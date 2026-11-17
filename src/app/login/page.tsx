"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/providers";
import { Button, ErrorNote, Field, inputClass } from "@/components/ui";
import { isConfigured, supabase } from "@/lib/supabase";

export default function LoginPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) router.replace("/food");
  }, [loading, user, router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!isConfigured) {
      setError("The database is not connected yet. Add the Supabase keys to .env.local.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    const res =
      mode === "in"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password });
    setBusy(false);
    if (res.error) {
      setError(res.error.message);
    } else if (mode === "up" && !res.data.session) {
      setNotice("Check your email for a confirmation link, then sign in here.");
      setMode("in");
    }
  }

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-5 py-10">
      <p className="text-3xl font-bold tracking-tight [font-stretch:70%]">jub</p>
      <h1 className="mt-6 text-xl font-semibold">{mode === "in" ? "Sign in" : "Create your account"}</h1>
      <p className="mt-1 text-ink-2">Your food diary and lifting log, synced across your devices.</p>

      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label="Email">
          <input
            className={inputClass}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </Field>
        <Field label="Password" hint={mode === "up" ? "At least 6 characters." : undefined}>
          <input
            className={inputClass}
            type="password"
            autoComplete={mode === "in" ? "current-password" : "new-password"}
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {notice ? <p className="rounded-md bg-accent-soft px-3 py-2.5 text-sm">{notice}</p> : null}
        <ErrorNote error={error} />
        <Button type="submit" variant="primary" disabled={busy} className="w-full">
          {busy ? "One moment…" : mode === "in" ? "Sign in" : "Create account"}
        </Button>
      </form>

      <button
        type="button"
        onClick={() => {
          setMode(mode === "in" ? "up" : "in");
          setError(null);
        }}
        className="mt-5 self-start text-sm text-ink-2 underline underline-offset-4 hover:text-ink"
      >
        {mode === "in" ? "New here? Create an account" : "Already have an account? Sign in"}
      </button>
    </main>
  );
}

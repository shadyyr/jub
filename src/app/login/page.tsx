"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { useAuth } from "@/components/providers";
import { Button, ErrorNote, Field, inputClass } from "@/components/ui";
import { isConfigured, linkConfirmed, linkError, supabase } from "@/lib/supabase";

type Mode = "in" | "up";

const never = () => () => {};

const COPY: Record<Mode, { tab: string; title: string; blurb: string; submit: string }> = {
  in: {
    tab: "Sign in",
    title: "Welcome back",
    blurb: "Sign in to pick up your diary and your log where you left them.",
    submit: "Sign in",
  },
  up: {
    tab: "Create account",
    title: "New to jub",
    blurb: "Make an account to start tracking. It takes an email and a password.",
    submit: "Create account",
  },
};

export default function LoginPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [mode, setMode] = useState<Mode>("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) router.replace("/food");
  }, [loading, user, router]);

  // Someone arriving from a link in an email that no longer works. The server can't see that part of the address.
  const fromLink = useSyncExternalStore(never, () => linkError, () => null);
  const confirmed = useSyncExternalStore(never, () => linkConfirmed, () => false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const canResend = mode === "in" && (unconfirmed || (!!fromLink && !notice));

  async function resend() {
    setBusy(true);
    setError(null);
    const { error: failed } = await supabase.auth.resend({ type: "signup", email, options: { emailRedirectTo: window.location.origin } });
    setBusy(false);
    if (failed) return setError(failed.message);
    setUnconfirmed(false);
    setNotice(`If ${email} still needs confirming, a new link is on its way. Use the newest one, as older links stop working.`);
  }

  const mismatch = mode === "up" && confirm !== "" && confirm !== password;
  const copy = COPY[mode];

  function switchTo(next: Mode) {
    setMode(next);
    setError(null);
    setConfirm("");
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!isConfigured) {
      setError("The database is not connected yet. Add the Supabase keys to .env.local.");
      return;
    }
    if (mode === "up" && confirm !== password) {
      setError("The two passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    setUnconfirmed(false);
    const res =
      mode === "in"
        ? await supabase.auth.signInWithPassword({ email, password })
        : await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin } });
    setBusy(false);
    // This page stays in memory after sign-in and would come back filled in after signing out.
    if (!res.error) {
      setPassword("");
      setConfirm("");
      if (res.data.session) setEmail("");
    }
    if (res.error) {
      setUnconfirmed(res.error.code === "email_not_confirmed" || /not confirmed/i.test(res.error.message));
      setError(
        /not confirmed/i.test(res.error.message)
          ? "That email address hasn't been confirmed yet. Open the link we sent you, or get a new one below."
          : mode === "in" && /invalid login/i.test(res.error.message)
          ? "That email and password do not match an account. Check them, or create an account."
          : res.error.message,
      );
    } else if (mode === "up" && !res.data.session) {
      // An address that already has an account gets this same answer, with nothing sent and no identities.
      const fresh = !!res.data.user?.identities?.length;
      setNotice(
        fresh
          ? `Account created. Open the confirmation link we sent to ${email}, then sign in here.`
          : `If ${email} is new to jub, we've sent it a confirmation link. If you already have an account, sign in here.`,
      );
      switchTo("in");
    }
  }

  return (
    <main className="anim-page mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-5 py-10">
      <p className="flex items-center gap-3 text-4xl font-extrabold tracking-tight">
        <Image src="/logo.png" alt="" width={44} height={44} priority />
        jub
      </p>

      {/* The two modes are tabs, so which one you are in is always visible at a glance. */}
      <div role="tablist" aria-label="Sign in or create an account" className="relative mt-7 grid grid-cols-2 rounded-full bg-surface-2 p-1">
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 bottom-1 left-1 w-[calc((100%-0.5rem)/2)] rounded-full bg-ink transition-transform duration-300 ease-out-expo"
          style={{ transform: `translateX(${mode === "in" ? 0 : 100}%)` }}
        />
        {(["in", "up"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            id={`tab-${m}`}
            aria-selected={mode === m}
            aria-controls="auth-panel"
            onClick={() => switchTo(m)}
            className={`relative h-10 rounded-full text-base font-semibold transition-colors duration-200 ${
              mode === m ? "text-bg" : "text-ink-2 hover:text-ink"
            }`}
          >
            {COPY[m].tab}
          </button>
        ))}
      </div>

      <div key={mode} id="auth-panel" role="tabpanel" aria-labelledby={`tab-${mode}`} className="anim-in mt-6">
        <h1 className="text-2xl font-bold">{copy.title}</h1>
        <p className="mt-1 text-ink-2">{copy.blurb}</p>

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
          <Field label={mode === "in" ? "Password" : "Choose a password"} hint={mode === "up" ? "At least 6 characters." : undefined}>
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
          {mode === "up" ? (
            <Field label="Type the password again">
              <input
                className={`${inputClass} ${mismatch ? "border-bad focus:border-bad focus:ring-bad/25" : ""}`}
                type="password"
                autoComplete="new-password"
                required
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                aria-invalid={mismatch}
                aria-describedby={mismatch ? "confirm-error" : undefined}
              />
              {mismatch ? (
                <span id="confirm-error" className="mt-1 block text-xs text-bad">
                  This does not match the password above.
                </span>
              ) : null}
            </Field>
          ) : null}

          {notice ? (
            <p role="status" className="rounded-md bg-surface-2 px-3.5 py-3 text-sm">
              {notice}
            </p>
          ) : null}
          {confirmed && !notice && !error ? (
            <p role="status" className="rounded-md bg-surface-2 px-3.5 py-3 text-sm">
              Your email is confirmed. Sign in to get started.
            </p>
          ) : null}
          {fromLink && !notice && !error ? (
            <p role="alert" className="rounded-md bg-surface-2 px-3.5 py-3 text-sm">
              {fromLink === "otp_expired" ? "That link has expired or was already used." : "That link didn't work."} If you&apos;ve confirmed your
              address before, just sign in. If not, type your email above and get a new link.
            </p>
          ) : null}
          <ErrorNote error={error} />

          <Button type="submit" variant="primary" disabled={busy || mismatch} className="w-full">
            {busy ? "One moment…" : copy.submit}
          </Button>
          {canResend ? (
            <Button className="w-full" disabled={busy || !/\S+@\S+/.test(email)} onClick={resend}>
              Send a new confirmation link
            </Button>
          ) : null}
          {mode === "up" ? (
            <p className="text-sm text-ink-2">We will email you a link to confirm the address before your first sign-in.</p>
          ) : null}
        </form>
      </div>
    </main>
  );
}

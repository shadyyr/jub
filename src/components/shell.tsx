"use client";

import { Dumbbell, LineChart, Settings, Utensils } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useProfile } from "@/lib/hooks";
import { isConfigured } from "@/lib/supabase";
import { Notices } from "./notices";
import { useAuth } from "./providers";
import { Button, SkeletonRows } from "./ui";

const NAV = [
  { href: "/food", label: "Food", icon: Utensils },
  { href: "/workout", label: "Workout", icon: Dumbbell },
  { href: "/history", label: "History", icon: LineChart },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const { user, loading, unreachable, retry } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (isConfigured && !loading && !user && !unreachable) router.replace("/login");
    // Ready in advance, so signing out without signal still has somewhere to go.
    if (user) router.prefetch("/login");
  }, [loading, user, unreachable, router]);

  // New accounts go through setup once, before anything else.
  const profile = useProfile();
  const setup = pathname.startsWith("/onboarding");
  const needsSetup = !!profile.data && !profile.data.onboarded_at;
  useEffect(() => {
    if (needsSetup && !setup) router.replace("/onboarding");
  }, [needsSetup, setup, router]);

  if (!isConfigured) return <SetupNotice />;

  if (unreachable && !loading) {
    return (
      <main className="mx-auto max-w-md px-4 py-16">
        <h1 className="text-2xl font-bold">Can&apos;t reach jub</h1>
        <p className="mt-2 text-ink-2">You&apos;re still signed in, and nothing is lost. Check your signal, or try again in a moment.</p>
        <Button variant="primary" className="mt-5" onClick={retry}>
          Try again
        </Button>
      </main>
    );
  }

  if (setup) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 pt-5 pb-10">
        {loading || !user ? <SkeletonRows rows={6} /> : <div className="anim-page">{children}</div>}
      </main>
    );
  }

  const active = (href: string) =>
    pathname === href ||
    pathname.startsWith(href + "/") ||
    (href === "/workout" && pathname.startsWith("/routine")) ||
    (href === "/settings" && pathname.startsWith("/import"));
  // Position of the current section, for the marker that slides between nav items.
  const at = NAV.findIndex((n) => active(n.href));

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl">
      <Notices />
      <nav aria-label="Main" className="sticky top-0 hidden h-dvh w-52 shrink-0 flex-col border-r border-line px-3 py-6 md:flex">
        <Link href="/food" className="mb-6 flex items-center gap-2.5 px-4 text-2xl font-extrabold tracking-tight">
          <Image src="/logo.png" alt="" width={30} height={30} priority />
          jub
        </Link>
        <ul className="relative flex flex-col gap-0.5">
          <li
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-11 rounded-full bg-surface-2 transition-[transform,opacity] duration-300 ease-out-expo"
            style={{ transform: `translateY(${Math.max(0, at) * 46}px)`, opacity: at < 0 ? 0 : 1 }}
          />
          {NAV.map(({ href, label, icon: Icon }) => (
            <li key={href}>
              <Link
                href={href}
                aria-current={active(href) ? "page" : undefined}
                className={`relative flex h-11 items-center gap-3 rounded-full px-4 text-base font-semibold transition-colors duration-200 ${
                  active(href) ? "text-ink" : "text-ink-2 hover:text-ink"
                }`}
              >
                <Icon size={18} strokeWidth={1.75} aria-hidden />
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <main className="min-w-0 flex-1 px-4 pt-5 pb-[calc(6.5rem+env(safe-area-inset-bottom))] md:px-10 md:pt-8 md:pb-16">
        <div className="mx-auto w-full max-w-2xl">{loading || !user || needsSetup ? (
            <SkeletonRows rows={6} />
          ) : (
            <div key={`${user.id} ${pathname}`} className="anim-page">
              {children}
            </div>
          )}
        </div>
      </main>

      <nav
        aria-label="Main"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-20 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:hidden"
      >
        {/* A floating pill, as on a phone app, so content scrolls behind it. */}
        <ul className="pointer-events-auto relative mx-auto grid max-w-sm grid-cols-4 rounded-full border border-line bg-surface p-1.5 shadow-float">
          <li
            aria-hidden
            className="pointer-events-none absolute top-1.5 bottom-1.5 left-1.5 w-[calc((100%-0.75rem)/4)] rounded-full bg-surface-2 transition-[transform,opacity] duration-300 ease-out-expo"
            style={{ transform: `translateX(${Math.max(0, at) * 100}%)`, opacity: at < 0 ? 0 : 1 }}
          />
          {NAV.map(({ href, label, icon: Icon }) => (
            <li key={href}>
              <Link
                href={href}
                aria-current={active(href) ? "page" : undefined}
                className={`relative flex h-12 flex-col items-center justify-center gap-0.5 rounded-full text-2xs font-semibold transition-colors duration-200 ${
                  active(href) ? "text-ink" : "text-ink-2"
                }`}
              >
                <Icon size={19} strokeWidth={active(href) ? 2.25 : 1.75} aria-hidden />
                {label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}

function SetupNotice() {
  return (
    <main className="mx-auto max-w-md px-4 py-16">
      <h1 className="text-2xl font-semibold tracking-tight">Connect the database</h1>
      <p className="mt-3 text-ink-2">
        jub stores your data in Supabase. Add these two values to <code className="num">.env.local</code> in the
        project folder, then restart the dev server.
      </p>
      <pre className="mt-4 overflow-x-auto rounded-md border border-line bg-surface p-3 text-sm">
        {"NEXT_PUBLIC_SUPABASE_URL=\nNEXT_PUBLIC_SUPABASE_ANON_KEY="}
      </pre>
    </main>
  );
}

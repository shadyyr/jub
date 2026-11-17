"use client";

import { Dumbbell, LineChart, Settings, Utensils } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useProfile } from "@/lib/hooks";
import { isConfigured } from "@/lib/supabase";
import { useAuth } from "./providers";
import { SkeletonRows } from "./ui";

const NAV = [
  { href: "/food", label: "Food", icon: Utensils },
  { href: "/workout", label: "Workout", icon: Dumbbell },
  { href: "/history", label: "History", icon: LineChart },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (isConfigured && !loading && !user) router.replace("/login");
  }, [loading, user, router]);

  // New accounts go through setup once, before anything else.
  const profile = useProfile();
  const setup = pathname.startsWith("/onboarding");
  const needsSetup = !!profile.data && !profile.data.onboarded_at;
  useEffect(() => {
    if (needsSetup && !setup) router.replace("/onboarding");
  }, [needsSetup, setup, router]);

  if (!isConfigured) return <SetupNotice />;

  if (setup) {
    return (
      <main className="mx-auto min-h-dvh w-full max-w-md px-5 pt-5 pb-10">
        {loading || !user ? <SkeletonRows rows={6} /> : children}
      </main>
    );
  }

  const active = (href: string) =>
    pathname === href || pathname.startsWith(href + "/") || (href === "/workout" && pathname.startsWith("/routine"));

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-5xl">
      <nav aria-label="Main" className="sticky top-0 hidden h-dvh w-52 shrink-0 flex-col border-r border-line px-3 py-6 md:flex">
        <Link href="/food" className="mb-6 flex items-center gap-2.5 px-4 text-2xl font-extrabold tracking-tight">
          <Image src="/logo.png" alt="" width={30} height={30} priority />
          jub
        </Link>
        <ul className="space-y-0.5">
          {NAV.map(({ href, label, icon: Icon }) => (
            <li key={href}>
              <Link
                href={href}
                aria-current={active(href) ? "page" : undefined}
                className={`flex h-11 items-center gap-3 rounded-full px-4 text-base font-semibold transition-colors duration-150 ${
                  active(href) ? "bg-surface-2 text-ink" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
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
        <div className="mx-auto w-full max-w-2xl">{loading || !user || needsSetup ? <SkeletonRows rows={6} /> : children}</div>
      </main>

      <nav
        aria-label="Main"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-20 px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:hidden"
      >
        {/* A floating pill, as on a phone app, so content scrolls behind it. */}
        <ul className="pointer-events-auto mx-auto grid max-w-sm grid-cols-4 gap-1 rounded-full border border-line bg-surface p-1.5 shadow-float">
          {NAV.map(({ href, label, icon: Icon }) => (
            <li key={href}>
              <Link
                href={href}
                aria-current={active(href) ? "page" : undefined}
                className={`flex h-12 flex-col items-center justify-center gap-0.5 rounded-full text-2xs font-semibold transition-colors duration-150 ${
                  active(href) ? "bg-surface-2 text-ink" : "text-ink-2"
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

"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { User } from "@supabase/supabase-js";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { isConfigured, supabase } from "@/lib/supabase";
import { startImports } from "@/lib/import-job";
import { startUnsaved } from "@/lib/unsaved";

type Auth = { user: User | null; loading: boolean };
const AuthContext = createContext<Auth>({ user: null, loading: true });
export const useAuth = () => useContext(AuthContext);

export type ThemeChoice = "system" | "light" | "dark";

export function readTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem("jub-theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(t: ThemeChoice) {
  try {
    if (t === "system") {
      localStorage.removeItem("jub-theme");
      delete document.documentElement.dataset.theme;
    } else {
      localStorage.setItem("jub-theme", t);
      document.documentElement.dataset.theme = t;
    }
  } catch {
    /* storage blocked: theme still applies for this page view */
  }
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
          mutations: { retry: 2 },
        },
      }),
  );
  const [auth, setAuth] = useState<Auth>({ user: null, loading: isConfigured });
  // Whose data is in the cache.
  const owner = useRef<string | null>(null);

  useEffect(() => {
    if (!isConfigured) return;
    const set = (user: User | null) => {
      // One account can also replace another without a sign-out, through an emailed link for example.
      const id = user?.id ?? null;
      if (owner.current && owner.current !== id) client.clear();
      owner.current = id;
      setAuth({ user, loading: false });
    };
    supabase.auth.getSession().then(({ data }) => set(data.session?.user ?? null));
    const { data: sub } = supabase.auth.onAuthStateChange((_event, session) => set(session?.user ?? null));
    return () => sub.subscription.unsubscribe();
  }, [client]);

  // Sets logged without signal are sent as soon as there is some, whatever screen is open.
  const userId = auth.user?.id;
  useEffect(() => (userId ? startUnsaved(userId, client) : undefined), [userId, client]);
  // The same goes for clearing up after an import that was cut off.
  useEffect(() => (userId ? startImports(userId, client) : undefined), [userId, client]);

  // On phones, a tap that swaps the screen (picking a food, opening a form) can deliver a
  // second click to whatever button now sits under the finger. A real click always starts
  // with a press on the thing being clicked; so if the press began on something that has
  // since been removed from the page, the click belongs to the old screen and is dropped.
  useEffect(() => {
    let pressed: EventTarget | null = null;
    const onDown = (e: PointerEvent) => {
      pressed = e.target;
    };
    const onClick = (e: MouseEvent) => {
      const from = pressed;
      // Keyboard and scripted clicks have no press behind them.
      if (e.detail === 0 || !(from instanceof Node)) return;
      if (!from.isConnected) {
        e.preventDefault();
        e.stopImmediatePropagation();
        pressed = null;
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  return (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  );
}

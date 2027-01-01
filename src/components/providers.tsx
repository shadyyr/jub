"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { User } from "@supabase/supabase-js";
import { createContext, useContext, useEffect, useState } from "react";
import { isConfigured, supabase } from "@/lib/supabase";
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

  useEffect(() => {
    if (!isConfigured) return;
    supabase.auth.getSession().then(({ data }) => {
      setAuth({ user: data.session?.user ?? null, loading: false });
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      setAuth({ user: session?.user ?? null, loading: false });
      if (event === "SIGNED_OUT") client.clear();
    });
    return () => sub.subscription.unsubscribe();
  }, [client]);

  // Sets logged without signal are sent as soon as there is some, whatever screen is open.
  const userId = auth.user?.id;
  useEffect(() => (userId ? startUnsaved(userId, client) : undefined), [userId, client]);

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

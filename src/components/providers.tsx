"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { User } from "@supabase/supabase-js";
import { createContext, useContext, useEffect, useState } from "react";
import { isConfigured, supabase } from "@/lib/supabase";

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

  return (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  );
}

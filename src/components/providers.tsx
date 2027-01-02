"use client";

import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import type { User } from "@supabase/supabase-js";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { isConfigured, supabase } from "@/lib/supabase";
import { startImports } from "@/lib/import-job";
import { startUnsaved } from "@/lib/unsaved";
import { clearNotices, watchSaves } from "./notices";

type Auth = {
  user: User | null;
  loading: boolean;
  /** There is a sign-in on this device, but the server that renews it could not be reached. */
  unreachable: boolean;
  /** Looks again for who is signed in. */
  retry: () => void;
};
const AuthContext = createContext<Auth>({ user: null, loading: true, unreachable: false, retry: () => {} });
export const useAuth = () => useContext(AuthContext);

/**
 * After one person leaves, the page is loaded anew before anyone else can use it. Something of theirs
 * may still be on its way, and a second try of it would be saved under the next person's name.
 */
let leaving = false;
function startAfresh() {
  if (leaving) return;
  leaving = true;
  // A moment later, as the question about unsaved changes is taken down first. It has been answered by then.
  const go = () => setTimeout(() => window.location.reload(), 50);
  // Without signal there would be no page to load, and nobody can sign in until there is.
  if (navigator.onLine) go();
  else window.addEventListener("online", go, { once: true });
}

/**
 * Starts over. The sign-in library goes on giving a failed answer for a minute, so asking it again
 * would not help. Without signal there would be no page to come back to.
 */
const reload = () => {
  if (navigator.onLine) window.location.reload();
};

export type ThemeChoice = "system" | "light" | "dark";

export function readTheme(): ThemeChoice {
  try {
    const t = localStorage.getItem("jub-theme");
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

// The page's background in each theme, for the browser's own bar around it.
const BAR = { light: "#f6f6f3", dark: "#111110" };

/** Colours the browser's bar to match a pinned theme, or leaves it to follow the device. */
function paintBar(t: ThemeChoice) {
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => {
    const color = BAR[t === "system" ? (/dark/.test(meta.media) ? "dark" : "light") : t];
    if (meta.content !== color) meta.content = color;
  });
}

export function applyTheme(t: ThemeChoice) {
  paintBar(t);
  if (t === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try {
    if (t === "system") localStorage.removeItem("jub-theme");
    else localStorage.setItem("jub-theme", t);
  } catch {
    /* storage blocked: theme still applies for this page view */
  }
}

// Coming back counts from either a hidden tab or another window. Someone logging on their phone beside
// an open laptop never hides the tab, and would find it out of date.
focusManager.setEventListener((back) => {
  if (typeof window === "undefined") return;
  const look = () => back();
  window.addEventListener("visibilitychange", look);
  window.addEventListener("focus", look);
  return () => {
    window.removeEventListener("visibilitychange", look);
    window.removeEventListener("focus", look);
  };
});

export function Providers({ children }: { children: React.ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false },
          // Without signal a save fails and says so. The default is to wait in silence and save later,
          // maybe long after the person has given up on it and done it again.
          mutations: { retry: (count) => !leaving && count < 2, networkMode: "always" },
        },
      }),
  );
  const [auth, setAuth] = useState<Omit<Auth, "retry">>({ user: null, loading: isConfigured, unreachable: false });
  // Whose data is in the cache.
  const owner = useRef<string | null>(null);

  useEffect(() => {
    if (!isConfigured) return;
    const set = (user: User | null) => {
      // One account can also replace another without a sign-out, through an emailed link for example.
      const id = user?.id ?? null;
      if (owner.current && owner.current !== id) {
        client.clear();
        clearNotices();
        startAfresh();
      }
      owner.current = id;
      setAuth({ user, loading: false, unreachable: false });
    };
    const look = async () => {
      // Only an expired sign-in takes any time, as it has to be renewed. The library keeps trying for
      // half a minute, so say something sooner. If it gets there in the end, the page opens by itself.
      const slow = setTimeout(() => setAuth({ user: null, loading: false, unreachable: true }), 8_000);
      const { data, error } = await supabase.auth.getSession();
      clearTimeout(slow);
      // An expired sign-in that could not be renewed just now is still a sign-in.
      if (!data.session && error?.name === "AuthRetryableFetchError") setAuth({ user: null, loading: false, unreachable: true });
      else set(data.session?.user ?? null);
    };
    void look();
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      // The first report says "nobody" for a server that could not be reached too, so that is left to the check above.
      if (event === "INITIAL_SESSION" && !session) return;
      set(session?.user ?? null);
    });
    return () => sub.subscription.unsubscribe();
  }, [client]);

  // Next writes these tags for the device's theme, and again on some navigations.
  useEffect(() => {
    const paint = () => paintBar(readTheme());
    paint();
    const watch = new MutationObserver(paint);
    watch.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ["content"] });
    return () => watch.disconnect();
  }, []);

  useEffect(() => watchSaves(client.getMutationCache()), [client]);

  // Sets logged without signal are sent as soon as there is some, whatever screen is open.
  const userId = auth.user?.id;
  const { unreachable } = auth;
  useEffect(() => {
    if (!unreachable) return;
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, [unreachable]);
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
      <AuthContext.Provider value={{ ...auth, retry: reload }}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  );
}

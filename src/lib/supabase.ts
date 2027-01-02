import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// An emailed link comes back with its outcome in the address after the "#". Read before anything
// else, as the app moves on to another page and the address is gone.
const hash = new URLSearchParams(typeof window === "undefined" ? "" : window.location.hash.slice(1));

/** Why an emailed link did not work. */
export const linkError: string | null = hash.get("error_code");

/** True when someone has just confirmed their email address. */
export const linkConfirmed = hash.has("access_token") && hash.get("type") === "signup";

// The address may carry a sign-in too. It is never used, or anyone could send a link that quietly
// signs people in to an account of the sender's. Taken out so it isn't left in the history.
if (hash.has("access_token")) window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);

export const isConfigured = Boolean(url && key);

// The publishable key is safe in the browser: Row Level Security decides what a
// signed-in user can read or write.
export const supabase: SupabaseClient = isConfigured
  ? createClient(url!, key!, { auth: { detectSessionInUrl: false } })
  : (new Proxy({}, {
      get() {
        throw new Error("Supabase is not configured. Add the keys to .env.local.");
      },
    }) as SupabaseClient);

/** Throws on a Supabase error so React Query surfaces it. */
export function unwrap<T>(res: { data: T | null; error: { message: string } | null }): T {
  if (res.error) throw new Error(res.error.message);
  return res.data as T;
}

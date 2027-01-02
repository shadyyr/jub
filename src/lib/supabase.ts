import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

/**
 * Why an emailed link did not work, which Supabase puts in the address after the "#". Read before
 * anything else, as the app moves on to another page and the address is gone.
 */
export const linkError: string | null =
  typeof window === "undefined" ? null : new URLSearchParams(window.location.hash.slice(1)).get("error_code");

export const isConfigured = Boolean(url && key);

// The publishable key is safe in the browser: Row Level Security decides what a
// signed-in user can read or write.
export const supabase: SupabaseClient = isConfigured
  ? createClient(url!, key!)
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

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Keeps /api/food for people signed in to jub. Without it, anyone could use the address to send
// requests to Open Food Facts in jub's name, and get jub shut out for everyone.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
let client: SupabaseClient | null = null;

/** Plenty for a person looking foods up, and little for a script. */
const PER_MINUTE = 40;
// Counted per running copy of the server. Not exact, but free, and enough to stop a runaway loop.
const recent = new Map<string, number[]>();

function tooMany(user: string): boolean {
  const since = Date.now() - 60_000;
  const times = (recent.get(user) ?? []).filter((t) => t > since);
  const over = times.length >= PER_MINUTE;
  if (!over) times.push(Date.now());
  recent.set(user, times);
  // Forget people who have gone quiet, so the list can't grow for ever.
  if (recent.size > 500) for (const [id, list] of recent) if (!list.some((t) => t > since)) recent.delete(id);
  return over;
}

/** The answer to send back instead, or null when the request may go ahead. */
export async function refuse(request: Request): Promise<Response | null> {
  const token = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1];
  const signIn = () => Response.json({ error: "Your sign-in has run out. Reload jub and try again." }, { status: 401 });
  if (!token || !url || !key) return signIn();
  client ??= createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8_000) }) },
  });
  // Checks the signature, here when the project's keys allow it and by asking Supabase otherwise.
  // A token that isn't one at all makes it throw rather than answer.
  const { data, error } = await client.auth.getClaims(token).catch((e: Error) => ({ data: null, error: e }));
  const user = data?.claims.role === "authenticated" ? data.claims.sub : null;
  if (!user) {
    if (error && error.name === "AuthRetryableFetchError") {
      return Response.json({ error: "Food search isn't available right now. Try again in a moment." }, { status: 503 });
    }
    return signIn();
  }
  if (tooMany(user)) return Response.json({ error: "That's a lot of searches. Wait a minute and try again." }, { status: 429 });
  return null;
}

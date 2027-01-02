import { addDays } from "./format";
import { scheduleOf } from "./schedule";
import { supabase } from "./supabase";
import type { RecentSession, Routine } from "./types";

/**
 * Saves the training days that passed with nothing logged as skipped, up to yesterday. Those dates
 * are then settled even if none was missed, so that a workout deleted later does not turn into a
 * skipped day. Says whether any were added. If it fails, the next visit to Workout does it.
 */
export async function settleMissed(routine: Routine, recent: RecentSession[], today: string): Promise<boolean> {
  const through = addDays(today, -1);
  if (routine.skips_through && routine.skips_through >= through) return false;
  const { missed } = scheduleOf(routine, recent, today);
  const { data } = await supabase.rpc("mark_missed_days", { p_routine: routine.id, p_through: through, p_days: missed });
  return !!data;
}

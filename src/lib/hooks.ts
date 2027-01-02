"use client";

import { useQuery } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";
import { useAuth } from "@/components/providers";
import { ymd } from "./format";
import { useWaitingEdits } from "./split-edits";
import { supabase, unwrap } from "./supabase";
import type { Exercise, Food, FoodEntry, HistorySession, Profile, RecentSession, Routine, SavedMeal } from "./types";

function onClock(check: () => void) {
  const timer = setInterval(check, 60_000);
  document.addEventListener("visibilitychange", check);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
  };
}

/** Today's date, kept right while the app stays open past midnight or comes back from the background. */
export function useToday(): string {
  return useSyncExternalStore(onClock, () => ymd(), () => ymd());
}

export function useProfile() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["profile", user?.id],
    enabled: !!user,
    // Goals can be changed on another device, so look again on coming back to the app.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<Profile> => {
      const existing = unwrap(await supabase.from("profiles").select("*").eq("id", user!.id).maybeSingle());
      if (existing) return existing as Profile;
      // First visit: create the row with default goals.
      return unwrap(await supabase.from("profiles").upsert({ id: user!.id }).select().single()) as Profile;
    },
  });
}

export function useEntries(date: string) {
  return useQuery({
    queryKey: ["entries", date],
    // Food can be logged on another device, so look again on coming back to the app.
    refetchOnWindowFocus: true,
    queryFn: async () =>
      unwrap(
        await supabase.from("food_entries").select("*").eq("entry_date", date).order("created_at"),
      ) as FoodEntry[],
  });
}

/** How many of the latest foods are kept at hand. */
export const FOODS_AT_HAND = 200;

export function useMyFoods() {
  return useQuery({
    queryKey: ["foods"],
    refetchOnWindowFocus: true,
    queryFn: async () =>
      unwrap(
        await supabase.from("foods").select("*").order("last_used_at", { ascending: false }).limit(FOODS_AT_HAND),
      ) as Food[],
  });
}

export function useExercises() {
  return useQuery({
    queryKey: ["exercises"],
    queryFn: async () => unwrap(await supabase.from("exercises").select("id,name").order("name")) as Exercise[],
  });
}

const ROUTINE_SELECT = "id,name,is_active,schedule_from,skips_through,starts_on,starts_on_set_at,routine_days(*,routine_day_exercises(*,exercises(id,name)))";

function sortRoutine(r: Routine): Routine {
  r.routine_days.sort((a, b) => a.position - b.position);
  for (const d of r.routine_days) d.routine_day_exercises.sort((a, b) => a.position - b.position);
  return r;
}

/** All routines, fully expanded and sorted, with edits still being saved on top. There are only ever a few. */
export function useRoutines() {
  const waiting = useWaitingEdits();
  const query = useQuery({
    queryKey: ["routines"],
    queryFn: async () => {
      const rows = unwrap(await supabase.from("routines").select(ROUTINE_SELECT).order("created_at")) as unknown as Routine[];
      return rows.map(sortRoutine);
    },
    select: useCallback(
      (saved: Routine[]) => waiting.reduce((splits, e) => (e.patch ? e.patch(splits) : splits), saved),
      [waiting],
    ),
  });
  // Workout only records missed days from a split that has settled.
  return { ...query, isFetching: query.isFetching || waiting.length > 0 } as typeof query;
}

/** The latest workouts, newest first: enough to tell where the split has got to. */
export function useRecentSessions() {
  return useQuery({
    queryKey: ["sessions-recent"],
    // A workout started on the phone has to be there when the laptop is picked up again, or it is started twice.
    refetchOnWindowFocus: "always",
    queryFn: async () =>
      unwrap(
        await supabase
          .from("workout_sessions")
          .select("*,set_logs(id),session_exercise_status(status)")
          .order("session_date", { ascending: false })
          .order("started_at", { ascending: false })
          .limit(20),
      ) as unknown as RecentSession[],
  });
}

export const HISTORY_LIMIT = 300;

const HISTORY_SELECT =
  "id,day_name,session_date,started_at,completed_at,routine_day_id,set_logs(exercise_id,set_number,weight,reps,exercises(name)),session_exercise_status(exercise_id,status,exercises(name))";

/** One workout as it is in the database right now, or null if it is gone. */
export const fetchWorkout = async (id: string) =>
  unwrap(await supabase.from("workout_sessions").select(HISTORY_SELECT).eq("id", id).retry(false).maybeSingle()) as unknown as HistorySession | null;

/** A day that was missed altogether: nothing logged and every exercise skipped. */
export const isSkippedDay = (s: HistorySession) =>
  s.set_logs.length === 0 && s.session_exercise_status.length > 0 && s.session_exercise_status.every((x) => x.status === "skipped");

/** A workout that was started and then had everything in it cleared. */
export const isEmptyDay = (s: HistorySession) => s.set_logs.length === 0 && s.session_exercise_status.length === 0;

/** Logged workouts, newest first, and the date of the first one with a set in it, which week 1 starts on. */
export function useWorkoutHistory() {
  return useQuery({
    queryKey: ["history", "weeks"],
    queryFn: async () => {
      // Days marked as skipped before anyone trained don't start the count.
      const first = unwrap(
        await supabase.from("workout_sessions").select("session_date,set_logs!inner(id)").order("session_date").limit(1),
      ) as { session_date: string }[];
      const sessions = unwrap(
        await supabase
          .from("workout_sessions")
          .select(HISTORY_SELECT)
          .order("session_date", { ascending: false })
          .order("started_at", { ascending: false })
          .limit(HISTORY_LIMIT),
      ) as unknown as HistorySession[];
      return { start: first[0]?.session_date ?? sessions.at(-1)?.session_date ?? null, sessions };
    },
  });
}

export function useSavedMeals() {
  return useQuery({
    queryKey: ["meals"],
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const rows = unwrap(
        await supabase
          .from("meals")
          .select("id,name,servings_made,meal_items(id,name,brand,serving_label,serving_amount,serving_unit,servings,position,kcal,protein,carbs,fat,nutrients)")
          .order("last_used_at", { ascending: false }),
      ) as unknown as SavedMeal[];
      for (const m of rows) m.meal_items.sort((a, b) => a.position - b.position);
      return rows;
    },
  });
}

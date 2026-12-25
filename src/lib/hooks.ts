"use client";

import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { useAuth } from "@/components/providers";
import { ymd } from "./format";
import { supabase, unwrap } from "./supabase";
import type { Exercise, Food, FoodEntry, Profile, Routine, SavedMeal, WorkoutSession } from "./types";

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
    staleTime: Infinity,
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
    queryFn: async () =>
      unwrap(
        await supabase.from("food_entries").select("*").eq("entry_date", date).order("created_at"),
      ) as FoodEntry[],
  });
}

export function useMyFoods() {
  return useQuery({
    queryKey: ["foods"],
    queryFn: async () =>
      unwrap(
        await supabase.from("foods").select("*").order("last_used_at", { ascending: false }).limit(200),
      ) as Food[],
  });
}

export function useExercises() {
  return useQuery({
    queryKey: ["exercises"],
    queryFn: async () => unwrap(await supabase.from("exercises").select("id,name").order("name")) as Exercise[],
  });
}

const ROUTINE_SELECT = "id,name,is_active,schedule_from,starts_on,starts_on_set_at,routine_days(*,routine_day_exercises(*,exercises(id,name)))";

function sortRoutine(r: Routine): Routine {
  r.routine_days.sort((a, b) => a.position - b.position);
  for (const d of r.routine_days) d.routine_day_exercises.sort((a, b) => a.position - b.position);
  return r;
}

/** All routines, fully expanded and sorted. There are only ever a few. */
export function useRoutines() {
  return useQuery({
    queryKey: ["routines"],
    queryFn: async () => {
      const rows = unwrap(await supabase.from("routines").select(ROUTINE_SELECT).order("created_at")) as unknown as Routine[];
      return rows.map(sortRoutine);
    },
  });
}

/** The latest workouts, newest first: enough to tell where the split has got to. */
export function useRecentSessions() {
  return useQuery({
    queryKey: ["sessions-recent"],
    queryFn: async () =>
      unwrap(
        await supabase
          .from("workout_sessions")
          .select("*")
          .order("session_date", { ascending: false })
          .order("started_at", { ascending: false })
          .limit(10),
      ) as WorkoutSession[],
  });
}

export function useSavedMeals() {
  return useQuery({
    queryKey: ["meals"],
    queryFn: async () => {
      const rows = unwrap(
        await supabase
          .from("meals")
          .select("id,name,servings_made,meal_items(name,brand,serving_label,serving_amount,serving_unit,servings,position,kcal,protein,carbs,fat,nutrients)")
          .order("last_used_at", { ascending: false }),
      ) as unknown as SavedMeal[];
      for (const m of rows) m.meal_items.sort((a, b) => a.position - b.position);
      return rows;
    },
  });
}

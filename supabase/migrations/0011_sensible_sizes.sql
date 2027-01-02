-- Everyone shares one small database, and until now a name could be megabytes long. These limits are
-- far above anything a person types, and keep one account from filling it up for everybody.
alter table public.foods
  add constraint foods_size check (length(name) <= 500 and length(brand) <= 500 and length(serving_label) <= 500 and length(barcode) <= 50 and pg_column_size(nutrients) <= 4000);
alter table public.food_entries
  add constraint food_entries_size check (length(name) <= 500 and length(brand) <= 500 and length(serving_label) <= 500 and pg_column_size(nutrients) <= 4000);
alter table public.meals add constraint meals_size check (length(name) <= 500);
alter table public.meal_items
  add constraint meal_items_size check (length(name) <= 500 and length(brand) <= 500 and length(serving_label) <= 500 and pg_column_size(nutrients) <= 4000);
alter table public.exercises add constraint exercises_size check (length(name) <= 500);
alter table public.routines add constraint routines_size check (length(name) <= 500);
alter table public.routine_days add constraint routine_days_size check (length(name) <= 500);
alter table public.workout_sessions
  add constraint workout_sessions_size check (length(day_name) <= 500 and length(notes) <= 5000);

-- Supabase hands these out by default. The app uses none of them, and emptying a table ignores whose rows are in it.
revoke truncate, references, trigger on all tables in schema public from authenticated;
alter default privileges in schema public revoke truncate, references, trigger on tables from authenticated;

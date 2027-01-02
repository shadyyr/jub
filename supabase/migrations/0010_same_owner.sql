-- A row can only hang off a parent that belongs to the same person. Until now the policies checked
-- a row's own user_id and nothing else, so someone who knew the id of another person's workout
-- could attach a set to it. Nobody could read anything that way, but it could block that person
-- from saving the same set.
--
-- A parent that does not exist is let through here, and then refused by its foreign key as before.
-- The app relies on that answer to tell a deleted workout or exercise from a real refusal.
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create function private.routine_is_mine(p_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.routines where id = p_id and user_id <> (select auth.uid())) $$;
create function private.routine_day_is_mine(p_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.routine_days where id = p_id and user_id <> (select auth.uid())) $$;
create function private.exercise_is_mine(p_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.exercises where id = p_id and user_id <> (select auth.uid())) $$;
create function private.session_is_mine(p_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.workout_sessions where id = p_id and user_id <> (select auth.uid())) $$;
create function private.food_is_mine(p_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.foods where id = p_id and user_id <> (select auth.uid())) $$;
create function private.meal_is_mine(p_id uuid) returns boolean
language sql stable security definer set search_path = ''
as $$ select not exists (select 1 from public.meals where id = p_id and user_id <> (select auth.uid())) $$;

revoke execute on all functions in schema private from public, anon;
grant execute on all functions in schema private to authenticated;

-- Only what may be written changes. What each person can see stays as it was.
alter policy "own rows" on public.routine_days
  with check (user_id = (select auth.uid()) and private.routine_is_mine(routine_id));
alter policy "own rows" on public.routine_day_exercises
  with check (user_id = (select auth.uid()) and private.routine_day_is_mine(routine_day_id) and private.exercise_is_mine(exercise_id));
alter policy "own rows" on public.workout_sessions
  with check (user_id = (select auth.uid()) and private.routine_day_is_mine(routine_day_id));
alter policy "own rows" on public.set_logs
  with check (user_id = (select auth.uid()) and private.session_is_mine(session_id) and private.exercise_is_mine(exercise_id));
alter policy "own rows" on public.session_exercise_status
  with check (user_id = (select auth.uid()) and private.session_is_mine(session_id) and private.exercise_is_mine(exercise_id));
alter policy "own rows" on public.food_entries
  with check (user_id = (select auth.uid()) and private.food_is_mine(food_id));
alter policy "own rows" on public.meal_items
  with check (user_id = (select auth.uid()) and private.meal_is_mine(meal_id));

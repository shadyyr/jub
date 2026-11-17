-- jub schema: food diary + workout log. Every table is per-user and locked down with RLS.

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  calorie_goal integer not null default 2200 check (calorie_goal between 0 and 20000),
  protein_goal integer not null default 160 check (protein_goal >= 0),
  carb_goal integer not null default 240 check (carb_goal >= 0),
  fat_goal integer not null default 70 check (fat_goal >= 0),
  created_at timestamptz not null default now()
);

create table public.foods (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  barcode text,
  name text not null,
  brand text,
  serving_label text not null default '1 serving',
  serving_grams numeric check (serving_grams is null or serving_grams > 0),
  kcal numeric not null default 0 check (kcal >= 0),
  protein numeric not null default 0 check (protein >= 0),
  carbs numeric not null default 0 check (carbs >= 0),
  fat numeric not null default 0 check (fat >= 0),
  source text not null default 'custom' check (source in ('custom', 'off')),
  last_used_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index foods_user_barcode_key on public.foods (user_id, barcode) where barcode is not null;
create index foods_user_recent_idx on public.foods (user_id, last_used_at desc);

create table public.food_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  entry_date date not null,
  meal text not null check (meal in ('breakfast', 'lunch', 'dinner', 'snack')),
  food_id uuid references public.foods (id) on delete set null,
  -- Snapshot of the food at log time, per serving, so editing a food never rewrites history.
  name text not null,
  brand text,
  serving_label text not null,
  servings numeric not null default 1 check (servings > 0),
  kcal numeric not null default 0,
  protein numeric not null default 0,
  carbs numeric not null default 0,
  fat numeric not null default 0,
  created_at timestamptz not null default now()
);
create index food_entries_user_date_idx on public.food_entries (user_id, entry_date);
create index food_entries_food_idx on public.food_entries (food_id);

create table public.exercises (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  created_at timestamptz not null default now()
);
create unique index exercises_user_name_key on public.exercises (user_id, lower(name));

create table public.routines (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  is_active boolean not null default false,
  created_at timestamptz not null default now()
);
create index routines_user_idx on public.routines (user_id);

create table public.routine_days (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  routine_id uuid not null references public.routines (id) on delete cascade,
  position integer not null default 0,
  name text not null,
  is_rest boolean not null default false
);
create index routine_days_routine_idx on public.routine_days (routine_id);
create index routine_days_user_idx on public.routine_days (user_id);

create table public.routine_day_exercises (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  routine_day_id uuid not null references public.routine_days (id) on delete cascade,
  exercise_id uuid not null references public.exercises (id) on delete cascade,
  position integer not null default 0,
  target_sets integer not null default 2 check (target_sets between 1 and 20),
  rep_min integer not null default 8 check (rep_min >= 1),
  rep_max integer check (rep_max is null or rep_max >= rep_min),
  to_failure boolean not null default false
);
create index rde_day_idx on public.routine_day_exercises (routine_day_id);
create index rde_exercise_idx on public.routine_day_exercises (exercise_id);
create index rde_user_idx on public.routine_day_exercises (user_id);

create table public.workout_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  routine_day_id uuid references public.routine_days (id) on delete set null,
  day_name text not null,
  session_date date not null,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  notes text
);
create index workout_sessions_user_idx on public.workout_sessions (user_id, started_at desc);
create index workout_sessions_day_idx on public.workout_sessions (routine_day_id);

create table public.set_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  session_id uuid not null references public.workout_sessions (id) on delete cascade,
  exercise_id uuid not null references public.exercises (id) on delete cascade,
  set_number integer not null check (set_number >= 1),
  weight numeric not null check (weight >= 0),
  reps integer not null check (reps >= 0),
  created_at timestamptz not null default now(),
  unique (session_id, exercise_id, set_number)
);
create index set_logs_exercise_idx on public.set_logs (exercise_id);
create index set_logs_user_idx on public.set_logs (user_id);

create table public.session_exercise_status (
  session_id uuid not null references public.workout_sessions (id) on delete cascade,
  exercise_id uuid not null references public.exercises (id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  status text not null check (status in ('skipped', 'injury')),
  primary key (session_id, exercise_id)
);
create index ses_exercise_idx on public.session_exercise_status (exercise_id);
create index ses_user_idx on public.session_exercise_status (user_id);

-- Row Level Security: a signed-in user can only touch rows they own.
alter table public.profiles enable row level security;
create policy "own profile" on public.profiles for all to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

do $$
declare t text;
begin
  foreach t in array array[
    'foods', 'food_entries', 'exercises', 'routines', 'routine_days',
    'routine_day_exercises', 'workout_sessions', 'set_logs', 'session_exercise_status'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format(
      'create policy "own rows" on public.%I for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))',
      t
    );
  end loop;
end $$;

-- For each exercise, every set from the most recent earlier session that logged it,
-- whichever day of the split that session was. Runs as the caller, so RLS applies.
create function public.last_sets(p_exercise_ids uuid[], p_exclude uuid default null)
returns table (
  exercise_id uuid, session_id uuid, session_date date, day_name text,
  set_number integer, weight numeric, reps integer
)
language sql stable security invoker set search_path = ''
as $$
  with latest as (
    select distinct on (sl.exercise_id) sl.exercise_id, ws.id as session_id, ws.session_date, ws.day_name
    from public.set_logs sl
    join public.workout_sessions ws on ws.id = sl.session_id
    where sl.exercise_id = any (p_exercise_ids)
      and (p_exclude is null or ws.id <> p_exclude)
    order by sl.exercise_id, ws.session_date desc, ws.started_at desc
  )
  select l.exercise_id, l.session_id, l.session_date, l.day_name, sl.set_number, sl.weight, sl.reps
  from latest l
  join public.set_logs sl on sl.session_id = l.session_id and sl.exercise_id = l.exercise_id
  order by l.exercise_id, sl.set_number;
$$;
revoke execute on function public.last_sets(uuid[], uuid) from public, anon;
grant execute on function public.last_sets(uuid[], uuid) to authenticated;

-- The API reaches these tables as the signed-in role only; anonymous visitors get nothing.
grant select, insert, update, delete on all tables in schema public to authenticated;
revoke all on all tables in schema public from anon;

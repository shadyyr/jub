-- Meals: a saved combination of foods (a recipe or a meal-prep batch) that makes
-- a number of servings, so one serving can be logged in a tap.
create table public.meals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(trim(name)) > 0),
  servings_made numeric not null default 1 check (servings_made > 0),
  last_used_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create index meals_user_recent_idx on public.meals (user_id, last_used_at desc);

-- One ingredient of a meal. The food's numbers are copied in per serving, so the meal
-- does not change if the original food is edited or removed. `servings` is how much of
-- it goes into the whole batch.
create table public.meal_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  meal_id uuid not null references public.meals (id) on delete cascade,
  position integer not null default 0,
  name text not null,
  brand text,
  serving_label text not null,
  serving_grams numeric check (serving_grams is null or serving_grams > 0),
  servings numeric not null default 1 check (servings > 0),
  kcal numeric not null default 0,
  protein numeric not null default 0,
  carbs numeric not null default 0,
  fat numeric not null default 0
);
create index meal_items_meal_idx on public.meal_items (meal_id);
create index meal_items_user_idx on public.meal_items (user_id);

alter table public.meals enable row level security;
alter table public.meal_items enable row level security;
create policy "own rows" on public.meals for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "own rows" on public.meal_items for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.meals, public.meal_items to authenticated;
revoke all on public.meals, public.meal_items from anon;

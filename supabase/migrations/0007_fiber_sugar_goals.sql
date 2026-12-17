-- Daily targets beyond the big three: fiber is a floor to reach, added sugar a ceiling
-- to stay under. Defaults are the US label daily values.
alter table public.profiles
  add column fiber_goal integer not null default 28 check (fiber_goal between 0 and 1000),
  add column added_sugar_goal integer not null default 50 check (added_sugar_goal between 0 and 1000);

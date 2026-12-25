-- The date the first day of the split falls on, chosen by the person, and when they chose it.
-- Workouts logged after that moment move the split on from there, as they do without a date.
alter table public.routines
  add column starts_on date,
  add column starts_on_set_at timestamptz;

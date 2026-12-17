-- Nutrients beyond calories, protein, carbs and fat (fiber, sugars, sodium, ...), per
-- serving like the macros. Keys are only present when the label lists them, so "not
-- listed" stays distinct from zero.
alter table public.foods add column nutrients jsonb not null default '{}'::jsonb;
alter table public.food_entries add column nutrients jsonb not null default '{}'::jsonb;
alter table public.meal_items add column nutrients jsonb not null default '{}'::jsonb;

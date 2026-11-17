-- Remember the amount and unit a food was logged in ("2 cups"), so the diary shows it
-- back that way instead of as a fraction of the label's serving.
alter table public.food_entries
  add column logged_amount numeric check (logged_amount is null or logged_amount > 0),
  add column logged_unit text check (logged_unit in ('g', 'oz', 'lb', 'ml', 'floz', 'cup', 'tbsp', 'tsp', 'l'));

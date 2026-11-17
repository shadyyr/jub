-- Foods were only measurable by weight. A serving now has an amount and a unit, so
-- drinks like milk can be measured by volume (ml) instead of grams.
alter table public.foods rename column serving_grams to serving_amount;
alter table public.foods add column serving_unit text not null default 'g' check (serving_unit in ('g', 'ml'));

alter table public.meal_items rename column serving_grams to serving_amount;
alter table public.meal_items add column serving_unit text not null default 'g' check (serving_unit in ('g', 'ml'));

-- Foods already saved from a drink's label stored millilitres in the grams column.
update public.foods set serving_unit = 'ml'
  where serving_amount is not null and serving_label ~* '(\d\s*ml\b|\bml\b|fl\.?\s*oz|millilit)';
update public.meal_items set serving_unit = 'ml'
  where serving_amount is not null and serving_label ~* '(\d\s*ml\b|\bml\b|fl\.?\s*oz|millilit)';

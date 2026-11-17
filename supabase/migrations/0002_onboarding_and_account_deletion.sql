-- What the setup screen asks, kept so goals can be recalculated later.
alter table public.profiles
  add column onboarded_at timestamptz,
  add column sex text check (sex in ('male', 'female')),
  add column age integer check (age between 13 and 100),
  add column height_in numeric check (height_in between 36 and 96),
  add column weight_lb numeric check (weight_lb between 50 and 700),
  add column goal_weight_lb numeric check (goal_weight_lb between 50 and 700),
  add column activity text check (activity in ('sedentary', 'light', 'moderate', 'very')),
  add column goal text check (goal in ('lose', 'maintain', 'gain')),
  add column rate_lb_per_week numeric check (rate_lb_per_week between 0 and 2);

-- Lets a signed-in user delete their own account. Removing the auth row cascades to
-- every table, because each one references auth.users with on delete cascade.
create function public.delete_own_account()
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception 'Not signed in';
  end if;
  delete from auth.users where id = (select auth.uid());
end;
$$;
revoke execute on function public.delete_own_account() from public, anon;
grant execute on function public.delete_own_account() to authenticated;

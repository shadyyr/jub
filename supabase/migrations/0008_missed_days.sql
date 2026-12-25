-- The split follows the calendar: a training day that passes with nothing logged is
-- recorded as a session with every exercise skipped.
alter table public.routines
  -- When this split was last put into use. Days before it are never counted as missed.
  add column schedule_from date,
  -- Missed days are settled up to and including this date. Without it, a skipped day
  -- deleted from History would come straight back.
  add column skips_through date;

-- Records missed days once, however many devices ask at the same time: the update takes the
-- row lock, so a second caller sees the new date and does nothing. The app works out which
-- day of the split fell on which date. Runs as the caller, so RLS applies.
create function public.mark_missed_days(p_routine uuid, p_through date, p_days jsonb)
returns integer
language plpgsql security invoker set search_path = ''
as $$
declare
  v_before date;
  v_missed record;
  v_session uuid;
  v_count integer := 0;
begin
  select skips_through into v_before from public.routines where id = p_routine for update;
  if not found or v_before >= p_through then
    return 0;
  end if;
  update public.routines set skips_through = p_through where id = p_routine;

  for v_missed in
    select d.id, d.name, m.date
    from jsonb_to_recordset(p_days) as m(day_id uuid, date date)
    join public.routine_days d on d.id = m.day_id and d.routine_id = p_routine and not d.is_rest
    where m.date <= p_through
      and (v_before is null or m.date > v_before)
      and exists (select 1 from public.routine_day_exercises x where x.routine_day_id = d.id)
      and not exists (select 1 from public.workout_sessions w where w.session_date = m.date)
    order by m.date
  loop
    insert into public.workout_sessions (routine_day_id, day_name, session_date, started_at, completed_at)
    values (v_missed.id, v_missed.name, v_missed.date, v_missed.date + time '12:00', v_missed.date + time '12:00')
    returning id into v_session;
    insert into public.session_exercise_status (session_id, exercise_id, status)
    select distinct v_session, x.exercise_id, 'skipped'
    from public.routine_day_exercises x where x.routine_day_id = v_missed.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.mark_missed_days(uuid, date, jsonb) from public, anon;
grant execute on function public.mark_missed_days(uuid, date, jsonb) to authenticated;

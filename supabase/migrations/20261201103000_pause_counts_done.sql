-- A pause, including the discard column, counts as finished work.
-- The bar is 100 and the open sprint stay moves to done, so the
-- fortnight no longer lists it under comprometido.

create or replace function private.ticket_finished(p_ticket_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
      select 1
      from public.tickets t
      join public.statuses s on s.id = t.status_id
      where t.id = p_ticket_id
        and s.kind in ('close', 'pause')
    );
$$;

create or replace function private.measure_progress(p_ticket_id uuid)
returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  rec public.tickets;
  current_kind text;
  measured_weight int;
  measured_position int;
  prior numeric;
begin
  select * into rec from public.tickets where id = p_ticket_id;
  if rec.id is null then
    return null;
  end if;

  select s.kind into current_kind
  from public.statuses s
  where s.id = rec.status_id;

  if current_kind in ('close', 'pause') then
    return 100;
  end if;

  if private.has_children(rec.id) then
    return coalesce(private.rolled_progress(rec.id), 0);
  end if;

  select s.weight, s.position into measured_weight, measured_position
  from public.statuses s
  where s.id = rec.status_id
    and s.company_id = rec.company_id
    and s.kind = 'work';

  if measured_position is null then
    return 0;
  end if;

  select coalesce(sum(s.weight), 0) into prior
  from public.statuses s
  where s.company_id = rec.company_id
    and s.kind = 'work'
    and s.position < measured_position;

  return round(prior + (rec.local_percent::numeric / 100) * measured_weight, 1);
end;
$$;

update public.ticket_sprint_stays stay
set outcome = 'done'
from public.tickets t
join public.statuses s on s.id = t.status_id
where stay.ticket_id = t.id
  and stay.sprint_id = t.sprint_id
  and stay.outcome = 'open'
  and s.kind = 'pause';

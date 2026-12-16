-- The earlier migration already stored a fixed minute list and the hot-fix mark.
-- Keep the mark. Store the estimate as the words the person wrote.

alter table public.tickets
  add column if not exists approx_time text;

do $$
begin
  if exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'tickets'
      and column_name = 'approx_minutes'
  ) then
    execute $copy$
      update public.tickets
      set approx_time = case approx_minutes
        when 30 then '30 min'
        when 60 then '1 hora'
        when 120 then '2 horas'
        when 240 then '4 horas'
        when 480 then '1 día'
        when 960 then '2 días'
        when 2400 then '1 semana'
      end
      where approx_minutes is not null
        and approx_time is null
    $copy$;
  end if;
end
$$;

drop view if exists public.ticket_rows;

alter table public.tickets
  drop column if exists approx_minutes;

alter table public.tickets
  drop constraint if exists tickets_approx_time_check;

alter table public.tickets
  add constraint tickets_approx_time_check
  check (
    approx_time is null
    or (approx_time = btrim(approx_time) and char_length(approx_time) between 1 and 40)
  );

grant select (approx_time) on public.tickets to authenticated;
grant update (approx_time) on public.tickets to authenticated;

create view public.ticket_rows
with (security_invoker = true) as
select
  t.id,
  t.company_id,
  t.public_number,
  t.title,
  t.body,
  t.contact_email,
  t.status_id,
  t.resume_status_id,
  t.local_percent,
  t.priority,
  t.estimate,
  t.autonomy,
  t.sprint_id,
  t.assignee_id,
  t.agent_lease_until,
  t.created_at,
  t.updated_at,
  t.parent_id,
  s.name as status_name,
  s.kind as status_kind,
  s.position as status_position,
  private.ticket_progress(t.id) as progress,
  t.rank,
  t.version_id,
  t.contact_name,
  t.approx_time,
  t.hotfix
from public.tickets t
join public.statuses s on s.id = t.status_id;

grant select on public.ticket_rows to authenticated;

notify pgrst, 'reload schema';

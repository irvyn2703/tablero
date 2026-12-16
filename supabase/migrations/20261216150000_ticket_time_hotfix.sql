-- A ticket can carry a rough time, written as the person estimates it, and a hot-fix mark.
-- The size stays a separate guess of how big the work is.

alter table public.tickets
  add column approx_time text;

alter table public.tickets
  add constraint tickets_approx_time_check
  check (
    approx_time is null
    or (approx_time = btrim(approx_time) and char_length(approx_time) between 1 and 40)
  );

alter table public.tickets
  add column hotfix boolean not null default false;

grant select (approx_time, hotfix) on public.tickets to authenticated;
grant update (approx_time, hotfix) on public.tickets to authenticated;

create or replace view public.ticket_rows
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

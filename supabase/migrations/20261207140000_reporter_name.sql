-- The public form asks who is writing. A mail address is only a way to
-- write back, so the board keeps the name on its own.

alter table public.tickets
  add column contact_name text;

alter table public.tickets
  add constraint tickets_contact_name_check
  check (contact_name is null or char_length(contact_name) between 1 and 80);

grant select (contact_name) on public.tickets to authenticated;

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
  t.contact_name
from public.tickets t
join public.statuses s on s.id = t.status_id;

grant select on public.ticket_rows to authenticated;

drop function public.create_ticket_from_intake(text, text, text, text);

create function public.create_ticket_from_intake(
  p_token text,
  p_title text,
  p_body text default '',
  p_email text default null,
  p_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  link public.intake_links;
  recent int;
  reporter text := btrim(coalesce(p_name, ''));
  created jsonb;
begin
  if reporter = '' then
    raise exception 'el nombre es obligatorio';
  end if;
  if char_length(reporter) > 80 then
    raise exception 'el nombre es demasiado largo';
  end if;

  link := private.intake_link(p_token);
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(link.id::text));

  select count(*) into recent
  from public.tickets t
  where t.intake_link_id = link.id
    and t.created_at > pg_catalog.now() - interval '1 hour';

  if recent >= link.hourly_limit then
    raise exception 'la liga llegó al límite de esta hora';
  end if;

  created := private.insert_ticket(link.company_id, p_title, p_body, p_email, link.id);

  update public.tickets
  set contact_name = reporter
  where id = (created->>'id')::uuid;

  return created;
end;
$$;

revoke all on function public.create_ticket_from_intake(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.create_ticket_from_intake(text, text, text, text, text) to anon, authenticated;

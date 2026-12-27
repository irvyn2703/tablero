-- Hub: assigned work tickets and the company status list.
-- The agent token belongs to the company. Assigned means the owner,
-- unless p_assignee names another member alias.
-- Only parent tickets. A parent with children cannot change status by hand.

create or replace function public.agent_hub_board(
  p_token text,
  p_assignee text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ctx record;
  company_name text;
  assignee uuid;
  statuses jsonb;
  tickets jsonb;
begin
  select * into ctx from private.agent_context(p_token);

  select c.name into company_name
  from public.companies c
  where c.id = ctx.company_id;

  if p_assignee is not null and btrim(p_assignee) <> '' then
    select m.user_id into assignee
    from public.company_members m
    where m.company_id = ctx.company_id
      and lower(btrim(coalesce(m.alias, ''))) = lower(btrim(p_assignee));
    if assignee is null then
      raise exception 'asignado no encontrado';
    end if;
  else
    select m.user_id into assignee
    from public.company_members m
    where m.company_id = ctx.company_id
      and m.role = 'owner'
    order by m.user_id
    limit 1;
    if assignee is null then
      raise exception 'la empresa no tiene dueño';
    end if;
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', s.id,
      'name', s.name,
      'kind', s.kind,
      'position', s.position
    )
    order by s.position
  ), '[]'::jsonb) into statuses
  from public.statuses s
  where s.company_id = ctx.company_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', t.id,
      'key', private.ticket_key(ctx.company_id, t.public_number),
      'title', t.title,
      'status', s.name,
      'percent', private.measure_progress(t.id),
      'priority', t.priority,
      'hotfix', private.ticket_is_hotfix(t.id),
      'hasChildren', private.has_children(t.id),
      'updatedAt', t.updated_at
    )
    order by t.priority asc, t.updated_at desc
  ), '[]'::jsonb) into tickets
  from public.tickets t
  join public.statuses s on s.id = t.status_id
  where t.company_id = ctx.company_id
    and t.assignee_id = assignee
    and t.parent_id is null
    and s.kind = 'work';

  return jsonb_build_object(
    'company', company_name,
    'statuses', statuses,
    'tickets', tickets
  );
end;
$$;

revoke all on function public.agent_hub_board(text, text) from public;
grant execute on function public.agent_hub_board(text, text) to anon, authenticated;

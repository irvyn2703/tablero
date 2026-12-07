-- The agent can split a ticket the same way the board does.
-- A child stays in the first work status and never carries a sprint or a version.

create or replace function public.agent_create_child_ticket(
  p_token text,
  p_parent_id uuid,
  p_title text,
  p_estimate text default 'm',
  p_priority int default 3,
  p_autonomy text default 'suggest',
  p_assignee text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ctx record;
  parent public.tickets;
  created jsonb;
  child uuid;
  assignee uuid;
  assignee_name text;
  found int;
  status_name text;
  number int;
begin
  p_estimate := coalesce(p_estimate, 'm');
  p_priority := coalesce(p_priority, 3);
  p_autonomy := coalesce(p_autonomy, 'suggest');
  if private.estimate_rank(p_estimate) is null then
    raise exception 'el tamaño tiene que ser xs, s, m o l';
  end if;
  if p_priority is null or p_priority not between 1 and 4 then
    raise exception 'la prioridad va de 1 a 4';
  end if;
  if p_autonomy is null or p_autonomy not in ('suggest', 'pull', 'human') then
    raise exception 'la autonomía tiene que ser suggest, pull o human';
  end if;

  select * into ctx from private.agent_context(p_token);

  if nullif(btrim(coalesce(p_assignee, '')), '') is not null then
    select count(*)::int into found
    from public.company_members m
    where m.company_id = ctx.company_id
      and lower(m.alias) = lower(btrim(p_assignee));
    if found = 0 then
      raise exception 'miembro no encontrado';
    end if;
    if found > 1 then
      raise exception 'hay más de un miembro con ese alias';
    end if;
    select m.user_id, m.alias into assignee, assignee_name
    from public.company_members m
    where m.company_id = ctx.company_id
      and lower(m.alias) = lower(btrim(p_assignee));
  end if;

  select * into parent
  from public.tickets
  where id = p_parent_id
    and company_id = ctx.company_id
  for update;

  if parent.id is null then
    raise exception 'ticket no encontrado';
  end if;
  if parent.parent_id is not null then
    raise exception 'un hijo no tiene hijos';
  end if;

  created := private.insert_ticket(ctx.company_id, p_title, '', null, null);
  child := (created ->> 'id')::uuid;

  update public.tickets
    set parent_id = parent.id,
        estimate = p_estimate,
        priority = p_priority,
        autonomy = p_autonomy,
        assignee_id = assignee
  where id = child;

  perform private.sync_parent(parent.id);

  select t.public_number, s.name into number, status_name
  from public.tickets t
  join public.statuses s on s.id = t.status_id
  where t.id = child;

  insert into public.ticket_events (company_id, ticket_id, visibility, body)
  values (ctx.company_id, child, 'internal', 'El agente registró el hijo.');

  return jsonb_build_object(
    'id', child,
    'key', private.ticket_key(ctx.company_id, number),
    'title', btrim(p_title),
    'parentId', parent.id,
    'parentKey', private.ticket_key(ctx.company_id, parent.public_number),
    'status', status_name,
    'priority', p_priority,
    'estimate', p_estimate,
    'autonomy', p_autonomy,
    'assignee', assignee_name
  );
end;
$$;

revoke all on function public.agent_create_child_ticket(text, uuid, text, text, int, text, text) from public, anon, authenticated;
grant execute on function public.agent_create_child_ticket(text, uuid, text, text, int, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

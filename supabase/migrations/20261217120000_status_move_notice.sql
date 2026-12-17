-- A status change also lands in the message thread, so the person
-- following the ticket sees the advance or the return next to the talk.
-- A percent-only save stays in the process log.

do $drop$
declare
  con name;
begin
  for con in
    select c.conname
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
    join pg_namespace n on n.oid = t.relnamespace
    where n.nspname = 'public'
      and t.relname = 'ticket_messages'
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%equipo%'
      and pg_get_constraintdef(c.oid) ilike '%reporte%'
      and pg_get_constraintdef(c.oid) not ilike '%author_id%'
  loop
    execute format('alter table public.ticket_messages drop constraint %I', con);
  end loop;
end
$drop$;

alter table public.ticket_messages
  add constraint ticket_messages_side_check
  check (side in ('equipo', 'reporte', 'aviso'));

create or replace function private.status_move_line(
  p_from public.statuses,
  p_to public.statuses,
  p_resume uuid
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  from_position int;
begin
  if p_from.id is null or p_to.id is null or p_from.id = p_to.id then
    return null;
  end if;

  if p_to.kind = 'pause' then
    return format('Pasó a %s.', p_to.name);
  end if;

  if p_from.kind = 'pause' then
    select s.position into from_position
    from public.statuses s
    where s.id = p_resume
      and s.company_id = p_from.company_id;
    if from_position is null then
      return format('Pasó a %s.', p_to.name);
    end if;
    if p_to.position > from_position then
      return format('Avanzó a %s.', p_to.name);
    end if;
    if p_to.position < from_position then
      return format('Regresó a %s.', p_to.name);
    end if;
    return format('Volvió a %s.', p_to.name);
  end if;

  if p_to.position > p_from.position then
    return format('Avanzó a %s.', p_to.name);
  end if;
  return format('Regresó a %s.', p_to.name);
end;
$$;

create or replace function private.note_status_move(
  p_ticket public.tickets,
  p_from public.statuses,
  p_to public.statuses,
  p_resume uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  line text;
  label text;
  uid uuid;
begin
  line := private.status_move_line(p_from, p_to, p_resume);
  if line is null then
    return;
  end if;

  uid := (select auth.uid());
  if uid is not null then
    select m.alias into label
    from public.company_members m
    where m.company_id = p_ticket.company_id
      and m.user_id = uid;
  end if;

  insert into public.ticket_messages (company_id, ticket_id, side, author_id, author_label, body)
  values (
    p_ticket.company_id,
    p_ticket.id,
    'aviso',
    case when label is null then null else uid end,
    coalesce(label, ''),
    line
  );
end;
$$;

create or replace function private.apply_progress(
  p_ticket_id uuid,
  p_status_id uuid,
  p_local int
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  rec public.tickets;
  cur public.statuses;
  nxt public.statuses;
  measured public.statuses;
  new_local int;
  new_resume uuid;
  progress numeric;
begin
  if p_local is not null and p_local not between 0 and 100 then
    raise exception 'el porcentaje va de 0 a 100';
  end if;

  select * into rec from public.tickets where id = p_ticket_id for update;
  if rec.id is null then
    raise exception 'ticket no encontrado';
  end if;
  if private.has_children(rec.id) then
    raise exception 'el padre se mueve con sus hijos';
  end if;

  select * into cur from public.statuses where id = rec.status_id;
  select * into nxt
  from public.statuses
  where id = coalesce(p_status_id, rec.status_id)
    and company_id = rec.company_id;

  if nxt.id is null then
    raise exception 'el estado no es de esta empresa';
  end if;

  if nxt.kind = 'pause' then
    if cur.kind = 'close' then
      raise exception 'un ticket listo no pasa a pausa';
    end if;
    new_resume := case when cur.kind = 'pause' then rec.resume_status_id else cur.id end;
    new_local := coalesce(p_local, rec.local_percent);
  elsif nxt.kind = 'close' then
    new_resume := null;
    new_local := coalesce(p_local, rec.local_percent);
  else
    if cur.kind = 'pause' then
      select * into measured from public.statuses where id = rec.resume_status_id;
    elsif cur.kind = 'work' then
      measured := cur;
    end if;

    if cur.kind = 'close' then
      new_local := coalesce(p_local, 100);
    elsif measured.id is null or nxt.position > measured.position then
      new_local := coalesce(p_local, 0);
    elsif nxt.position < measured.position then
      new_local := coalesce(p_local, 100);
    else
      new_local := coalesce(p_local, rec.local_percent);
    end if;
    new_resume := null;
  end if;

  update public.tickets
    set status_id = nxt.id,
        resume_status_id = new_resume,
        local_percent = new_local
  where id = rec.id;

  progress := private.measure_progress(rec.id);

  insert into public.ticket_events (company_id, ticket_id, visibility, body)
  values (
    rec.company_id,
    rec.id,
    'public',
    format('%s · %s%%', nxt.name, trim(to_char(progress, 'FM990.0')))
  );

  if rec.status_id is distinct from nxt.id then
    perform private.note_status_move(rec, cur, nxt, rec.resume_status_id);
  end if;

  if rec.parent_id is not null then
    perform private.sync_parent(rec.parent_id);
  end if;

  return rec.id;
end;
$$;

create or replace function private.sync_parent(p_parent uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  parent public.tickets;
  next_status uuid;
  next_kind text;
  resume uuid;
  progress numeric;
  status_name text;
  opened uuid;
  opened_name text;
  from_status public.statuses;
  to_status public.statuses;
begin
  if p_parent is null then
    return;
  end if;

  select * into parent from public.tickets where id = p_parent for update;
  if parent.id is null then
    return;
  end if;
  if not private.has_children(parent.id) then
    select s.id, s.name into opened, opened_name
    from public.statuses s
    where s.company_id = parent.company_id
      and s.kind = 'work'
    order by s.position
    limit 1;
    if opened is null then
      return;
    end if;
    update public.tickets
      set status_id = opened,
          local_percent = 0,
          resume_status_id = null,
          agent_token_id = null,
          agent_lease_until = null
    where id = parent.id;
    if parent.status_id is distinct from opened or parent.local_percent <> 0 then
      insert into public.ticket_events (company_id, ticket_id, visibility, body)
      values (
        parent.company_id,
        parent.id,
        'public',
        format('%s · %s%%', opened_name, trim(to_char(0, 'FM990.0')))
      );
    end if;
    if parent.status_id is distinct from opened then
      select * into from_status from public.statuses where id = parent.status_id;
      select * into to_status from public.statuses where id = opened;
      perform private.note_status_move(parent, from_status, to_status, parent.resume_status_id);
    end if;
    return;
  end if;

  next_status := private.bottleneck_status(parent.id);
  progress := coalesce(private.rolled_progress(parent.id), 0);
  select s.kind into next_kind from public.statuses s where s.id = next_status;
  resume := null;
  if next_kind = 'pause' then
    select s.id into resume
    from public.statuses s
    where s.company_id = parent.company_id
      and s.kind = 'work'
    order by s.position
    limit 1;
  end if;

  update public.tickets
    set status_id = next_status,
        resume_status_id = resume,
        agent_token_id = null,
        agent_lease_until = null
  where id = parent.id;

  if parent.status_id is distinct from next_status then
    select s.name into status_name from public.statuses s where s.id = next_status;
    insert into public.ticket_events (company_id, ticket_id, visibility, body)
    values (
      parent.company_id,
      parent.id,
      'public',
      format('%s · %s%%', status_name, trim(to_char(progress, 'FM990.0')))
    );
    select * into from_status from public.statuses where id = parent.status_id;
    select * into to_status from public.statuses where id = next_status;
    perform private.note_status_move(parent, from_status, to_status, parent.resume_status_id);
  end if;
end;
$$;

revoke all on function private.status_move_line(public.statuses, public.statuses, uuid) from public, anon, authenticated;
revoke all on function private.note_status_move(public.tickets, public.statuses, public.statuses, uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';

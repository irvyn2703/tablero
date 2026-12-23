-- Small tickets travel on a version branch. Large tickets and hotfixes
-- are born from main. The first pull still points at develop.
-- A hotfix is the existing hotfix mark on the ticket.
-- Tickets with neither the large mark nor that mark are small.

alter table public.tickets
  add column is_large boolean not null default false;

grant select (is_large) on public.tickets to authenticated;
grant update (is_large) on public.tickets to authenticated;

alter table public.versions
  add column branch_name text;

create or replace function private.branch_slug(p_text text)
returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    btrim(
      regexp_replace(
        lower(btrim(coalesce(p_text, ''))),
        '[^a-z0-9]+',
        '-',
        'g'
      ),
      '-'
    ),
    ''
  );
$$;

create or replace function private.suggest_version_branch(p_category text, p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    private.branch_slug(concat_ws('-', nullif(btrim(coalesce(p_category, '')), ''), nullif(btrim(coalesce(p_name, '')), ''))),
    'version'
  );
$$;

create or replace function private.fill_version_branch()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  category_name text;
  base text;
  candidate text;
  n int := 2;
begin
  if new.branch_name is not null then
    new.branch_name := btrim(new.branch_name);
  end if;
  if new.branch_name is null or new.branch_name = '' then
    if new.category_id is not null then
      select c.name into category_name
      from public.version_categories c
      where c.id = new.category_id;
    end if;
    base := left(private.suggest_version_branch(category_name, new.name), 120);
    candidate := base;
    while exists (
      select 1
      from public.versions v
      where v.company_id = new.company_id
        and lower(v.branch_name) = lower(candidate)
        and v.id is distinct from new.id
    ) loop
      candidate := left(base, 120 - char_length(n::text) - 1) || '-' || n::text;
      n := n + 1;
    end loop;
    new.branch_name := candidate;
  end if;
  return new;
end;
$$;

create trigger versions_fill_branch
before insert or update of name, category_id, branch_name
on public.versions
for each row
execute function private.fill_version_branch();

update public.versions
set branch_name = null
where branch_name is null or btrim(branch_name) = '';

alter table public.versions
  alter column branch_name set not null;

alter table public.versions
  add constraint versions_branch_name_check
  check (
    branch_name = btrim(branch_name)
    and char_length(branch_name) between 1 and 120
    and branch_name ~ '^[A-Za-z0-9._/-]+$'
  );

create unique index versions_company_branch_idx
  on public.versions (company_id, lower(branch_name));

create or replace function private.route_ticket_id(p_ticket uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(t.parent_id, t.id)
  from public.tickets t
  where t.id = p_ticket;
$$;

create or replace function private.ticket_is_hotfix(p_ticket uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select t.hotfix
  from public.tickets t
  where t.id = private.route_ticket_id(p_ticket);
$$;

create or replace function private.ticket_lane(p_ticket uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when private.ticket_is_hotfix(p_ticket) then 'hotfix'
    when t.is_large then 'large'
    else 'small'
  end
  from public.tickets t
  where t.id = private.route_ticket_id(p_ticket);
$$;

create or replace function private.ticket_from_branch(p_ticket uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when private.ticket_lane(p_ticket) in ('hotfix', 'large') then 'main'
    when v.branch_name is not null then v.branch_name
    else 'main'
  end
  from public.tickets t
  left join public.versions v
    on v.company_id = t.company_id
   and v.id = t.version_id
  where t.id = private.route_ticket_id(p_ticket);
$$;

create or replace function private.ticket_pull_branch(p_ticket uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (
      select r.default_branch
      from public.ticket_repos tr
      join public.repos r
        on r.company_id = tr.company_id
       and r.id = tr.repo_id
      where tr.ticket_id = p_ticket
      order by r.github_full_name, r.default_branch
      limit 1
    ),
    'develop'
  );
$$;

create or replace function private.ticket_repo_cards(p_ticket uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(jsonb_agg(
    private.repo_card(
      r.github_full_name,
      private.ticket_from_branch(p_ticket),
      r.default_branch
    )
    order by r.github_full_name, r.default_branch
  ), '[]'::jsonb)
  from public.ticket_repos tr
  join public.repos r
    on r.company_id = tr.company_id
   and r.id = tr.repo_id
  where tr.ticket_id = p_ticket;
$$;

create or replace function private.ticket_route(p_ticket uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  lead uuid;
  rec public.tickets;
  key text;
  version_name text;
  version_branch text;
  lane text;
begin
  lead := private.route_ticket_id(p_ticket);
  select * into rec from public.tickets t where t.id = lead;
  if rec.id is null then
    return '{}'::jsonb;
  end if;
  select private.ticket_key(t.company_id, t.public_number) into key
  from public.tickets t
  where t.id = p_ticket;
  lane := private.ticket_lane(lead);
  if rec.version_id is not null then
    select v.name, v.branch_name
      into version_name, version_branch
    from public.versions v
    where v.id = rec.version_id;
  end if;
  return jsonb_build_object(
    'lane', lane,
    'large', rec.is_large,
    'hotfix', private.ticket_is_hotfix(lead),
    'fromBranch', private.ticket_from_branch(lead),
    'pullBranch', private.ticket_pull_branch(p_ticket),
    'version', version_name,
    'versionBranch', version_branch,
    'branch', key,
    'toDevelop', key || '-to-develop',
    'fromStaging', key || '-from-staging',
    'fromMain', key || '-from-main'
  );
end;
$$;

drop view if exists public.ticket_rows;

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
  t.hotfix,
  t.is_large,
  private.ticket_lane(t.id) as lane,
  private.ticket_from_branch(t.id) as from_branch
from public.tickets t
join public.statuses s on s.id = t.status_id;

grant select on public.ticket_rows to authenticated;
grant execute on function private.ticket_lane(uuid) to authenticated;
grant execute on function private.ticket_is_hotfix(uuid) to authenticated;
grant execute on function private.ticket_from_branch(uuid) to authenticated;
grant execute on function private.route_ticket_id(uuid) to authenticated;

create or replace function public.agent_inbox(p_token text, p_status text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ctx record;
  chosen public.statuses;
  tickets jsonb;
  catalog jsonb;
begin
  select * into ctx from private.agent_context(p_token);
  chosen := private.agent_status(ctx.company_id, p_status);

  select coalesce(jsonb_agg(
    private.repo_card(r.github_full_name, r.source_branch, r.default_branch)
    order by r.github_full_name
  ), '[]'::jsonb) into catalog
  from public.repos r
  where r.company_id = ctx.company_id;

  with waiting as (
    select t.*
    from public.tickets t
    where t.company_id = ctx.company_id
      and t.status_id = chosen.id
      and not private.has_children(t.id)
    order by t.rank
    limit 30
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', t.id,
      'key', private.ticket_key(ctx.company_id, t.public_number),
      'title', t.title,
      'body', t.body,
      'type', private.report_type(t.body),
      'status', chosen.name,
      'priority', t.priority,
      'estimate', t.estimate,
      'autonomy', t.autonomy,
      'leased', t.agent_lease_until is not null and t.agent_lease_until > pg_catalog.now(),
      'repos', private.ticket_repo_cards(t.id),
      'files', coalesce((
        select jsonb_agg(f.name order by f.created_at)
        from public.ticket_files f
        where f.ticket_id = t.id
          and f.ready
      ), '[]'::jsonb)
    ) || private.ticket_route(t.id)
    order by t.rank
  ), '[]'::jsonb) into tickets
  from waiting t;

  return jsonb_build_object('catalog', catalog, 'tickets', tickets);
end;
$$;

create or replace function public.agent_assign_repos(
  p_token text,
  p_ticket_id uuid,
  p_repos text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ctx record;
  rec public.tickets;
  ids uuid[];
  linked jsonb;
  names text;
  event_body text;
  inserted int;
begin
  if p_repos is null then
    raise exception 'indica los repos';
  end if;

  select * into ctx from private.agent_context(p_token);

  select * into rec
  from public.tickets t
  where t.id = p_ticket_id
    and t.company_id = ctx.company_id
  for update;

  if rec.id is null or not exists (
    select 1
    from public.statuses s
    where s.id = rec.status_id
      and s.kind = 'work'
  ) then
    raise exception 'el ticket no está en trabajo';
  end if;

  ids := private.resolve_repo_ids(ctx.company_id, p_repos);

  delete from public.ticket_repos
  where company_id = ctx.company_id
    and ticket_id = rec.id;

  insert into public.ticket_repos (company_id, ticket_id, repo_id)
  select ctx.company_id, rec.id, repo_id
  from unnest(ids) as repo_id;
  get diagnostics inserted = row_count;

  if inserted is distinct from coalesce(pg_catalog.cardinality(ids), 0) then
    raise exception 'repo no encontrado';
  end if;

  linked := private.ticket_repo_cards(rec.id);

  select string_agg(
    (item ->> 'repo') || ' ' || (item ->> 'fromBranch') || ' → ' || (item ->> 'pullBranch'),
    ', ' order by item ->> 'repo'
  ) into names
  from jsonb_array_elements(linked) as item;

  event_body := case
    when names is null then 'Repos: ninguno.'
    else 'Repos: ' || names || '.'
  end;
  if char_length(event_body) > 2000 then
    event_body := 'Repos: ' || jsonb_array_length(linked) || '.';
  end if;

  insert into public.ticket_events (company_id, ticket_id, visibility, body)
  values (ctx.company_id, rec.id, 'internal', event_body);

  return jsonb_build_object(
    'id', rec.id,
    'key', private.ticket_key(ctx.company_id, rec.public_number),
    'repos', linked
  ) || private.ticket_route(rec.id);
end;
$$;

create or replace function public.agent_suggest(
  p_token text,
  p_ticket_id uuid,
  p_priority int,
  p_estimate text,
  p_autonomy text,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ctx record;
  policy jsonb;
  auto_on boolean;
  max_estimate text;
  repos jsonb;
  rec public.tickets;
  note text;
  event_body text;
  priority_name text;
  estimate_name text;
  autonomy_name text;
  next_step text;
  reason text;
  born text;
  lands text;
  variety int;
  route jsonb;
begin
  if p_priority is null or p_priority not between 1 and 4 then
    raise exception 'la prioridad va de 1 a 4';
  end if;
  if private.estimate_rank(p_estimate) is null then
    raise exception 'el tamaño tiene que ser xs, s, m o l';
  end if;
  if p_autonomy not in ('suggest', 'pull', 'human') then
    raise exception 'la autonomía tiene que ser suggest, pull o human';
  end if;

  select * into ctx from private.agent_context(p_token);

  update public.tickets t
  set priority = p_priority,
      estimate = p_estimate,
      autonomy = p_autonomy,
      updated_at = pg_catalog.now()
  where t.id = p_ticket_id
    and t.company_id = ctx.company_id
    and exists (
      select 1
      from public.statuses s
      where s.id = t.status_id
        and s.kind = 'work'
    )
  returning * into rec;

  if rec.id is null then
    raise exception 'el ticket no está en trabajo';
  end if;

  priority_name := case p_priority
    when 1 then 'Urgente'
    when 2 then 'Alta'
    when 3 then 'Normal'
    else 'Baja'
  end;
  estimate_name := case p_estimate
    when 'xs' then 'Muy simple'
    when 's' then 'Simple'
    when 'm' then 'Mediano'
    else 'Grande'
  end;
  autonomy_name := case p_autonomy
    when 'pull' then 'Abrir pull'
    when 'human' then 'Solo humano'
    else 'Sugerir'
  end;

  note := nullif(btrim(coalesce(p_note, '')), '');
  event_body := format(
    'Sugerencia: prioridad %s, tamaño %s, autonomía %s.',
    priority_name,
    estimate_name,
    autonomy_name
  );
  if note is not null then
    event_body := event_body || ' ' || note;
  end if;
  if char_length(event_body) > 2000 then
    raise exception 'la nota es demasiado larga';
  end if;

  insert into public.ticket_events (company_id, ticket_id, visibility, body)
  values (ctx.company_id, rec.id, 'internal', event_body);

  repos := private.ticket_repo_cards(rec.id);
  route := private.ticket_route(rec.id);
  born := route ->> 'fromBranch';
  lands := route ->> 'pullBranch';

  select count(distinct r.default_branch)
  into variety
  from public.ticket_repos tr
  join public.repos r on r.company_id = tr.company_id and r.id = tr.repo_id
  where tr.ticket_id = rec.id;

  select c.policy into policy from public.companies c where c.id = ctx.company_id;
  auto_on := coalesce((policy -> 'autoExecute' ->> 'enabled')::boolean, false);
  max_estimate := coalesce(policy -> 'autoExecute' ->> 'maxEstimate', 'xs');

  if p_autonomy = 'human' then
    next_step := 'solo sugerir';
    reason := 'Quedó para una persona.';
  elsif p_autonomy <> 'pull' then
    next_step := 'solo sugerir';
    reason := 'Quedó como sugerencia, sin abrir un pull.';
  elsif not auto_on then
    next_step := 'solo sugerir';
    reason := 'La política no permite abrir el pull solo.';
  elsif private.estimate_rank(p_estimate) > private.estimate_rank(max_estimate) then
    next_step := 'solo sugerir';
    reason := 'Pasa el tamaño que la política permite.';
  elsif jsonb_array_length(repos) = 0 then
    next_step := 'solo sugerir';
    reason := 'Falta asignar el repo.';
  elsif variety > 1 then
    next_step := 'abrir pull';
    reason := format(
      'Cabe en la política. La rama %s nace de %s y el primer pull apunta a develop. Si choca con develop, concilia en %s. Reserva el ticket, abre la rama limpia, crea el pull, regístralo y al final pasa thermos. No lo mezcles.',
      route ->> 'branch',
      born,
      route ->> 'toDevelop'
    );
  else
    next_step := 'abrir pull';
    reason := format(
      'Cabe en la política. La rama %s nace de %s y el pull apunta a %s. Si choca con develop, concilia en %s. Reserva el ticket, abre la rama limpia desde %s, crea el pull hacia %s, regístralo y al final pasa thermos. No lo mezcles.',
      route ->> 'branch',
      born,
      lands,
      route ->> 'toDevelop',
      born,
      lands
    );
  end if;

  return jsonb_build_object(
    'id', rec.id,
    'key', private.ticket_key(ctx.company_id, rec.public_number),
    'title', rec.title,
    'priority', rec.priority,
    'estimate', rec.estimate,
    'autonomy', rec.autonomy,
    'repos', repos,
    'next', next_step,
    'reason', reason
  ) || route;
end;
$$;

create or replace function public.agent_recommend(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ctx record;
  policy jsonb;
  auto_on boolean;
  max_estimate text;
  want_autonomy text;
  result jsonb;
begin
  select * into ctx from private.agent_context(p_token);
  select c.policy into policy from public.companies c where c.id = ctx.company_id;
  auto_on := coalesce((policy -> 'autoExecute' ->> 'enabled')::boolean, false);
  max_estimate := coalesce(policy -> 'autoExecute' ->> 'maxEstimate', 'xs');
  want_autonomy := coalesce(policy -> 'autoExecute' ->> 'autonomy', 'pull');

  with ranked as (
    select
      t.id,
      t.public_number,
      t.title,
      t.body,
      t.priority,
      t.estimate,
      t.autonomy,
      t.created_at,
      t.rank,
      s.name as status_name,
      private.measure_progress(t.id) as progress,
      private.ticket_repo_cards(t.id) as repos,
      private.ticket_route(t.id) as route,
      exists (
        select 1 from public.sprints sp
        where sp.id = t.sprint_id
          and pg_catalog.current_date between sp.starts_on and sp.ends_on
      ) as in_sprint
    from public.tickets t
    join public.statuses s on s.id = t.status_id
    where t.company_id = ctx.company_id
      and s.kind = 'work'
      and not private.has_children(t.id)
      and (t.agent_lease_until is null or t.agent_lease_until <= pg_catalog.now())
    order by t.rank asc, in_sprint desc, t.priority asc, t.created_at asc
    limit 20
  ),
  numbered as (
    select
      ranked.*,
      row_number() over (
        order by rank asc, in_sprint desc, priority asc, created_at asc
      ) as ordinal
    from ranked
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', n.id,
      'number', n.public_number,
      'key', private.ticket_key(ctx.company_id, n.public_number),
      'title', n.title,
      'body', n.body,
      'priority', n.priority,
      'estimate', n.estimate,
      'autonomy', n.autonomy,
      'status', n.status_name,
      'progress', n.progress,
      'repos', n.repos,
      'action', case
        when n.ordinal = 1
          and auto_on
          and n.estimate = max_estimate
          and n.autonomy = want_autonomy
          and jsonb_array_length(n.repos) > 0
        then 'ejecutar'
        else 'sugerir'
      end,
      'reason', case
        when n.ordinal = 1
          and auto_on
          and n.estimate = max_estimate
          and n.autonomy = want_autonomy
          and jsonb_array_length(n.repos) > 0
        then format(
          'Cumple la política automática. La rama %s nace de %s y el pull apunta a %s.',
          n.route ->> 'branch',
          n.route ->> 'fromBranch',
          n.route ->> 'pullBranch'
        )
        when n.ordinal = 1 and n.in_sprint then 'Es el primero de la cola y está en el sprint.'
        when n.ordinal = 1 then 'Es el primero de la cola.'
        else 'Sigue en la cola.'
      end
    ) || n.route
    order by n.ordinal
  ), '[]'::jsonb) into result
  from numbered n;

  return result;
end;
$$;

drop function if exists public.agent_create_ticket(text, text, text, text, int, text, text, text, text, text, text, text[], text[]);

create or replace function public.agent_create_ticket(
  p_token text,
  p_title text,
  p_body text default '',
  p_kind text default 'ticket',
  p_priority int default 3,
  p_estimate text default 'm',
  p_autonomy text default 'suggest',
  p_assignee text default null,
  p_status text default null,
  p_sprint text default null,
  p_version text default null,
  p_categories text[] default '{}',
  p_repos text[] default '{}',
  p_large boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  ctx record;
  created jsonb;
  tid uuid;
  assignee uuid;
  assignee_name text;
  sprint uuid;
  sprint_name text;
  version uuid;
  version_name text;
  status public.statuses;
  opened public.statuses;
  category_ids uuid[];
  category_names text[];
  repo_ids uuid[];
  linked jsonb;
  wanted text[];
  detail text;
  kind_name text;
  found int;
  born uuid;
begin
  p_body := coalesce(p_body, '');
  p_kind := coalesce(p_kind, 'ticket');
  p_priority := coalesce(p_priority, 3);
  p_estimate := coalesce(p_estimate, 'm');
  p_autonomy := coalesce(p_autonomy, 'suggest');
  p_large := coalesce(p_large, false);
  if p_kind is null or p_kind not in ('ticket', 'request') then
    raise exception 'el tipo tiene que ser ticket o request';
  end if;
  if p_priority is null or p_priority not between 1 and 4 then
    raise exception 'la prioridad va de 1 a 4';
  end if;
  if private.estimate_rank(p_estimate) is null then
    raise exception 'el tamaño tiene que ser xs, s, m o l';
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

  if nullif(btrim(coalesce(p_sprint, '')), '') is not null then
    select count(*)::int into found
    from public.sprints s
    where s.company_id = ctx.company_id
      and lower(btrim(s.name)) = lower(btrim(p_sprint));
    if found = 0 then
      raise exception 'sprint no encontrado';
    end if;
    if found > 1 then
      raise exception 'hay más de un sprint con ese nombre';
    end if;
    select s.id, s.name into sprint, sprint_name
    from public.sprints s
    where s.company_id = ctx.company_id
      and lower(btrim(s.name)) = lower(btrim(p_sprint));
  end if;

  if nullif(btrim(coalesce(p_version, '')), '') is not null then
    select count(*)::int into found
    from public.versions v
    where v.company_id = ctx.company_id
      and lower(btrim(v.name)) = lower(btrim(p_version));
    if found = 0 then
      raise exception 'versión no encontrada';
    end if;
    if found > 1 then
      raise exception 'hay más de una versión con ese nombre';
    end if;
    select v.id, v.name into version, version_name
    from public.versions v
    where v.company_id = ctx.company_id
      and lower(btrim(v.name)) = lower(btrim(p_version));
  end if;

  if nullif(btrim(coalesce(p_status, '')), '') is not null then
    status := private.agent_status(ctx.company_id, p_status);
  end if;

  if p_categories is null then
    p_categories := '{}';
  end if;
  if exists (
    select 1 from unnest(p_categories) as item
    where btrim(coalesce(item, '')) = ''
  ) then
    raise exception 'categoría no encontrada';
  end if;
  select coalesce(array_agg(distinct btrim(item)), '{}'::text[]) into wanted
  from unnest(p_categories) as item
  where btrim(coalesce(item, '')) <> '';
  select coalesce(array_agg(c.id), '{}'::uuid[]), coalesce(array_agg(c.name order by c.name), '{}'::text[])
  into category_ids, category_names
  from public.categories c
  where c.company_id = ctx.company_id
    and lower(btrim(c.name)) = any (select lower(name) from unnest(wanted) as name);
  if coalesce(pg_catalog.cardinality(category_ids), 0) is distinct from coalesce(pg_catalog.cardinality(wanted), 0) then
    raise exception 'categoría no encontrada';
  end if;

  if p_repos is null then
    p_repos := '{}';
  end if;
  repo_ids := private.resolve_repo_ids(ctx.company_id, p_repos);

  kind_name := case when p_kind = 'request' then 'Requerimiento' else 'Ticket' end;
  detail := 'Tipo' || E'\n' || kind_name;
  if nullif(btrim(coalesce(p_body, '')), '') is not null then
    detail := detail || E'\n\n' || btrim(p_body);
  end if;
  if char_length(detail) > 8000 then
    raise exception 'el reporte es demasiado largo';
  end if;

  created := private.insert_ticket(ctx.company_id, p_title, detail, null, null);
  tid := (created ->> 'id')::uuid;

  select * into opened from public.statuses where id = (
    select t.status_id from public.tickets t where t.id = tid
  );
  born := opened.id;
  if nullif(btrim(coalesce(p_status, '')), '') is not null then
    opened := status;
  end if;

  update public.tickets
    set priority = p_priority,
        estimate = p_estimate,
        autonomy = p_autonomy,
        assignee_id = assignee,
        sprint_id = sprint,
        version_id = version,
        is_large = p_large,
        status_id = opened.id,
        resume_status_id = case
          when opened.kind = 'pause' and opened.id is distinct from born then born
          else null
        end
  where id = tid;

  insert into public.ticket_categories (company_id, ticket_id, category_id)
  select ctx.company_id, tid, category_id
  from unnest(category_ids) as category_id;

  insert into public.ticket_repos (company_id, ticket_id, repo_id)
  select ctx.company_id, tid, repo_id
  from unnest(repo_ids) as repo_id;

  linked := private.ticket_repo_cards(tid);

  insert into public.ticket_events (company_id, ticket_id, visibility, body)
  values (ctx.company_id, tid, 'internal', 'El agente registró el ticket.');

  return jsonb_build_object(
    'id', tid,
    'key', private.ticket_key(ctx.company_id, (created ->> 'number')::int),
    'title', btrim(p_title),
    'type', kind_name,
    'status', opened.name,
    'priority', p_priority,
    'estimate', p_estimate,
    'autonomy', p_autonomy,
    'assignee', assignee_name,
    'sprint', sprint_name,
    'version', version_name,
    'categories', to_jsonb(category_names),
    'repos', linked
  ) || private.ticket_route(tid);
end;
$$;

revoke all on function private.branch_slug(text) from public, anon, authenticated;
revoke all on function private.suggest_version_branch(text, text) from public, anon, authenticated;
revoke all on function private.fill_version_branch() from public, anon, authenticated;
revoke all on function private.ticket_from_branch(uuid) from public, anon, authenticated;
revoke all on function private.ticket_pull_branch(uuid) from public, anon, authenticated;
revoke all on function private.ticket_repo_cards(uuid) from public, anon, authenticated;
revoke all on function private.ticket_route(uuid) from public, anon, authenticated;
revoke all on function public.agent_create_ticket(text, text, text, text, int, text, text, text, text, text, text, text[], text[], boolean) from public, anon, authenticated;
grant execute on function public.agent_create_ticket(text, text, text, text, int, text, text, text, text, text, text, text[], text[], boolean) to anon, authenticated;

notify pgrst, 'reload schema';

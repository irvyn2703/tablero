begin;

select plan(111);

insert into public.companies (name, slug)
values ('Acme', 'acme')
returning id as company_id \gset

select private.seed_statuses(:'company_id'::uuid);

insert into public.tickets (company_id, public_number, title, status_id, view_token_hash)
values (
  :'company_id'::uuid,
  1,
  'Arreglar el margen',
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  repeat('ab', 32)
)
returning id as ticket_id \gset

select is(private.measure_progress(:'ticket_id'::uuid), 0::numeric, 'recibido al 0');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  100
);
select is(private.measure_progress(:'ticket_id'::uuid), 10::numeric, 'recibido al 100');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En cola'),
  null
);
select is(private.measure_progress(:'ticket_id'::uuid), 10::numeric, 'entra a en cola');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En cola'),
  100
);
select is(private.measure_progress(:'ticket_id'::uuid), 15::numeric, 'en cola completo');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En curso'),
  50
);
select is(private.measure_progress(:'ticket_id'::uuid), 55::numeric, 'en curso al 50 es 55');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Falta información'),
  null
);
select is(private.measure_progress(:'ticket_id'::uuid), 100::numeric, 'la pausa cuenta como 100');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En curso'),
  100
);
select is(private.measure_progress(:'ticket_id'::uuid), 95::numeric, 'en curso completo');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En revisión'),
  null
);
select is(private.measure_progress(:'ticket_id'::uuid), 95::numeric, 'entra a revisión');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En revisión'),
  100
);
select is(private.measure_progress(:'ticket_id'::uuid), 100::numeric, 'revisión completa');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En curso'),
  null
);
select is(
  (select local_percent from public.tickets where id = :'ticket_id'::uuid),
  100,
  'al regresar el local queda en 100'
);
select is(private.measure_progress(:'ticket_id'::uuid), 95::numeric, 'al regresar la barra no cae');

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Listo'),
  null
);
select is(private.measure_progress(:'ticket_id'::uuid), 100::numeric, 'listo es 100');

select throws_ok(
  format(
    $sql$select private.set_statuses(%L::uuid, %L::jsonb, '{}'::jsonb)$sql$,
    :'company_id',
    '[{"name":"Solo","kind":"work","weight":40},{"name":"Cierre","kind":"close","weight":0}]'
  ),
  'P0001',
  'rechaza pesos que no suman 100'
);

insert into public.companies (name, slug) values ('Otra', 'otra') returning id as other_id \gset
select private.seed_statuses(:'other_id'::uuid);

select throws_ok(
  format(
    $sql$
      insert into public.tickets (company_id, public_number, title, status_id, view_token_hash)
      values (%L::uuid, 1, 'Ajeno', (select id from public.statuses where company_id = %L::uuid and name = 'Recibido'), repeat('c', 64))
    $sql$,
    :'company_id',
    :'other_id'
  ),
  'P0001',
  'un ticket no apunta a un estado de otra empresa'
);

set local role anon;
select throws_ok(
  'select * from public.tickets',
  '42501',
  'anon no lee tickets'
);
reset role;

insert into public.agent_tokens (company_id, name, token_hash)
values
  (:'company_id'::uuid, 'Uno', private.sha256_hex('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')),
  (:'company_id'::uuid, 'Dos', private.sha256_hex('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'));

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En curso'),
  50
);

select is(
  (public.agent_claim('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', :'ticket_id'::uuid) ->> 'title'),
  'Arreglar el margen',
  'el primer agente toma el ticket'
);

select throws_ok(
  format(
    $sql$select public.agent_claim('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', %L::uuid)$sql$,
    :'ticket_id'
  ),
  'P0001',
  'el segundo agente no toma una reserva viva'
);

select throws_ok(
  format(
    $sql$select public.agent_report_progress('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', %L::uuid, null, 10, null, false)$sql$,
    :'ticket_id'
  ),
  'P0001',
  'sin reserva vigente no hay avance'
);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change
)
values
  (
    '00000000-0000-0000-0000-000000000000',
    '11111111-1111-4111-8111-111111111111',
    'authenticated', 'authenticated', 'owner@tablero.test', '', now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    'tok-owner', 'rec-owner', 'new-owner', ''
  ),
  (
    '00000000-0000-0000-0000-000000000000',
    '22222222-2222-4222-8222-222222222222',
    'authenticated', 'authenticated', 'admin@tablero.test', '', now(),
    '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(),
    'tok-admin', 'rec-admin', 'new-admin', ''
  );

insert into public.company_members (company_id, user_id, email, role, alias)
values
  (:'company_id'::uuid, '11111111-1111-4111-8111-111111111111', 'owner@tablero.test', 'owner', 'Dueño'),
  (:'company_id'::uuid, '22222222-2222-4222-8222-222222222222', 'admin@tablero.test', 'admin', 'Admin');

select set_config(
  'request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}',
  true
);
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
set local role authenticated;

select is_empty(
  $$
    update public.company_members
      set role = 'owner'
    where user_id = '22222222-2222-4222-8222-222222222222'
    returning user_id
  $$,
  'un admin no cambia roles'
);

select lives_ok(
  format(
    'select public.set_member_alias(%L::uuid, %L::uuid, %L, %L)',
    :'company_id',
    '22222222-2222-4222-8222-222222222222',
    'Ana',
    'https://github.com/Ana-Dev/'
  ),
  'un admin guarda su alias y su GitHub'
);

select is(
  (select github from public.company_members where user_id = '22222222-2222-4222-8222-222222222222'),
  'Ana-Dev',
  'el GitHub quedó guardado'
);

select throws_ok(
  format(
    'select public.set_member_alias(%L::uuid, %L::uuid, %L, %L)',
    :'company_id',
    '22222222-2222-4222-8222-222222222222',
    'Ana',
    'no es un usuario'
  ),
  'P0001',
  'el usuario de GitHub no es válido',
  'rechaza un usuario de GitHub inválido'
);

select lives_ok(
  format(
    'select public.set_member_alias(%L::uuid, %L::uuid, %L, %L)',
    :'company_id',
    '22222222-2222-4222-8222-222222222222',
    'Ana',
    ''
  ),
  'un GitHub vacío se quita'
);

reset role;

select is(
  (select role from public.company_members where user_id = '22222222-2222-4222-8222-222222222222'),
  'admin',
  'el rol del admin sigue igual'
);

select is(
  (select alias from public.company_members where user_id = '22222222-2222-4222-8222-222222222222'),
  'Ana',
  'el alias quedó guardado'
);

select is(
  (select github from public.company_members where user_id = '22222222-2222-4222-8222-222222222222'),
  null,
  'el GitHub quedó vacío'
);

insert into public.tickets (company_id, public_number, title, status_id, view_token_hash)
values (
  :'company_id'::uuid,
  2,
  'Llega después',
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  repeat('cd', 32)
)
returning id as later_id \gset

select ok(
  (select rank from public.tickets where id = :'later_id'::uuid)
    < (select rank from public.tickets where id = :'ticket_id'::uuid),
  'un ticket nuevo queda delante'
);

update public.tickets
set body = E'Tipo\nRequerimiento\n\nQué quieres que se pueda hacer\nVer el saldo'
where id = :'later_id'::uuid;

select is(
  (public.agent_inbox('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') -> 'tickets' -> 0 ->> 'type'),
  'Requerimiento',
  'el estado inicial trae el tipo'
);

insert into public.repos (company_id, github_full_name, default_branch)
values
  (:'company_id'::uuid, 'Finloopmx/Frontend', 'develop'),
  (:'company_id'::uuid, 'Finloopmx/FinloopBackendCleanCode', 'develop');

select is(
  jsonb_array_length(public.agent_inbox('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') -> 'catalog'),
  2,
  'el estado inicial trae el catálogo'
);

select is(
  (public.agent_inbox('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') -> 'catalog' -> 0 ->> 'fromBranch'),
  'main',
  'la rama nace de main'
);

select is(
  (public.agent_inbox('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') -> 'catalog' -> 0 ->> 'pullBranch'),
  'develop',
  'el pull apunta a develop'
);

select ok(
  not pg_catalog.jsonb_exists(
    public.agent_inbox('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') -> 'catalog' -> 0,
    'baseBranch'
  ),
  'el catálogo ya no mezcla las dos ramas'
);

select is(
  jsonb_array_length(
    public.agent_assign_repos(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      :'later_id'::uuid,
      array['Finloopmx/Frontend', 'Finloopmx/FinloopBackendCleanCode']
    ) -> 'repos'
  ),
  2,
  'el agente marca los dos repos'
);

select is(
  jsonb_array_length(
    public.agent_assign_repos(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      :'later_id'::uuid,
      array['Finloopmx/Frontend']
    ) -> 'repos'
  ),
  1,
  'una segunda marca sustituye a la anterior'
);

select throws_ok(
  format(
    $sql$select public.agent_assign_repos('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, null)$sql$,
    :'later_id'
  ),
  'P0001',
  'indica los repos'
);

select throws_ok(
  format(
    $sql$select public.agent_assign_repos('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, array['Finloopmx/Frontend'])$sql$,
    :'ticket_id'
  ),
  'P0001',
  'el ticket no está en trabajo'
);

select throws_ok(
  format(
    $sql$select public.agent_assign_repos('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, array['otra/cosa'])$sql$,
    :'later_id'
  ),
  'P0001',
  'repo no encontrado'
);

select throws_ok(
  format(
    $sql$select public.agent_assign_repos('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, array[' '])$sql$,
    :'later_id'
  ),
  'P0001',
  'repo no encontrado'
);

select throws_ok(
  format(
    $sql$select public.agent_suggest('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, 2, 's', 'pull', null)$sql$,
    :'ticket_id'
  ),
  'P0001',
  'el ticket no está en trabajo'
);

select is(
  (public.agent_suggest('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', :'later_id'::uuid, 2, 's', 'pull', 'Se puede en el listado') ->> 'next'),
  'solo sugerir',
  'sin la política no abre el pull'
);

select is(
  (public.agent_inbox('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'recibido') -> 'tickets' -> 0 ->> 'type'),
  'Requerimiento',
  'el inbox lee el estado que se nombra'
);

select is(
  (public.agent_search('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'saldo') -> 0 ->> 'title'),
  'Llega después',
  'la búsqueda encuentra un ticket parecido'
);

select is(
  (public.agent_move(
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    (public.agent_claim('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', :'later_id'::uuid) ->> 'id')::uuid,
    'en cola'
  ) ->> 'status'),
  'En cola',
  'el agente pasa el ticket al estado nombrado'
);

insert into public.sprints (company_id, name, starts_on, ends_on)
values (:'company_id'::uuid, '10–21 nov', '2026-11-10', '2026-11-21')
returning id as sprint_a \gset

insert into public.sprints (company_id, name, starts_on, ends_on)
values (:'company_id'::uuid, '24 nov–5 dic', '2026-11-24', '2026-12-05')
returning id as sprint_b \gset

update public.tickets
set sprint_id = :'sprint_a'::uuid
where id = :'ticket_id'::uuid;

select is(
  (select outcome from public.ticket_sprint_stays where ticket_id = :'ticket_id'::uuid and sprint_id = :'sprint_a'::uuid),
  'open',
  'el sprint en curso queda comprometido'
);

update public.tickets
set sprint_id = :'sprint_b'::uuid
where id = :'ticket_id'::uuid;

select is(
  (select outcome from public.ticket_sprint_stays where ticket_id = :'ticket_id'::uuid and sprint_id = :'sprint_a'::uuid),
  'carried',
  'al pasar de quincena queda en sigue'
);

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Listo'),
  null
);

select is(
  (select outcome from public.ticket_sprint_stays where ticket_id = :'ticket_id'::uuid and sprint_id = :'sprint_b'::uuid),
  'done',
  'al cerrar el ticket la quincena queda completa'
);

update public.tickets
set view_token = repeat('a', 64),
    view_token_hash = private.sha256_hex(repeat('a', 64))
where id = :'ticket_id'::uuid;

select set_config(
  'request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}',
  true
);
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
set local role authenticated;

select results_eq(
  format(
    $sql$update public.tickets set title = 'Arreglar el margen' where id = %L::uuid returning title$sql$,
    :'ticket_id'
  ),
  $$values ('Arreglar el margen'::text)$$,
  'un miembro edita un ticket con liga de seguimiento'
);

reset role;

select throws_ok(
  format(
    $sql$update public.tickets set view_token = %L where id = %L::uuid$sql$,
    repeat('b', 64),
    :'ticket_id'
  ),
  'P0001',
  'el enlace de seguimiento no coincide'
);

select is(
  public.read_public_ticket(repeat('a', 64)) -> 'ahead',
  'null'::jsonb,
  'un ticket listo no cuenta la fila'
);

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En cola'),
  null
);

select is(
  (public.read_public_ticket(repeat('a', 64)) ->> 'ahead')::int,
  1,
  'la liga cuenta los tickets de adelante en el mismo estado'
);

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Falta información'),
  null
);

select is(
  public.read_public_ticket(repeat('a', 64)) -> 'ahead',
  'null'::jsonb,
  'una pausa no cuenta la fila'
);

select is(
  (select outcome from public.ticket_sprint_stays where ticket_id = :'ticket_id'::uuid and sprint_id = :'sprint_b'::uuid),
  'done',
  'una pausa deja la quincena completa'
);

select private.apply_progress(
  :'ticket_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Descartado'),
  null
);

select is(private.measure_progress(:'ticket_id'::uuid), 100::numeric, 'descartado es 100');
select is(
  (select outcome from public.ticket_sprint_stays where ticket_id = :'ticket_id'::uuid and sprint_id = :'sprint_b'::uuid),
  'done',
  'descartado deja la quincena completa'
);

select is(private.file_mime('foto.PNG'), 'image/png', 'una imagen png');
select is(private.file_mime('virus.exe'), null::text, 'un exe no es un archivo del ticket');
select is(private.file_mime('pagina.HTML'), 'text/html', 'un html del ticket');

insert into public.categories (company_id, name)
values (:'company_id'::uuid, 'Móvil');

insert into public.sprints (company_id, name, starts_on, ends_on)
values (:'company_id'::uuid, 'Quincena', current_date, current_date + 13);

insert into public.versions (company_id, name)
values (:'company_id'::uuid, '1.4');

select is(
  (
    public.agent_create_ticket(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'Ver el cupo',
      'El cupo no cuadra',
      'request',
      2,
      's',
      'human',
      'Ana',
      'En cola',
      'Quincena',
      '1.4',
      array['Móvil'],
      array['Finloopmx/Frontend']
    ) ->> 'status'
  ),
  'En cola',
  'el agente crea el ticket con su ficha'
);

select is(
  (
    select assignee_id::text
    from public.tickets
    where company_id = :'company_id'::uuid
      and title = 'Ver el cupo'
  ),
  '22222222-2222-4222-8222-222222222222',
  'el alta deja el asignado'
);

select throws_ok(
  $$select public.agent_create_ticket('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'Sin repo', '', 'ticket', 3, 'm', 'suggest', null, null, null, null, '{}', array['otra/cosa'])$$,
  'P0001',
  'repo no encontrado'
);

select is(
  (
    select count(*)::int
    from public.ticket_events e
    join public.tickets t on t.id = e.ticket_id
    where t.company_id = :'company_id'::uuid
      and t.title = 'Ver el cupo'
      and e.visibility = 'public'
      and e.body like '%·%'
  ),
  0,
  'el alta no anota un cambio de estado'
);

select is(
  (
    public.agent_create_child_ticket(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      (select id from public.tickets where company_id = :'company_id'::uuid and title = 'Ver el cupo'),
      'Ajustar el cupo',
      's',
      1,
      'pull',
      'Ana'
    ) ->> 'assignee'
  ),
  'Ana',
  'el agente crea un hijo'
);

select is(
  (select parent_id::text from public.tickets where company_id = :'company_id'::uuid and title = 'Ajustar el cupo'),
  (select id::text from public.tickets where company_id = :'company_id'::uuid and title = 'Ver el cupo'),
  'el hijo queda bajo el padre'
);

select throws_ok(
  format(
    $sql$select public.agent_create_child_ticket('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, 'Nieto', 'm', 3, 'suggest', null)$sql$,
    (select id from public.tickets where company_id = :'company_id'::uuid and title = 'Ajustar el cupo')
  ),
  'P0001',
  'un hijo no tiene hijos'
);

insert into public.version_categories (company_id, name)
values
  (:'company_id'::uuid, 'Móvil'),
  (:'company_id'::uuid, 'Dash');

insert into public.versions (company_id, name, category_id)
values
  (:'company_id'::uuid, '2.0', (select id from public.version_categories where company_id = :'company_id' and name = 'Móvil')),
  (:'company_id'::uuid, '2.0', (select id from public.version_categories where company_id = :'company_id' and name = 'Dash'));

select throws_ok(
  $$select public.agent_create_ticket('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'Versión repetida', '', 'ticket', 3, 'm', 'suggest', null, null, null, '2.0', '{}', '{}')$$,
  'P0001',
  'hay más de una versión con ese nombre'
);

select is(
  (select branch_name from public.versions where company_id = :'company_id'::uuid and name = '1.4'),
  '1-4',
  'la versión recibe una rama temporal sugerida'
);

select is(
  (
    select from_branch
    from public.ticket_rows
    where company_id = :'company_id'::uuid
      and title = 'Ver el cupo'
  ),
  '1-4',
  'el ticket chico con versión nace de la rama temporal'
);

update public.tickets
set version_id = null
where company_id = :'company_id'::uuid
  and title = 'Ver el cupo';

select is(
  (
    select from_branch
    from public.ticket_rows
    where company_id = :'company_id'::uuid
      and title = 'Ver el cupo'
  ),
  'main',
  'el ticket chico sin versión nace de main'
);

update public.tickets
set is_large = true,
    version_id = (select id from public.versions where company_id = :'company_id'::uuid and name = '1.4')
where company_id = :'company_id'::uuid
  and title = 'Ver el cupo';

select is(
  (
    select lane
    from public.ticket_rows
    where company_id = :'company_id'::uuid
      and title = 'Ver el cupo'
  ),
  'large',
  'la marca de grande cambia el carril'
);

select is(
  (
    select from_branch
    from public.ticket_rows
    where company_id = :'company_id'::uuid
      and title = 'Ver el cupo'
  ),
  'main',
  'el cambio grande nace de main'
);

update public.tickets
set hotfix = true
where company_id = :'company_id'::uuid
  and title = 'Ver el cupo';

select is(
  (
    select lane
    from public.ticket_rows
    where company_id = :'company_id'::uuid
      and title = 'Ver el cupo'
  ),
  'hotfix',
  'hotfix gana sobre la marca de grande'
);

select is(
  (
    public.agent_create_ticket(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      'Cambio grande',
      '',
      'ticket',
      3,
      'm',
      'suggest',
      null,
      'En cola',
      null,
      null,
      '{}',
      '{}',
      true
    ) ->> 'fromBranch'
  ),
  'main',
  'el alta grande nace de main'
);

select is(
  (
    public.agent_inbox('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'cola') -> 'tickets' -> 0 ->> 'toDevelop'
  ) like '%-to-develop',
  true,
  'el inbox trae la rama de conciliación con develop'
);

select lives_ok(
  format(
    $sql$insert into public.repos (company_id, github_full_name, source_branch, default_branch)
    values (%L::uuid, 'Finloopmx/Frontend', 'release', 'develop')$sql$,
    :'company_id'
  ),
  'el mismo nombre cabe si nace de otra rama'
);

select lives_ok(
  format(
    $sql$insert into public.repos (company_id, github_full_name, source_branch, default_branch)
    values (%L::uuid, 'Finloopmx/Frontend', 'main', 'staging')$sql$,
    :'company_id'
  ),
  'el mismo nombre cabe si el pull apunta a otra rama'
);

select throws_ok(
  format(
    $sql$insert into public.repos (company_id, github_full_name, source_branch, default_branch)
    values (%L::uuid, 'Finloopmx/Frontend', 'main', 'develop')$sql$,
    :'company_id'
  ),
  '23505',
  'duplicate key value violates unique constraint "repos_company_route_key"',
  'el mismo nombre con las mismas ramas no se repite'
);

select throws_ok(
  format(
    $sql$select public.agent_assign_repos('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, array['Finloopmx/Frontend'])$sql$,
    :'later_id'
  ),
  'P0001',
  'hay más de un repo con ese nombre'
);

select throws_ok(
  format(
    $sql$select public.agent_assign_repos('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', %L::uuid, array['Finloopmx/Frontend|release'])$sql$,
    :'later_id'
  ),
  'P0001',
  'indica las dos ramas'
);

select is(
  jsonb_array_length(
    public.agent_assign_repos(
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      :'later_id'::uuid,
      array['Finloopmx/Frontend|release|develop']
    ) -> 'repos'
  ),
  1,
  'el agente elige la ruta cuando el nombre se repite'
);

update public.statuses
set allows_delete = true
where company_id = :'company_id'::uuid
  and name = 'Descartado';

insert into public.tickets (company_id, public_number, title, status_id, view_token_hash)
values (
  :'company_id'::uuid,
  80,
  'Tarea grande',
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  repeat('d', 64)
)
returning id as parent_id \gset

insert into public.tickets (company_id, public_number, title, status_id, view_token_hash, parent_id, estimate)
values (
  :'company_id'::uuid,
  81,
  'Parte mediana',
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  repeat('e', 64),
  :'parent_id'::uuid,
  'm'
)
returning id as child_a \gset

insert into public.tickets (company_id, public_number, title, status_id, view_token_hash, parent_id, estimate)
values (
  :'company_id'::uuid,
  82,
  'Parte grande',
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  repeat('f', 64),
  :'parent_id'::uuid,
  'l'
)
returning id as child_b \gset

select private.apply_progress(
  :'child_a'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En curso'),
  50
);

select is(private.measure_progress(:'parent_id'::uuid), 20.6::numeric, 'el padre pesa 3 y 5');
select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'En curso',
  'el padre sigue al hijo que va más adelante'
);

select private.apply_progress(
  :'child_b'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En curso'),
  0
);

select is(private.measure_progress(:'parent_id'::uuid), 30::numeric, 'el padre promedia el peso de los dos');

select private.apply_progress(
  :'child_a'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En revisión'),
  0
);

select is(private.measure_progress(:'parent_id'::uuid), 45::numeric, 'revisión pesa el tramo previo completo');
select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'En revisión',
  'con un hijo en revisión y otro en curso el padre queda en revisión'
);

select private.apply_progress(
  :'child_b'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Falta información'),
  null
);

select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'En revisión',
  'una pausa no adelanta al padre'
);
select is(private.measure_progress(:'parent_id'::uuid), 98.1::numeric, 'la pausa cuenta como 100 en la barra del padre');

select private.apply_progress(
  :'child_b'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Descartado'),
  null
);

select is(private.measure_progress(:'parent_id'::uuid), 95::numeric, 'el descartado sale de la cuenta');
select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'En revisión',
  'el padre se queda en el hijo que sí cuenta'
);

select private.apply_progress(
  :'child_a'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Listo'),
  null
);

select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'Listo',
  'el padre cierra cuando el único hijo que cuenta ya cerró'
);

select private.apply_progress(
  :'child_b'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En curso'),
  0
);

select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'En curso',
  'el padre no cierra mientras un hijo sigue en un estado anterior'
);

select private.apply_progress(
  :'child_b'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Falta información'),
  null
);

select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'Listo',
  'una pausa deja al padre en cierre'
);

select throws_ok(
  format(
    $sql$select private.apply_progress(%L::uuid, null, 10)$sql$,
    :'parent_id'
  ),
  'P0001',
  'el padre no se mueve a mano'
);

select throws_ok(
  format(
    $sql$update public.tickets set parent_id = %L::uuid where id = %L::uuid$sql$,
    :'child_b',
    :'child_a'
  ),
  'P0001',
  'un hijo no tiene hijos'
);

insert into public.sprints (company_id, name, starts_on, ends_on)
values (:'company_id'::uuid, 'Quincena', '2026-11-01', '2026-11-14')
returning id as child_sprint \gset

select throws_ok(
  format(
    $sql$update public.tickets set sprint_id = %L::uuid where id = %L::uuid$sql$,
    :'child_sprint',
    :'child_a'
  ),
  'P0001',
  'el hijo no lleva sprint'
);

update public.tickets
set version_id = (select id from public.versions where company_id = :'company_id'::uuid and name = '1.4')
where id = :'parent_id'::uuid;

update public.tickets
set hotfix = true
where id = :'child_a'::uuid;

select is(
  (
    select from_branch
    from public.ticket_rows
    where id = :'child_a'::uuid
  ),
  'main',
  'un hijo hot-fix nace de main'
);

select is(
  private.ticket_route(:'child_a'::uuid) ->> 'fromBranch',
  'main',
  'la ruta del agente manda el hijo hot-fix a main'
);

select is(
  (
    select lane
    from public.ticket_rows
    where id = :'child_a'::uuid
  ),
  'hotfix',
  'el hot-fix del hijo cambia su carril'
);

select throws_ok(
  format(
    $sql$select private.delete_ticket_row(%L::uuid)$sql$,
    :'parent_id'
  ),
  'P0001',
  'no se borra un padre con hijos'
);

select private.delete_ticket_row(:'child_b'::uuid);
select private.delete_ticket_row(:'child_a'::uuid);

select is(
  (select s.name from public.statuses s join public.tickets t on t.status_id = s.id where t.id = :'parent_id'::uuid),
  'Recibido',
  'sin hijos el padre vuelve al primer estado'
);
select is(
  (select local_percent from public.tickets where id = :'parent_id'::uuid),
  0,
  'sin hijos el porcentaje local vuelve a cero'
);
select is(private.measure_progress(:'parent_id'::uuid), 0::numeric, 'sin hijos la barra vuelve a cero');

select is(
  (select hotfix from public.tickets where id = :'ticket_id'::uuid),
  false,
  'un ticket nuevo no es hot-fix'
);

select throws_ok(
  format(
    $sql$update public.tickets set approx_time = %L where id = %L::uuid$sql$,
    repeat('a', 41),
    :'ticket_id'
  ),
  '23514',
  'el tiempo aproximado cabe en 40 caracteres'
);

update public.tickets
set approx_time = '1 semana y 2 días', hotfix = true
where id = :'ticket_id'::uuid;

select is(
  (select approx_time from public.tickets where id = :'ticket_id'::uuid),
  '1 semana y 2 días',
  'el ticket guarda el tiempo escrito'
);
select is(
  (select hotfix from public.tickets where id = :'ticket_id'::uuid),
  true,
  'el ticket puede marcarse como hot-fix'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}',
  true
);
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
set local role authenticated;

select public.create_intake_link(:'company_id'::uuid, 'Errores', 'ticket') as ticket_link \gset
select public.create_intake_link(:'company_id'::uuid, 'Abierta') as open_link \gset

select is(
  (select kinds from public.intake_links where token = :'ticket_link'),
  'ticket',
  'la liga nueva puede quedar solo en tickets'
);
select is(
  (select kinds from public.intake_links where token = :'open_link'),
  'both',
  'sin tipo la liga acepta tickets y requerimientos'
);

select throws_ok(
  format(
    $sql$select public.create_intake_link(%L::uuid, 'Rara', 'request')$sql$,
    :'company_id'
  ),
  'P0001',
  'la liga no acepta otro tipo'
);

select throws_ok(
  format(
    $sql$select public.create_ticket_from_intake(%L, 'Idea', E'Tipo\nRequerimiento\n\nQué quieres\nAlgo', null, 'Ana')$sql$,
    :'ticket_link'
  ),
  'P0001',
  'una liga de tickets rechaza un requerimiento'
);

select throws_ok(
  format(
    $sql$select public.create_ticket_from_intake(%L, 'Nota', 'Se rompió la pantalla', null, 'Ana')$sql$,
    :'ticket_link'
  ),
  'P0001',
  'una liga de tickets exige el bloque de tipo'
);

select (
  public.create_ticket_from_intake(
    :'ticket_link',
    'Se cayó',
    E'Tipo\nTicket\n\nQué pasó\nLa pantalla',
    null,
    'Ana'
  ) ->> 'id'
) as made_id \gset

select is(
  (select left(body, 11) from public.tickets where id = :'made_id'::uuid),
  E'Tipo\nTicket',
  'una liga de tickets guarda el reporte como ticket'
);

select (
  public.create_ticket_from_intake(
    :'open_link',
    'Idea',
    E'Tipo\nRequerimiento\n\nQué quieres\nExportar',
    null,
    'Ana'
  ) ->> 'id'
) as open_id \gset

select is(
  (select left(body, 18) from public.tickets where id = :'open_id'::uuid),
  E'Tipo\nRequerimiento',
  'una liga abierta sigue aceptando requerimientos'
);

insert into public.tickets (company_id, public_number, title, status_id, view_token_hash)
values (
  :'company_id'::uuid,
  90,
  'Aviso de estado',
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  repeat('9a', 32)
)
returning id as notice_id \gset

select private.apply_progress(
  :'notice_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  40
);

select is(
  (select count(*)::int from public.ticket_messages where ticket_id = :'notice_id'::uuid and side = 'aviso'),
  0,
  'guardar el porcentaje no avisa en los mensajes'
);

select private.apply_progress(
  :'notice_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'En cola'),
  null
);

select is(
  (select count(*)::int from public.ticket_messages where ticket_id = :'notice_id'::uuid and side = 'aviso' and body = 'Avanzó a En cola.'),
  1,
  'avanzar deja un aviso en los mensajes'
);

select private.apply_progress(
  :'notice_id'::uuid,
  (select id from public.statuses where company_id = :'company_id' and name = 'Recibido'),
  null
);

select is(
  (select count(*)::int from public.ticket_messages where ticket_id = :'notice_id'::uuid and side = 'aviso' and body = 'Regresó a Recibido.'),
  1,
  'regresar deja un aviso en los mensajes'
);

select is(
  (select count(*)::int from public.ticket_messages where ticket_id = :'parent_id'::uuid and side = 'aviso' and body = 'Avanzó a En curso.'),
  1,
  'el padre avisa cuando un hijo lo adelanta'
);

select set_config(
  'request.jwt.claims',
  '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}',
  true
);
set local role authenticated;

select is(
  (
    select from_branch
    from public.ticket_rows
    where company_id = :'company_id'::uuid
      and title = 'Ver el cupo'
  ),
  'main',
  'un miembro lee de dónde nace la rama'
);

reset role;

select * from finish();

rollback;

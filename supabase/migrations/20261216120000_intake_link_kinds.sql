-- A public link can stay open to tickets and requests, or take tickets only.
-- Existing links stay open. The form hides the other choice, and the insert refuses it.
-- The report starts with a type block written by the form: "Tipo" and then "Ticket".

alter table public.intake_links
  add column kinds text not null default 'both';

alter table public.intake_links
  add constraint intake_links_kinds_check
  check (kinds in ('both', 'ticket'));

grant select (kinds) on public.intake_links to authenticated;

create or replace function public.read_intake(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  link public.intake_links;
  company public.companies;
begin
  link := private.intake_link(p_token);
  select * into company from public.companies c where c.id = link.company_id;
  return jsonb_build_object(
    'companyName', company.name,
    'label', link.label,
    'brandColor', company.brand_color,
    'accentColor', company.accent_color,
    'backgroundColor', company.background_color,
    'logoPath', company.logo_path,
    'kinds', link.kinds
  );
end;
$$;

drop function public.create_ticket_from_intake(text, text, text, text, text);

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
  if link.kinds = 'ticket'
    and pg_catalog.split_part(btrim(coalesce(p_body, '')), E'\n\n', 1) is distinct from E'Tipo\nTicket' then
    raise exception 'esta liga solo recibe tickets';
  end if;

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

drop function public.create_intake_link(uuid, text);

create function public.create_intake_link(
  p_company_id uuid,
  p_label text,
  p_kinds text default 'both'
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  secret text;
begin
  if not private.is_admin(p_company_id) then
    raise exception 'no autorizado';
  end if;
  if btrim(coalesce(p_label, '')) = '' then
    raise exception 'la liga necesita un nombre';
  end if;
  if p_kinds is null or p_kinds not in ('both', 'ticket') then
    raise exception 'la liga no acepta ese tipo';
  end if;
  secret := private.new_secret();
  insert into public.intake_links (company_id, token_hash, token, label, kinds)
  values (p_company_id, private.sha256_hex(secret), secret, btrim(p_label), p_kinds);
  return secret;
end;
$$;

revoke all on function public.create_intake_link(uuid, text, text) from public, anon, authenticated;
grant execute on function public.create_intake_link(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

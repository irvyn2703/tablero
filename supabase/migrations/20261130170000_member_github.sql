-- Optional GitHub login. The photo and the profile link are derived from it.
-- Alias and login save together so one failure cannot leave them half written.

alter table public.company_members
  add column github text;

alter table public.company_members
  add constraint company_members_github_check
  check (
    github is null
    or github ~ '^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$'
  );

grant select (github) on public.company_members to authenticated;

drop function public.set_member_alias(uuid, uuid, text);

create function public.set_member_alias(
  p_company_id uuid,
  p_user_id uuid,
  p_alias text,
  p_github text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean text := btrim(coalesce(p_alias, ''));
  raw text := btrim(coalesce(p_github, ''));
  login text;
begin
  if (select auth.uid()) is null then
    raise exception 'no autorizado';
  end if;
  if not private.is_admin(p_company_id)
    and (
      p_user_id is distinct from (select auth.uid())
      or not private.can_edit(p_company_id)
    ) then
    raise exception 'no autorizado';
  end if;
  if char_length(clean) < 1 or char_length(clean) > 40 then
    raise exception 'el alias necesita entre 1 y 40 caracteres';
  end if;

  login := regexp_replace(raw, '^@+', '');
  login := regexp_replace(login, '^https?://(www\.)?github\.com/', '', 'i');
  login := regexp_replace(login, '[/?#].*$', '');
  login := regexp_replace(login, '\.git$', '', 'i');

  if login = '' then
    login := null;
  elsif login !~ '^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$' then
    raise exception 'el usuario de GitHub no es válido';
  end if;

  update public.company_members
    set alias = clean,
        github = login
  where company_id = p_company_id
    and user_id = p_user_id;

  if not found then
    raise exception 'miembro no encontrado';
  end if;

  return login;
end;
$$;

revoke all on function public.set_member_alias(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.set_member_alias(uuid, uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

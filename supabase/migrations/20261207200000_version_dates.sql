alter table public.versions
  add column starts_on date,
  add column ends_on date,
  add constraint versions_span_check
    check (starts_on is null or ends_on is null or ends_on >= starts_on);

notify pgrst, 'reload schema';

-- Sổ điểm phát biểu: atomic private per-account synchronization.
-- Run as a migration from the project owner. No public access.
create table if not exists public.score_sync (
  owner uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0),
  encrypted jsonb,
  changed_at timestamptz not null default now()
);
create table if not exists public.score_sync_receipts (
  owner uuid not null references auth.users(id) on delete cascade,
  mutation uuid not null,
  revision bigint not null,
  primary key(owner, mutation)
);
alter table public.score_sync enable row level security;
alter table public.score_sync_receipts enable row level security;
revoke all on public.score_sync, public.score_sync_receipts from public, anon, authenticated;

create or replace function public.score_sync_read()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); result jsonb;
begin
  if me is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  select jsonb_build_object('revision', revision, 'encrypted', encrypted)
    into result from public.score_sync where owner = me;
  return coalesce(result, '{"revision":0,"encrypted":null}'::jsonb);
end;
$$;

create or replace function public.score_sync_commit(expected_revision bigint, mutation_id uuid, ciphertext jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); oldrev bigint; done_rev bigint;
begin
  if me is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if expected_revision is null or expected_revision < 0 or mutation_id is null
    or ciphertext is null or jsonb_typeof(ciphertext) <> 'object'
    or ciphertext->>'v' is distinct from '1'
    or jsonb_typeof(ciphertext->'iv') is distinct from 'string'
    or jsonb_typeof(ciphertext->'data') is distinct from 'string'
    or octet_length(ciphertext::text) > 4000000
  then raise exception 'Invalid encrypted update' using errcode = '22023'; end if;
  insert into public.score_sync(owner) values (me) on conflict (owner) do nothing;
  select revision into oldrev from public.score_sync where owner = me for update;
  select revision into done_rev from public.score_sync_receipts where owner = me and mutation = mutation_id;
  if found then
    return jsonb_build_object('ok', true, 'revision', done_rev, 'replayed', true);
  end if;
  if oldrev <> expected_revision then
    return jsonb_build_object('ok', false, 'revision', oldrev);
  end if;
  update public.score_sync set revision = oldrev + 1, encrypted = ciphertext, changed_at = now() where owner = me;
  insert into public.score_sync_receipts(owner, mutation, revision) values (me, mutation_id, oldrev + 1);
  return jsonb_build_object('ok', true, 'revision', oldrev + 1, 'replayed', false);
end;
$$;
revoke all on function public.score_sync_read() from public, anon, authenticated;
revoke all on function public.score_sync_commit(bigint, uuid, jsonb) from public, anon, authenticated;
grant usage on schema public to authenticated;
grant execute on function public.score_sync_read() to authenticated;
grant execute on function public.score_sync_commit(bigint, uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';

begin;
create table if not exists public.line_support_read_nonces (
  nonce uuid primary key,
  expires_at timestamptz not null
);
alter table public.line_support_read_nonces enable row level security;
revoke all on public.line_support_read_nonces from public, anon, authenticated;
grant select, insert, delete on public.line_support_read_nonces to service_role;
create or replace function public.claim_line_support_read_nonce(request_nonce uuid, request_time bigint)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
  if request_time is null or abs(extract(epoch from statement_timestamp()) - request_time) > 60 then
    return false;
  end if;
  delete from public.line_support_read_nonces where expires_at < statement_timestamp();
  insert into public.line_support_read_nonces (nonce, expires_at)
  values (request_nonce, to_timestamp(request_time) + interval '65 seconds')
  on conflict do nothing;
  return found;
end;
$$;
revoke all on function public.claim_line_support_read_nonce(uuid,bigint) from public, anon, authenticated;
grant execute on function public.claim_line_support_read_nonce(uuid,bigint) to service_role;
commit;

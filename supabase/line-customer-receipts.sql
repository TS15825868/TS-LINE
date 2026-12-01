begin;

create table if not exists public.line_customer_receipts (
  kind text not null check (kind in ('welcome', 'human_wait')),
  customer_key text not null check (customer_key ~ '^[0-9a-f]{64}$'),
  claimed_at timestamptz not null,
  primary key (kind, customer_key)
);
alter table public.line_customer_receipts enable row level security;
revoke all on public.line_customer_receipts from public, anon, authenticated;
grant select, insert, update on public.line_customer_receipts to service_role;

create or replace function public.claim_line_customer_receipt(receipt_kind text, receipt_key text)
returns boolean language plpgsql security invoker set search_path = ''
as $$
begin
  insert into public.line_customer_receipts as receipts (kind, customer_key, claimed_at)
  values (receipt_kind, receipt_key, statement_timestamp())
  on conflict (kind, customer_key) do update
    set claimed_at = excluded.claimed_at
    where excluded.kind = 'human_wait'
      and receipts.claimed_at <= excluded.claimed_at - interval '60 minutes';
  return found;
end;
$$;

revoke all on function public.claim_line_customer_receipt(text,text) from public, anon, authenticated;
grant execute on function public.claim_line_customer_receipt(text,text) to service_role;
commit;

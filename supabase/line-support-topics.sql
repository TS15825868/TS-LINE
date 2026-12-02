create table public.line_support_topics (
 category text primary key check (category in ('delivery','order_status','product_question','other')),
 occurrences bigint not null default 0,
 last_seen timestamptz not null default now(),
 review_state text not null default 'pending' check (review_state in ('pending','reviewed'))
);
create table public.line_support_events (event_digest text primary key check (event_digest ~ '^[a-f0-9]{64}$'), captured_at timestamptz not null default now());
alter table public.line_support_topics enable row level security;
alter table public.line_support_events enable row level security;
revoke all on public.line_support_topics, public.line_support_events from public, anon, authenticated;
grant select, insert, update on public.line_support_topics to service_role;
grant insert, select on public.line_support_events to service_role;
create function public.record_line_support_topic(topic_category text, digest text) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
 insert into public.line_support_events(event_digest) values(digest) on conflict do nothing;
 if not found then return false; end if;
 insert into public.line_support_topics(category,occurrences) values(topic_category,1)
 on conflict(category) do update set occurrences=line_support_topics.occurrences+1,last_seen=now();
 return true;
end $$;
revoke all on function public.record_line_support_topic(text,text) from public, anon, authenticated;
grant execute on function public.record_line_support_topic(text,text) to service_role;

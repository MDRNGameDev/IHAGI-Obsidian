-- I Have a Game Idea: Pro subscriptions and usage.
-- Only the Pro server (service role) writes these tables. Signed-in users can read their own rows.

-- One row per Pro user. Stripe's webhook will keep this up to date; until then, add rows by hand to test.
create table if not exists public.pro_subscriptions (
  user_id uuid primary key references auth.users (id) on delete cascade,
  status text not null default 'inactive'
    check (status in ('active', 'trialing', 'past_due', 'canceled', 'inactive')),
  current_period_start timestamptz,
  current_period_end timestamptz,
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  updated_at timestamptz not null default now()
);

-- One row per counted run: a new game interview, or a Deepen / Update idea run.
-- No game content is stored, only who, what kind and when.
create table if not exists public.pro_runs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('interview', 'ai_run')),
  created_at timestamptz not null default now()
);
create index if not exists pro_runs_user_kind_time on public.pro_runs (user_id, kind, created_at);

alter table public.pro_subscriptions enable row level security;
alter table public.pro_runs enable row level security;

drop policy if exists "Users read their own subscription" on public.pro_subscriptions;
create policy "Users read their own subscription" on public.pro_subscriptions
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "Users read their own runs" on public.pro_runs;
create policy "Users read their own runs" on public.pro_runs
  for select to authenticated using ((select auth.uid()) = user_id);

-- Counts and records a run in one step, so two runs started at once can't both slip past the limit.
-- Returns the new run's id, or a null run_id when the limit is reached.
create or replace function public.start_pro_run(p_user uuid, p_kind text, p_limit int, p_since timestamptz)
returns table (run_id uuid, used int)
language plpgsql
security definer
set search_path = public
as $$
declare
  n int;
  rid uuid;
begin
  perform pg_advisory_xact_lock(hashtext('pro_runs:' || p_user::text));
  select count(*) into n from public.pro_runs
    where user_id = p_user and kind = p_kind and created_at >= p_since;
  if n >= p_limit then
    return query select null::uuid, n;
    return;
  end if;
  insert into public.pro_runs (user_id, kind) values (p_user, p_kind) returning id into rid;
  return query select rid, n + 1;
end;
$$;

revoke execute on function public.start_pro_run(uuid, text, int, timestamptz) from public, anon, authenticated;
grant execute on function public.start_pro_run(uuid, text, int, timestamptz) to service_role;

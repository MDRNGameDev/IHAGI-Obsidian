-- Which Pro plan a subscriber is on, and whether they've cancelled (Pro until the period ends).
alter table public.pro_subscriptions
  add column if not exists plan text check (plan in ('monthly', 'yearly')),
  add column if not exists cancel_at_period_end boolean not null default false;

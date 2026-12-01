-- Explicit table permissions for the Pro tables.
-- Newer Supabase projects don't always grant these by default. Row level security still
-- applies to signed-in users (they can only read their own rows); the server's service role
-- bypasses it to count runs and read subscriptions.

grant usage on schema public to service_role, authenticated;

grant select, insert, update, delete on table public.pro_subscriptions to service_role;
grant select, insert, update, delete on table public.pro_runs to service_role;

grant select on table public.pro_subscriptions to authenticated;
grant select on table public.pro_runs to authenticated;

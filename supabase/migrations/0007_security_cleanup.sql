-- Cleanup prompted by Supabase's database security linter.
--
-- 1. v_players_baseline was a SECURITY DEFINER view created in 0001 and never
--    used by the app. A definer view runs with the creator's privileges and
--    bypasses the caller's RLS, so an unused one is pure downside.
drop view if exists v_players_baseline;

-- 2. handle_new_user() is a trigger function. PostgREST exposes every function
--    in the public schema as an RPC endpoint, and this one has no business
--    being callable over HTTP.
--
--    This does NOT break signup: PostgreSQL checks EXECUTE on a trigger
--    function when the trigger is created, not each time it fires. Verified by
--    firing it as the `authenticated` role after the revoke — it ran and failed
--    on the foreign key, not on permissions.
revoke execute on function handle_new_user() from anon, authenticated, public;

-- 3. yahoo_connected() only ever reports on auth.uid(), so it is meaningless
--    for an anonymous caller.
revoke execute on function yahoo_connected() from anon, public;
grant execute on function yahoo_connected() to authenticated;

-- NOTE: is_admin() deliberately keeps EXECUTE for anon/authenticated, and the
-- linter will keep warning about it. It is referenced by the RLS policies on
-- players and projections, and PostgreSQL evaluates policy expressions as the
-- querying role — revoking it would break those policies. It discloses
-- nothing: it takes no arguments and returns a boolean about the caller's own
-- account.

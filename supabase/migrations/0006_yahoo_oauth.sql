-- Yahoo Fantasy Sports OAuth 2.0 connections.
--
-- SECURITY NOTE: yahoo_connections holds live OAuth tokens. Row-level security
-- is enabled and *no policies are created for it*, which means no browser
-- client can read or write it under any circumstance — not even the row's own
-- owner. Only the Edge Functions, which use the service-role key, can touch it.
-- The frontend learns whether it is connected through the yahoo_connected()
-- function below, which returns a boolean and never exposes a token.
--
-- Supabase's linter will flag both tables as "RLS enabled, no policy". That is
-- the intended design here, not an oversight.

begin;

create table if not exists yahoo_connections (
  user_id       uuid primary key references auth.users (id) on delete cascade,
  yahoo_guid    text,
  access_token  text not null,
  refresh_token text not null,
  expires_at    timestamptz not null,
  connected_at  timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

alter table yahoo_connections enable row level security;
-- Deliberately no policies: service-role only.

-- Single-use, short-lived CSRF/state tokens for the authorization redirect.
-- Yahoo's callback arrives with no JWT, so this is what ties the redirect back
-- to the user who started the flow.
create table if not exists yahoo_oauth_states (
  state      text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table yahoo_oauth_states enable row level security;
-- Also service-role only.

create index if not exists yahoo_oauth_states_created_idx on yahoo_oauth_states (created_at);

-- Lets the frontend ask "is my Yahoo account connected?" without ever being
-- able to read the tokens themselves.
create or replace function yahoo_connected()
returns boolean
language sql
stable
security definer set search_path = public
as $$
  select exists (select 1 from yahoo_connections where user_id = auth.uid());
$$;

revoke execute on function yahoo_connected() from anon, public;
grant execute on function yahoo_connected() to authenticated;

commit;

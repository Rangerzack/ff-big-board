Deployed to the Supabase project as the `sync-projections` Edge Function
(`verify_jwt: true`). Source of truth for the deployed copy is the Supabase
dashboard → Edge Functions; this directory keeps it in git.

Called from the app's admin Projections tab. It passes the caller's JWT through
to PostgREST, so the existing "projections: admin write" RLS policy is what
authorises the write — no service-role key is involved.

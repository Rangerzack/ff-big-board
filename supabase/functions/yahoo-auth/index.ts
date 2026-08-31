// Step 1 of the Yahoo OAuth 2.0 flow: hand the signed-in user a Yahoo consent
// URL to visit.
//
// We mint a random, single-use `state` token and store it against the user id.
// Yahoo's redirect back to us carries no JWT, so that state row is what proves
// which account the callback belongs to (and doubles as CSRF protection).
//
// Requires the YAHOO_CLIENT_ID secret. Scope is fspt-r (fantasy read-only) —
// the app never needs write access to anyone's Yahoo league.

import { createClient } from "jsr:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const authorization = req.headers.get("Authorization") ?? "";

    // Identify the caller with their own JWT before anything else.
    const asUser = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: userData } = await asUser.auth.getUser();
    if (!userData?.user) return json({ error: "Sign in first." }, 401);

    const clientId = Deno.env.get("YAHOO_CLIENT_ID");
    if (!clientId) {
      return json({
        error: "YAHOO_CLIENT_ID is not set. Add it under Edge Functions → Secrets in the Supabase dashboard.",
      }, 500);
    }

    // Writing the state row needs the service role: yahoo_oauth_states has RLS
    // on with no policies, so it is unreachable from any browser client.
    const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    const state = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");

    // Clear any stale states for this user, plus anything older than 15 minutes.
    await admin.from("yahoo_oauth_states").delete().eq("user_id", userData.user.id);
    await admin.from("yahoo_oauth_states").delete()
      .lt("created_at", new Date(Date.now() - 15 * 60 * 1000).toISOString());

    const { error: insErr } = await admin.from("yahoo_oauth_states")
      .insert({ state, user_id: userData.user.id });
    if (insErr) throw insErr;

    const redirectUri = `${supabaseUrl}/functions/v1/yahoo-callback`;
    const authorizeUrl = "https://api.login.yahoo.com/oauth2/request_auth?" +
      new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "fspt-r",
        state,
      }).toString();

    return json({ authorizeUrl, redirectUri });
  } catch (err) {
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});

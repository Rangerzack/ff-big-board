// Step 2 of the Yahoo OAuth 2.0 flow: Yahoo redirects the user's browser here
// with ?code=&state=, and we trade the code for tokens.
//
// WHY verify_jwt IS DISABLED HERE: this endpoint is a browser redirect target
// for Yahoo, so the request cannot carry a Supabase JWT. It authenticates
// instead on the `state` token minted by yahoo-auth: a 64-hex-char random
// value, tied to one user, single-use (deleted on first read), and expired
// after 15 minutes. An attacker with no valid unused state gets nothing.
//
// Requires secrets: YAHOO_CLIENT_ID, YAHOO_CLIENT_SECRET, APP_URL.

import { createClient } from "jsr:@supabase/supabase-js@2";

const STATE_TTL_MS = 15 * 60 * 1000;

function back(appUrl: string, params: Record<string, string>) {
  const url = new URL(appUrl);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
}

Deno.serve(async (req: Request) => {
  const appUrl = Deno.env.get("APP_URL") || "https://rangerzack.github.io/ff-big-board/";

  try {
    const url = new URL(req.url);
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const denied = url.searchParams.get("error");

    if (denied) return back(appUrl, { yahoo: "denied" });
    if (!code || !state) return back(appUrl, { yahoo: "error", reason: "missing_code_or_state" });

    const clientId = Deno.env.get("YAHOO_CLIENT_ID");
    const clientSecret = Deno.env.get("YAHOO_CLIENT_SECRET");
    if (!clientId || !clientSecret) {
      return back(appUrl, { yahoo: "error", reason: "secrets_not_configured" });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Consume the state token: read it, then delete it so it can never be reused.
    const { data: stateRow } = await admin
      .from("yahoo_oauth_states").select("user_id, created_at").eq("state", state).maybeSingle();
    await admin.from("yahoo_oauth_states").delete().eq("state", state);

    if (!stateRow) return back(appUrl, { yahoo: "error", reason: "unknown_state" });
    if (Date.now() - new Date(stateRow.created_at).getTime() > STATE_TTL_MS) {
      return back(appUrl, { yahoo: "error", reason: "state_expired" });
    }

    const redirectUri = `${supabaseUrl}/functions/v1/yahoo-callback`;
    const tokenRes = await fetch("https://api.login.yahoo.com/oauth2/get_token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: "Basic " + btoa(`${clientId}:${clientSecret}`),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
        code,
      }).toString(),
    });

    const tokens = await tokenRes.json();
    if (!tokenRes.ok || !tokens.access_token) {
      console.error("Yahoo token exchange failed", tokenRes.status, tokens?.error);
      return back(appUrl, { yahoo: "error", reason: "token_exchange_failed" });
    }

    const expiresAt = new Date(Date.now() + (Number(tokens.expires_in) || 3600) * 1000).toISOString();
    const { error: upErr } = await admin.from("yahoo_connections").upsert({
      user_id: stateRow.user_id,
      yahoo_guid: tokens.xoauth_yahoo_guid ?? null,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_at: expiresAt,
      updated_at: new Date().toISOString(),
    }, { onConflict: "user_id" });
    if (upErr) throw upErr;

    return back(appUrl, { yahoo: "connected" });
  } catch (err) {
    console.error("yahoo-callback error", err);
    return back(appUrl, { yahoo: "error", reason: "server_error" });
  }
});

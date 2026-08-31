// Reads the signed-in user's Yahoo fantasy data using the tokens stored by
// yahoo-callback, refreshing the access token when it has expired.
//
// Tokens are only ever read with the service-role key and never returned to
// the browser — the client gets leagues, teams and rosters, nothing else.
//
// POST body:
//   { action: "status" }                      -> { connected, yahoo_guid }
//   { action: "teams" }                       -> the user's NFL teams + leagues
//   { action: "roster", team_key: "nfl.l..." } -> that team's players
//   { action: "disconnect" }                  -> forget the tokens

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

// --- Yahoo's JSON is deeply nested with numeric keys; these two helpers turn
// --- it back into plain objects.

// Finds every `{ "0": { <wrapper>: ... }, "1": {...}, count: n }` container and
// returns the wrapped values.
function findEntries(node: unknown, wrapper: string, out: unknown[] = []): unknown[] {
  if (!node || typeof node !== "object") return out;
  const obj = node as Record<string, unknown>;
  if (!Array.isArray(node) && typeof obj.count === "number") {
    for (const key of Object.keys(obj)) {
      if (!/^\d+$/.test(key)) continue;
      const entry = obj[key] as Record<string, unknown> | undefined;
      if (entry && typeof entry === "object" && wrapper in entry) out.push(entry[wrapper]);
    }
  }
  for (const value of Object.values(obj)) findEntries(value, wrapper, out);
  return out;
}

// Flattens one entry (an array of partial objects, in Yahoo's style) into a
// single object. Scoped to one entry, so fields never leak between records.
function flatten(node: unknown, out: Record<string, unknown> = {}): Record<string, unknown> {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, out);
    return out;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (value && typeof value === "object") {
      if (key === "name" && !Array.isArray(value)) {
        out.name = (value as Record<string, unknown>).full ?? out.name;
      }
      // Skip deeper collections (roster, players, ...) — handled separately.
    } else if (!(key in out)) {
      out[key] = value;
    }
  }
  return out;
}

async function yahooGet(path: string, accessToken: string) {
  const res = await fetch(`https://fantasysports.yahooapis.com/fantasy/v2/${path}?format=json`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Yahoo API ${res.status} on ${path}: ${text.slice(0, 200)}`);
  }
  return await res.json();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const authorization = req.headers.get("Authorization") ?? "";

    const asUser = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authorization } },
    });
    const { data: userData } = await asUser.auth.getUser();
    if (!userData?.user) return json({ error: "Sign in first." }, 401);
    const userId = userData.user.id;

    const admin = createClient(supabaseUrl, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    let body: Record<string, unknown> = {};
    try { body = await req.json(); } catch { /* empty body is fine */ }
    const action = String(body.action ?? "status");

    if (action === "disconnect") {
      await admin.from("yahoo_connections").delete().eq("user_id", userId);
      return json({ ok: true, connected: false });
    }

    const { data: conn } = await admin
      .from("yahoo_connections").select("*").eq("user_id", userId).maybeSingle();

    if (!conn) return json({ connected: false });
    if (action === "status") return json({ connected: true, yahoo_guid: conn.yahoo_guid });

    // Refresh the access token if it is expired or about to be.
    let accessToken = conn.access_token as string;
    if (new Date(conn.expires_at).getTime() - Date.now() < 60_000) {
      const clientId = Deno.env.get("YAHOO_CLIENT_ID");
      const clientSecret = Deno.env.get("YAHOO_CLIENT_SECRET");
      if (!clientId || !clientSecret) return json({ error: "Yahoo secrets are not configured." }, 500);

      const res = await fetch("https://api.login.yahoo.com/oauth2/get_token", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: "Basic " + btoa(`${clientId}:${clientSecret}`),
        },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: conn.refresh_token as string,
          redirect_uri: `${supabaseUrl}/functions/v1/yahoo-callback`,
        }).toString(),
      });
      const refreshed = await res.json();
      if (!res.ok || !refreshed.access_token) {
        // Refresh token is dead — make the user reconnect.
        await admin.from("yahoo_connections").delete().eq("user_id", userId);
        return json({ connected: false, error: "Yahoo access expired. Please reconnect." }, 401);
      }
      accessToken = refreshed.access_token;
      await admin.from("yahoo_connections").update({
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token ?? conn.refresh_token,
        expires_at: new Date(Date.now() + (Number(refreshed.expires_in) || 3600) * 1000).toISOString(),
        updated_at: new Date().toISOString(),
      }).eq("user_id", userId);
    }

    if (action === "teams") {
      const payload = await yahooGet("users;use_login=1/games;game_keys=nfl/teams", accessToken);
      const teams = findEntries(payload, "team").map((t) => {
        const f = flatten(t);
        const teamKey = String(f.team_key ?? "");
        return {
          team_key: teamKey,
          league_key: teamKey.split(".t.")[0] || null,
          name: f.name ?? "(unnamed team)",
          logo: f.team_logos ?? null,
        };
      }).filter((t) => t.team_key);

      // League names, matched up by league_key.
      const leagueNames: Record<string, string> = {};
      try {
        const lp = await yahooGet("users;use_login=1/games;game_keys=nfl/leagues", accessToken);
        for (const l of findEntries(lp, "league")) {
          const f = flatten(l);
          if (f.league_key) leagueNames[String(f.league_key)] = String(f.name ?? "");
        }
      } catch { /* league names are a nicety, not required */ }

      return json({
        connected: true,
        teams: teams.map((t) => ({ ...t, league_name: t.league_key ? leagueNames[t.league_key] ?? null : null })),
      });
    }

    if (action === "roster") {
      const teamKey = String(body.team_key ?? "");
      if (!/^[\w.-]+$/.test(teamKey)) return json({ error: "Bad team_key." }, 400);
      const payload = await yahooGet(`team/${teamKey}/roster`, accessToken);
      const players = findEntries(payload, "player").map((p) => {
        const f = flatten(p);
        return {
          name: f.name ?? null,
          position: f.display_position ?? f.primary_position ?? null,
          team: f.editorial_team_abbr ?? null,
          status: f.status ?? null,
        };
      }).filter((p) => p.name);
      return json({ connected: true, team_key: teamKey, players });
    }

    return json({ error: `Unknown action "${action}".` }, 400);
  } catch (err) {
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});

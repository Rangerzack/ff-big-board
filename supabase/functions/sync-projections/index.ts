// Pulls PPR projections from Sleeper's public API into the `projections` table.
//
// Admin only. The caller's JWT is passed straight through to PostgREST, so the
// existing row-level security policy ("projections: admin write") is what
// actually authorises the write — no service-role key is used anywhere here.
//
// POST body (all optional):
//   { }                  -> current NFL week (from Sleeper) + the week-0 baseline
//   { weeks: [1,2,3] }   -> those weeks
//   { all: true }        -> all 18 weeks (slow; use for a full refresh)
//   { baseline: false }  -> skip the week-0 baseline
//
// Rows whose source is 'manual' are never overwritten, so an admin's hand-typed
// numbers survive every re-sync.

import { createClient } from "jsr:@supabase/supabase-js@2";

const SEASON = "2026";
const GAMES = 17; // week 0 baseline = season projection / games, i.e. points per game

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

async function sleeper(path: string) {
  const res = await fetch(`https://api.sleeper.app/v1/${path}`);
  if (!res.ok) throw new Error(`Sleeper ${path} returned ${res.status}`);
  return await res.json();
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  try {
    const authorization = req.headers.get("Authorization") ?? "";
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authorization } } },
    );

    const { data: userData } = await supabase.auth.getUser();
    if (!userData?.user) return json({ error: "Sign in first." }, 401);

    const { data: profile } = await supabase
      .from("profiles").select("is_admin").eq("id", userData.user.id).maybeSingle();
    if (!profile?.is_admin) return json({ error: "Admins only." }, 403);

    let body: Record<string, unknown> = {};
    try { body = await req.json(); } catch { /* empty body is fine */ }

    let weeks: number[];
    if (body.all === true) {
      weeks = Array.from({ length: 18 }, (_, i) => i + 1);
    } else if (Array.isArray(body.weeks)) {
      weeks = (body.weeks as unknown[])
        .map(Number).filter((w) => Number.isInteger(w) && w >= 1 && w <= 18);
    } else {
      const state = await sleeper("state/nfl");
      weeks = [Math.min(18, Math.max(1, Number(state?.week) || 1))];
    }

    const { data: players, error: playersErr } = await supabase
      .from("players").select("id, sleeper_id").not("sleeper_id", "is", null);
    if (playersErr) throw playersErr;
    const bySleeper = new Map<string, number>(
      (players ?? []).map((p) => [p.sleeper_id as string, p.id as number]),
    );
    if (bySleeper.size === 0) {
      return json({ error: "No players have a sleeper_id yet." }, 400);
    }

    const now = new Date().toISOString();
    const rows: Array<Record<string, unknown>> = [];

    const collect = (payload: Record<string, { pts_ppr?: number }>, week: number, divisor = 1) => {
      for (const [sleeperId, playerId] of bySleeper) {
        const pts = payload?.[sleeperId]?.pts_ppr;
        if (typeof pts !== "number") continue; // missing = bye week or not projected
        rows.push({
          player_id: playerId,
          week,
          points: Math.round((pts / divisor) * 10) / 10,
          source: "sleeper",
          updated_at: now,
        });
      }
    };

    if (body.baseline !== false) {
      collect(await sleeper(`projections/nfl/regular/${SEASON}`), 0, GAMES);
    }
    for (const week of weeks) {
      collect(await sleeper(`projections/nfl/regular/${SEASON}/${week}`), week);
    }

    // Never clobber an admin's hand-entered numbers.
    const { data: manual } = await supabase
      .from("projections").select("player_id, week").eq("source", "manual");
    const manualKeys = new Set((manual ?? []).map((m) => `${m.player_id}:${m.week}`));
    const toWrite = rows.filter((r) => !manualKeys.has(`${r.player_id}:${r.week}`));

    let written = 0;
    for (let i = 0; i < toWrite.length; i += 500) {
      const chunk = toWrite.slice(i, i + 500);
      const { error } = await supabase
        .from("projections").upsert(chunk, { onConflict: "player_id,week" });
      if (error) throw error;
      written += chunk.length;
    }

    return json({
      ok: true,
      season: SEASON,
      weeks,
      baseline: body.baseline !== false,
      written,
      skipped_manual: rows.length - toWrite.length,
    });
  } catch (err) {
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});

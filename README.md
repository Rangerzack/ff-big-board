# FF Big Board

The 2026 fantasy draft board (10-team, full PPR) as a hosted web app with
accounts: people sign up, build their team from the player pool, and the app
picks their best starting lineup each week from shared projections.

No build step, no Node — plain ES modules in `web/`, a Supabase project for
auth + data, and any static host for the files.

```
supabase/migrations/   SQL to paste into the Supabase SQL editor, in order
web/                   the site (open index.html via a local server)
  index.html           markup for every tab
  styles.css           the board's dark design system + app additions
  board-data.js        the 150 players, round notes, slot plans, strategy
  board.js             Big Board / Rounds / Slots / Strategy tabs
  store.js             data access — Supabase, or localStorage demo mode
  optimizer.js         lineup optimizer (pure functions, no DOM)
  app.js               auth, teams, rosters, lineup, admin projections
  config.js            Supabase URL + key, lineup presets
  serve.ps1            dependency-free local server (PowerShell)
```

## 1. Create the backend (Supabase)

1. Go to <https://supabase.com/dashboard> → **New project**. Pick any name and
   region; save the database password somewhere (you won't need it for the app).
2. Open **SQL Editor → New query**, paste the contents of each file below, and
   click **Run** — in this order:
   1. `supabase/migrations/0001_schema.sql` — tables, triggers, row-level security
   2. `supabase/migrations/0002_seed_players.sql` — the 150-player board
   3. `supabase/migrations/0003_seed_projections.sql` — baseline points per game
3. **Authentication → Providers → Email**: leave Email enabled. If you want
   people to be able to sign up and play immediately, turn **off** "Confirm
   email" (otherwise they get a confirmation link first, which also works).
4. **Authentication → URL Configuration**: set *Site URL* to wherever you'll
   host the site (e.g. `https://<you>.github.io/ff-big-board/`). Needed for the
   confirmation-email link to land on your site.

## 2. Point the site at it

**Project Settings → API** → copy *Project URL* and the *anon / publishable*
key into `web/config.js`:

```js
export const SUPABASE_URL = 'https://xxxxxxxx.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_...';
```

That key is safe to ship in the page. Every table has row-level security
(`0001_schema.sql`): anyone can read the board and projections, signed-in
users can only see and edit **their own** teams, and only admins can change
projections or player status.

### Make yourself admin

Sign up in the app once, then run in the SQL editor:

```sql
update profiles set is_admin = true
where id = (select id from auth.users where email = 'you@example.com');
```

Reload the app and a **Projections** tab appears where you can set weekly
points, injury status (OUT / IR / SUSP are benched automatically), and bye
weeks for every player. Those apply to everyone.

## 3. Run it locally

```bash
powershell -ExecutionPolicy Bypass -File web/serve.ps1
```

Then open <http://localhost:8787>. (ES modules won't load over `file://`,
hence the server.)

With `SUPABASE_URL` left empty, the app runs in **demo mode**: the board works,
and My Team / Lineup save to the browser's localStorage using the same baseline
projection curve as the seed SQL. Useful for kicking the tires before the
backend exists.

## 4. Host it

The site is static, so anything works. Simplest is GitHub Pages:

```bash
git init
git add .
git commit -m "FF big board with Supabase backend"
gh repo create ff-big-board --public --source=. --push
```

Then on GitHub: **Settings → Pages → Source: Deploy from a branch → `main`,
folder `/web`** … GitHub Pages can't pick a subfolder other than `/` or
`/docs`, so either rename `web` to `docs`, or use Netlify / Cloudflare Pages
(drag-and-drop the `web` folder; both are free and take ~1 minute).

Whatever URL you end up with, put it in Supabase **Authentication → URL
Configuration → Site URL** and add it to *Redirect URLs*.

## How the lineup picker works

`optimizer.js` takes the roster, each player's projected points for the
selected week, and the team's slot configuration (`{QB:1, RB:2, WR:2, TE:1,
FLEX:1, K:1, DST:1}` by default; Superflex / 2-FLEX / custom presets are
offered when creating a team).

1. Players marked OUT / IR / SUSP, or on bye that week, are set aside.
2. Dedicated slots are filled with the highest-projected players at each
   position.
3. Each flex slot takes the best remaining eligible player (FLEX = RB/WR/TE,
   SUPERFLEX = QB/RB/WR/TE), most restrictive flex first.
4. "Close calls" lists bench players within 2 points of the starter they'd
   replace, so you know where a gut call is warranted.

Any projection can be edited inline on the Lineup tab to see the lineup
re-optimize; those edits are session-only. Admins save numbers for everyone
on the Projections tab.

### Where the projections come from

Real numbers, pulled from [Sleeper's public projections API][sleeper] — no key,
no account, no rate limit to speak of. Week 0 is the season baseline (Sleeper's
season total ÷ 17, i.e. points per game); weeks 1–18 are their weekly numbers.
Each board player carries a `sleeper_id` so the two can be joined.

Refresh them from the **Projections** tab (admin only):

- **Sync this week from Sleeper** — the selected week plus the baseline. Do this
  weekly during the season.
- **Sync all 18 weeks** — a full refresh, takes a few seconds.

Anything you type into the points box is saved with `source = 'manual'` and a
sync will **never** overwrite it, so your own reads always win.

Bye weeks are populated for all 32 teams and the optimizer drops those players
automatically. They were derived from the same Sleeper data: a team is on bye in
the week where none of its contributors have a projection.

[sleeper]: https://api.sleeper.app/v1/projections/nfl/regular/2026/1

## Connecting a Yahoo account

Yahoo is the only major host with a real public OAuth API, so users can link
their Yahoo account and import a roster in one click instead of adding players
by hand. ESPN has no public API or OAuth (its private-league route requires
users to paste session cookies, which this project deliberately does not do).

The flow uses three Edge Functions and never lets a token reach the browser:

1. `yahoo-auth` mints a single-use `state` token and returns Yahoo's consent URL.
2. `yahoo-callback` is Yahoo's redirect target. It has `verify_jwt` **disabled**,
   because a browser redirect from Yahoo cannot carry a Supabase JWT — it
   authenticates on the `state` token instead (random, tied to one user,
   single-use, 15-minute expiry). It swaps the code for tokens and stores them.
3. `yahoo-leagues` reads leagues, teams and rosters, refreshing the access token
   when it expires.

Tokens live in `yahoo_connections`, which has RLS enabled and **no policies at
all** — unreachable from any browser client, including the row's own owner. Only
the Edge Functions, holding the service-role key, can read it. The frontend just
calls `yahoo_connected()`, which returns a boolean.

### Setup (once)

1. Register an app at <https://developer.yahoo.com/apps/create/>:
   - **Application Type:** Web Application
   - **Redirect URI:** `https://<your-project-ref>.supabase.co/functions/v1/yahoo-callback`
   - **API Permissions:** tick **Fantasy Sports** → **Read** (read-only is all
     this app asks for)
2. Yahoo gives you a Client ID and Client Secret. In the Supabase dashboard, go
   to **Edge Functions → Secrets** and add three:

   | secret | value |
   | ------ | ----- |
   | `YAHOO_CLIENT_ID` | the Client ID from Yahoo |
   | `YAHOO_CLIENT_SECRET` | the Client Secret from Yahoo |
   | `APP_URL` | where to land users after the redirect, e.g. `https://rangerzack.github.io/ff-big-board/` |

   Keep the Client Secret in the dashboard only — it must never end up in
   `web/config.js` or anywhere else in the frontend.
3. Sign in to the app, open **My Team**, and click **Connect Yahoo**.

Until those secrets exist, the Connect button returns a clear error saying so;
nothing else in the app is affected.

## Data model

| table                | what                                                       |
| -------------------- | ---------------------------------------------------------- |
| `profiles`           | one per user; `is_admin` gates projection editing          |
| `players`            | the board + user-added players (`board_rank` null); carries `espn_rank`, `sleeper_id`, `bye_week` |
| `projections`        | `(player_id, week)` → points; week 0 = season baseline; `source` is `sleeper` or `manual` |
| `teams`              | name, league, `slots` JSON; owned by a user                |
| `team_players`       | roster membership                                          |
| `yahoo_connections`  | OAuth tokens; service-role only, no RLS policies           |
| `yahoo_oauth_states` | single-use OAuth state tokens; service-role only           |

## Edge Functions

| function            | verify_jwt | what                                              |
| ------------------- | ---------- | ------------------------------------------------- |
| `sync-projections`  | yes        | pulls Sleeper projections; admin-only via RLS     |
| `yahoo-auth`        | yes        | starts the Yahoo OAuth flow                       |
| `yahoo-callback`    | **no**     | Yahoo's redirect target; authenticates on `state` |
| `yahoo-leagues`     | yes        | reads leagues/teams/rosters, refreshes tokens     |

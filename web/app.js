// App controller: navigation, auth, teams, rosters, lineup, projections.

import { DEFAULT_SLOTS, SLOT_PRESETS, SEASON_WEEKS } from './config.js';
import { createStore } from './store.js';
import { initBoard, setTeamHook } from './board.js';
import { optimizeLineup, closeCalls, slotOrder } from './optimizer.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const posTag = (p) => '<span class="pos ' + p + '">' + p + '</span>';

const state = {
  store: null, session: null, profile: null,
  players: [], byId: new Map(),
  teams: [], team: null, rosterIds: [],
  week: 0, overrides: {},   // overrides: { playerId: points } for this session only
};

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------
function showPanel(id) {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x.dataset.t === id));
  document.querySelectorAll('.panel').forEach((x) => x.classList.toggle('on', x.id === id));
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (id === 'lineup') renderLineup();
  if (id === 'proj') renderProjections();
}
document.querySelectorAll('nav button').forEach((b) => b.onclick = () => showPanel(b.dataset.t));

function toast(msg, isErr = false) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast on' + (isErr ? ' err' : '');
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), isErr ? 6000 : 2500);
}
async function guard(fn) { try { await fn(); } catch (e) { console.error(e); toast(e.message || String(e), true); } }

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------
async function refreshAuth() {
  state.session = await state.store.session();
  state.profile = state.session ? await state.store.profile() : null;
  const signedIn = !!state.session;
  $('auth-forms').style.display = signedIn ? 'none' : '';
  $('auth-user').style.display = signedIn ? '' : 'none';
  $('nav-proj').style.display = state.profile?.is_admin ? '' : 'none';
  if (signedIn) {
    $('who').textContent = state.store.mode === 'local' ? 'Demo mode — saved in this browser only'
      : (state.profile?.display_name || state.session.user.email) + (state.profile?.is_admin ? ' (admin)' : '');
    await loadTeams();
  } else {
    state.teams = []; state.team = null; state.rosterIds = [];
    renderTeams(); setTeamHook(null);
  }
  await guard(renderYahoo);
}

$('signin-form').onsubmit = (e) => { e.preventDefault(); guard(async () => {
  await state.store.signIn($('si-email').value.trim(), $('si-pass').value);
  await refreshAuth(); toast('Signed in');
}); };
$('signup-form').onsubmit = (e) => { e.preventDefault(); guard(async () => {
  const d = await state.store.signUp($('su-email').value.trim(), $('su-pass').value, $('su-name').value.trim());
  if (d?.session) { await refreshAuth(); toast('Account created'); }
  else toast('Check your email to confirm your account, then sign in.');
}); };
$('signout').onclick = () => guard(async () => { await state.store.signOut(); await refreshAuth(); });
document.querySelectorAll('[data-authtab]').forEach((b) => b.onclick = () => {
  document.querySelectorAll('[data-authtab]').forEach((x) => x.classList.toggle('on', x === b));
  $('signin-form').style.display = b.dataset.authtab === 'in' ? '' : 'none';
  $('signup-form').style.display = b.dataset.authtab === 'up' ? '' : 'none';
});

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------
async function loadPlayers() {
  state.players = await state.store.players();
  state.byId = new Map(state.players.map((p) => [p.id, p]));
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------
async function loadTeams() {
  state.teams = await state.store.teams();
  if (state.team && !state.teams.find((t) => t.id === state.team.id)) state.team = null;
  if (!state.team && state.teams.length) state.team = state.teams[0];
  await loadRoster();
  renderTeams();
}
async function loadRoster() {
  state.rosterIds = state.team ? await state.store.roster(state.team.id) : [];
  const rostered = new Set(state.rosterIds.map((id) => state.byId.get(id)?.board_rank).filter(Boolean));
  setTeamHook(state.team ? { rostered, onAdd: (rank) => addByRank(rank) } : null);
  renderRoster();
}
async function addByRank(rank) {
  const p = state.players.find((x) => x.board_rank === rank);
  if (p) await addPlayer(p.id);
}
async function addPlayer(id) {
  await guard(async () => {
    await state.store.addToRoster(state.team.id, id);
    await loadRoster(); toast('Added ' + state.byId.get(id).name);
  });
}

function renderTeams() {
  const sel = $('team-select');
  sel.innerHTML = state.teams.map((t) => '<option value="' + t.id + '"' + (state.team?.id === t.id ? ' selected' : '') + '>' + esc(t.name) + (t.league ? ' — ' + esc(t.league) : '') + '</option>').join('');
  $('team-tools').style.display = state.team ? '' : 'none';
  $('no-team').style.display = state.team || !state.session ? 'none' : '';
  $('need-auth').style.display = state.session ? 'none' : '';
  if (state.team) $('slot-summary').textContent = slotOrder(state.team.slots).map((s) => s + (state.team.slots[s] > 1 ? '×' + state.team.slots[s] : '')).join(' · ');
}
$('team-select').onchange = (e) => guard(async () => {
  state.team = state.teams.find((t) => t.id === Number(e.target.value)); await loadRoster(); renderTeams();
});

// Create team
const presetSel = $('nt-preset');
presetSel.innerHTML = Object.keys(SLOT_PRESETS).map((k) => '<option>' + k + '</option>').join('') + '<option value="custom">Custom…</option>';
presetSel.onchange = () => { $('nt-custom').style.display = presetSel.value === 'custom' ? '' : 'none'; };
$('nt-custom').innerHTML = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'SUPERFLEX', 'K', 'DST'].map((s) =>
  '<label>' + s + ' <input type="number" min="0" max="4" data-slot="' + s + '" value="' + (DEFAULT_SLOTS[s] || 0) + '"></label>').join('');
$('new-team-form').onsubmit = (e) => { e.preventDefault(); guard(async () => {
  let slots;
  if (presetSel.value === 'custom') {
    slots = {}; $('nt-custom').querySelectorAll('input').forEach((i) => { const v = Number(i.value); if (v > 0) slots[i.dataset.slot] = v; });
  } else slots = SLOT_PRESETS[presetSel.value];
  const t = await state.store.createTeam({ name: $('nt-name').value.trim() || 'My Team', league: $('nt-league').value.trim(), slots });
  state.team = t; $('new-team-form').reset(); $('nt-custom').style.display = 'none';
  await loadTeams(); toast('Team created');
}); };
$('delete-team').onclick = () => guard(async () => {
  if (!confirm('Delete "' + state.team.name + '" and its roster?')) return;
  await state.store.deleteTeam(state.team.id); state.team = null; await loadTeams();
});

// ---------------------------------------------------------------------------
// Yahoo import
// ---------------------------------------------------------------------------
// Yahoo gives us names, not ids, so match on a normalised name + position.
const normName = (s) => String(s || '').toLowerCase()
  .replace(/\s+(jr|sr|ii|iii|iv|v)\.?$/, '').replace(/[^a-z]/g, '');

function matchYahooPlayer(yp) {
  const key = normName(yp.name);
  const pos = String(yp.position || '').toUpperCase().split(',')[0].replace('DEF', 'DST');
  let hit = state.players.find((p) => normName(p.name) === key && p.pos === pos);
  if (!hit) hit = state.players.find((p) => normName(p.name) === key);
  return hit || null;
}

async function renderYahoo() {
  const connected = state.session ? await state.store.yahooConnected() : false;
  state.yahooConnected = connected;
  $('yahoo-card').style.display = state.session ? '' : 'none';
  $('yahoo-connect').style.display = connected ? 'none' : '';
  $('yahoo-refresh').style.display = connected ? '' : 'none';
  $('yahoo-disconnect').style.display = connected ? '' : 'none';
  $('yahoo-blurb').textContent = connected
    ? 'Yahoo account connected (read-only). Pick a team below to import its roster.'
    : "Connect your Yahoo account and pull a real roster in, instead of adding players one at a time. Read-only — the app can see your leagues and rosters, and can't change anything in Yahoo.";
  if (!connected) { $('yahoo-teams').innerHTML = ''; return; }
  await loadYahooTeams();
}

async function loadYahooTeams() {
  const box = $('yahoo-teams');
  box.innerHTML = '<p class="hint">Loading your Yahoo leagues…</p>';
  await guard(async () => {
    const res = await state.store.yahooTeams();
    if (!res.teams?.length) { box.innerHTML = '<p class="hint">No NFL teams found on this Yahoo account.</p>'; return; }
    box.innerHTML = res.teams.map((t) =>
      '<div class="lrow"><div><span class="nm">' + esc(t.name) + '</span>' +
      (t.league_name ? '<span class="tm">' + esc(t.league_name) + '</span>' : '') + '</div>' +
      '<div></div><div class="pts"><button class="fbtn sm" data-yt="' + esc(t.team_key) + '" data-ytn="' + esc(t.name) +
      '" data-ytl="' + esc(t.league_name || '') + '">Import</button></div></div>').join('');
    box.querySelectorAll('[data-yt]').forEach((b) => b.onclick = () => importYahooTeam(b.dataset.yt, b.dataset.ytn, b.dataset.ytl));
  });
}

async function importYahooTeam(teamKey, teamName, leagueName) {
  await guard(async () => {
    toast('Fetching roster from Yahoo…');
    const res = await state.store.yahooRoster(teamKey);
    const matched = [], missing = [];
    for (const yp of res.players || []) {
      const hit = matchYahooPlayer(yp);
      if (hit) matched.push(hit); else missing.push(yp.name + (yp.position ? ' (' + yp.position + ')' : ''));
    }
    const team = await state.store.createTeam({
      name: teamName || 'Yahoo team',
      league: leagueName || 'Yahoo',
      slots: DEFAULT_SLOTS,
    });
    for (const p of matched) await state.store.addToRoster(team.id, p.id);
    state.team = team;
    await loadTeams();
    toast('Imported ' + matched.length + ' players' + (missing.length ? ' — ' + missing.length + ' not on the board' : ''));
    if (missing.length) {
      $('yahoo-teams').insertAdjacentHTML('beforeend',
        '<p class="hint">Not matched to a board player, add them manually if you need them: <b>' +
        missing.map(esc).join('</b>, <b>') + '</b></p>');
    }
  });
}

$('yahoo-connect').onclick = () => guard(async () => {
  const url = await state.store.yahooAuthUrl();
  window.location.href = url;   // Yahoo's consent screen, then back to yahoo-callback
});
$('yahoo-refresh').onclick = () => loadYahooTeams();
$('yahoo-disconnect').onclick = () => guard(async () => {
  await state.store.yahooDisconnect(); toast('Yahoo disconnected'); await renderYahoo();
});

// Surface the result of the OAuth round trip, then clean up the URL.
function handleYahooRedirect() {
  const q = new URLSearchParams(location.search);
  const status = q.get('yahoo');
  if (!status) return;
  const reasons = {
    missing_code_or_state: 'Yahoo did not send back an authorization code.',
    unknown_state: 'That sign-in link was already used. Try connecting again.',
    state_expired: 'The connection request timed out. Try again.',
    secrets_not_configured: 'Yahoo credentials are not configured on the server yet.',
    token_exchange_failed: 'Yahoo rejected the token exchange — check the client ID, secret, and redirect URI.',
  };
  if (status === 'connected') toast('Yahoo account connected');
  else if (status === 'denied') toast('Yahoo connection cancelled', true);
  else toast(reasons[q.get('reason')] || 'Yahoo connection failed', true);
  q.delete('yahoo'); q.delete('reason');
  history.replaceState({}, '', location.pathname + (q.toString() ? '?' + q : ''));
  if (status === 'connected') showPanel('team');
}

// Roster
function renderRoster() {
  const box = $('roster');
  if (!state.team) { box.innerHTML = ''; return; }
  const ps = state.rosterIds.map((id) => state.byId.get(id)).filter(Boolean)
    .sort((a, b) => (a.board_rank ?? 9999) - (b.board_rank ?? 9999));
  const byPos = {};
  ps.forEach((p) => (byPos[p.pos] ||= []).push(p));
  $('roster-count').textContent = ps.length + ' player' + (ps.length === 1 ? '' : 's');
  box.innerHTML = ps.length ? ['QB', 'RB', 'WR', 'TE', 'K', 'DST'].filter((k) => byPos[k]).map((k) =>
    '<div class="rd"><span>' + k + ' · ' + byPos[k].length + '</span></div>' +
    byPos[k].map((p) => '<div class="row rrow"><div class="rk">' + (p.board_rank ?? '—') + '</div><div><span class="nm">' + esc(p.name) + '</span>' +
      posTag(p.pos) + '<span class="tm">' + esc(p.team) + '</span>' + statusTag(p) + '</div>' +
      '<button class="fbtn sm" data-rm="' + p.id + '">Remove</button></div>').join('')
  ).join('') : '<p class="hint">No players yet. Search below, or use the + button on the Big Board.</p>';
  box.querySelectorAll('[data-rm]').forEach((b) => b.onclick = () => guard(async () => {
    await state.store.removeFromRoster(state.team.id, Number(b.dataset.rm)); await loadRoster();
  }));
}
function statusTag(p) {
  if (p.status && p.status !== 'ACT') return '<span class="tag inj">' + p.status + '</span>';
  return '';
}

// Player search
$('ps-q').oninput = () => {
  const q = $('ps-q').value.trim().toLowerCase();
  const box = $('ps-results');
  if (q.length < 2) { box.innerHTML = ''; return; }
  const hits = state.players.filter((p) => !state.rosterIds.includes(p.id) && (p.name.toLowerCase().includes(q) || p.team.toLowerCase() === q)).slice(0, 12);
  box.innerHTML = hits.map((p) => '<div class="row rrow"><div class="rk">' + (p.board_rank ?? '—') + '</div><div><span class="nm">' + esc(p.name) + '</span>' +
    posTag(p.pos) + '<span class="tm">' + esc(p.team) + '</span></div><button class="fbtn sm" data-add="' + p.id + '">Add</button></div>').join('')
    || '<p class="hint">No match. Add them as a custom player below.</p>';
  box.querySelectorAll('[data-add]').forEach((b) => b.onclick = async () => { await addPlayer(Number(b.dataset.add)); $('ps-q').value = ''; box.innerHTML = ''; });
};
$('custom-form').onsubmit = (e) => { e.preventDefault(); guard(async () => {
  const p = await state.store.addCustomPlayer({ name: $('cp-name').value.trim(), pos: $('cp-pos').value, team: $('cp-team').value.trim().toUpperCase() || 'FA' });
  await loadPlayers(); await state.store.addToRoster(state.team.id, p.id); await loadRoster();
  $('custom-form').reset(); toast('Added ' + p.name);
}); };

// ---------------------------------------------------------------------------
// Lineup
// ---------------------------------------------------------------------------
const weekSel = $('week');
weekSel.innerHTML = '<option value="0">Season baseline</option>' + Array.from({ length: SEASON_WEEKS }, (_, i) => '<option value="' + (i + 1) + '">Week ' + (i + 1) + '</option>').join('');
weekSel.onchange = () => { state.week = Number(weekSel.value); state.overrides = {}; renderLineup(); };

// Describes where the numbers on screen came from, so nobody has to guess.
function projSourceLabel(roster, sources) {
  if (state.store.mode === 'local') return 'Projections are the built-in baseline curve (demo mode).';
  const counts = {};
  for (const p of roster) { const s = sources.get(p.id) || 'none'; counts[s] = (counts[s] || 0) + 1; }
  const names = { sleeper: 'Sleeper', manual: 'hand-edited', baseline: 'the fallback curve', none: 'unprojected' };
  const parts = Object.entries(counts).sort((a, b) => b[1] - a[1])
    .map(([s, n]) => n + ' from ' + (names[s] || s));
  return 'Projections: ' + parts.join(', ') + '.';
}

async function renderLineup() {
  const box = $('lineup-out');
  if (!state.team) { box.innerHTML = '<p class="hint">' + (state.session ? 'Create a team first under My Team.' : 'Sign in and create a team to build a lineup.') + '</p>'; return; }
  await guard(async () => {
    const { points: proj, sources } = await state.store.projections(state.week);
    const roster = state.rosterIds.map((id) => state.byId.get(id)).filter(Boolean)
      .map((p) => ({ ...p, points: state.overrides[p.id] ?? proj.get(p.id) ?? 0 }));
    const res = optimizeLineup(roster, state.team.slots, { week: state.week });
    const calls = closeCalls(res);

    const line = (s) => {
      const p = s.player;
      return '<div class="lrow"><div class="slot">' + s.slot + '</div>' +
        (p ? '<div><span class="nm">' + esc(p.name) + '</span>' + posTag(p.pos) + '<span class="tm">' + esc(p.team) + '</span>' + statusTag(p) + '</div>' +
             '<div class="pts"><input type="number" step="0.1" value="' + p.points + '" data-ov="' + p.id + '" title="Override projection for this week"></div>'
           : '<div class="dim">— empty —</div><div class="pts dim">0.0</div>') + '</div>';
    };
    box.innerHTML =
      '<div class="card"><div class="rl">Optimal lineup · ' + (state.week ? 'Week ' + state.week : 'Season baseline') + '</div>' +
      res.starters.map(line).join('') +
      '<div class="lrow total"><div class="slot">TOTAL</div><div></div><div class="pts">' + res.total.toFixed(1) + '</div></div></div>' +
      (calls.length ? '<div class="card"><div class="rl">Close calls (within 2 pts)</div><ul>' + calls.map((c) =>
        '<li><b>' + esc(c.bench.name) + '</b> is only ' + c.diff.toFixed(1) + ' behind <b>' + esc(c.starter.name) + '</b> at ' + c.slot + ' — gut call.</li>').join('') + '</ul></div>' : '') +
      '<div class="card"><div class="rl">Bench · ' + res.bench.length + '</div>' +
      (res.bench.map((p) => '<div class="lrow"><div class="slot dim">BN</div><div><span class="nm">' + esc(p.name) + '</span>' + posTag(p.pos) + '<span class="tm">' + esc(p.team) + '</span>' + statusTag(p) + '</div>' +
        '<div class="pts"><input type="number" step="0.1" value="' + p.points + '" data-ov="' + p.id + '"></div></div>').join('') || '<p class="hint">Empty bench.</p>') + '</div>' +
      (res.excluded.length ? '<div class="card"><div class="rl">Not available</div>' + res.excluded.map((x) =>
        '<div class="lrow"><div class="slot dim">' + x.reason + '</div><div><span class="nm">' + esc(x.player.name) + '</span>' + posTag(x.player.pos) + '</div><div></div></div>').join('') + '</div>' : '') +
      '<p class="hint">' + projSourceLabel(roster, sources) +
      ' Edit any number to see the lineup re-optimize — edits here are for this session only' + (state.profile?.is_admin ? '; use the Projections tab to save them for everyone' : '') + '.</p>';

    box.querySelectorAll('[data-ov]').forEach((i) => i.onchange = () => { state.overrides[Number(i.dataset.ov)] = Number(i.value); renderLineup(); });
  });
}

// ---------------------------------------------------------------------------
// Projections (admin)
// ---------------------------------------------------------------------------
const pjWeek = $('pj-week');
pjWeek.innerHTML = weekSel.innerHTML;
pjWeek.onchange = renderProjections;
$('pj-q').oninput = renderProjections;

function wireSync(id, opts, label) {
  $(id).onclick = () => guard(async () => {
    const btn = $(id), original = btn.textContent;
    btn.disabled = true; btn.textContent = 'Syncing…';
    try {
      const r = await state.store.syncProjections(opts());
      toast('Synced ' + r.written + ' projections' + (r.skipped_manual ? ' (' + r.skipped_manual + ' hand-edited rows left alone)' : ''));
      await renderProjections();
    } finally { btn.disabled = false; btn.textContent = original; }
  });
}
wireSync('pj-sync', () => { const w = Number(pjWeek.value); return w === 0 ? { weeks: [] } : { weeks: [w] }; });
wireSync('pj-sync-all', () => ({ all: true }));

async function renderProjections() {
  if (!state.profile?.is_admin) return;
  await guard(async () => {
    const week = Number(pjWeek.value);
    const { points: proj, sources } = await state.store.projections(week);
    const q = $('pj-q').value.trim().toLowerCase();
    const rows = state.players.filter((p) => !q || p.name.toLowerCase().includes(q) || p.team.toLowerCase() === q || p.pos.toLowerCase() === q).slice(0, 80);
    $('pj-table').innerHTML = '<div class="lrow head"><div>Player</div><div>Status / Bye</div><div class="pts">Pts</div></div>' + rows.map((p) =>
      '<div class="lrow"><div><span class="nm">' + esc(p.name) + '</span>' + posTag(p.pos) + '<span class="tm">' + esc(p.team) + '</span></div>' +
      '<div class="inl"><select data-st="' + p.id + '">' + ['ACT', 'Q', 'D', 'OUT', 'IR', 'SUSP'].map((s) => '<option' + (p.status === s ? ' selected' : '') + '>' + s + '</option>').join('') + '</select>' +
      '<input type="number" min="1" max="18" placeholder="bye" value="' + (p.bye_week ?? '') + '" data-bye="' + p.id + '"></div>' +
      '<div class="pts"><input type="number" step="0.1" value="' + (proj.get(p.id) ?? '') + '" data-pj="' + p.id + '" title="' +
      (sources.get(p.id) === 'manual' ? 'Hand-edited — a Sleeper sync will not overwrite this' : 'From Sleeper') + '"></div></div>').join('');
    $('pj-table').querySelectorAll('[data-pj]').forEach((i) => i.onchange = () => guard(async () => {
      await state.store.setProjection(Number(i.dataset.pj), week, Number(i.value)); toast('Saved');
    }));
    $('pj-table').querySelectorAll('[data-st]').forEach((i) => i.onchange = () => guard(async () => {
      await state.store.updatePlayer(Number(i.dataset.st), { status: i.value }); state.byId.get(Number(i.dataset.st)).status = i.value; toast('Saved');
    }));
    $('pj-table').querySelectorAll('[data-bye]').forEach((i) => i.onchange = () => guard(async () => {
      const v = i.value ? Number(i.value) : null;
      await state.store.updatePlayer(Number(i.dataset.bye), { bye_week: v }); state.byId.get(Number(i.dataset.bye)).bye_week = v; toast('Saved');
    }));
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async function main() {
  initBoard();
  try {
    state.store = await createStore();
  } catch (e) {
    console.error(e); toast('Could not connect to Supabase: ' + e.message, true); return;
  }
  $('mode-banner').style.display = state.store.mode === 'local' ? '' : 'none';
  await guard(loadPlayers);
  await guard(refreshAuth);
  handleYahooRedirect();
  state.store.onAuthChange(() => guard(refreshAuth));
})();

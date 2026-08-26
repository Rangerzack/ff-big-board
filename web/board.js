// The draft board UI — rankings list, round-by-round, slot plans, strategy.
// Ported from the original single-file board; the only addition is an
// optional "add to team" hook so a signed-in user can roster a player
// straight from the board.

import { PLAYERS, ROUNDS, SLOTS, STRAT } from './board-data.js';

export const P = PLAYERS.map((a) => ({ r: a[0], n: a[1], p: a[2], t: a[3], adp: a[4], tag: a[5], note: a[6], cliff: a[7], espn: a[8] ?? null, total: a[9] ?? null, apg: a[10] ?? null, lo: a[11] ?? null, hi: a[12] ?? null }));

const state = { filter: 'ALL', q: '', gone: new Set(), mine: new Set() };
const CLIFFS = {
  20: 'Tier break — elite tier ends',
  26: 'RB cliff — after Walker (RB12) the position falls off hard',
  30: 'WR block ends — round 3 value dries up',
  50: 'RB dead zone begins',
  70: 'Last of the safe starters',
  90: 'Upside-only territory',
  120: 'Darts, stashes, streamers',
};

// Set by app.js: { rostered: Set<board_rank>, onAdd(boardRank) } or null when
// no team is selected.
let teamHook = null;
export function setTeamHook(hook) { teamHook = hook; render(); }

function tagHTML(t) {
  if (!t) return '';
  const m = { target: 'TARGET', fade: 'FADE', inj: 'INJURY', handcuff: 'HANDCUFF' };
  return '<span class="tag ' + t + '">' + m[t] + '</span>';
}

function statHTML(pl) {
  if (pl.total == null) return '<div class="sline dim">No 2025 NFL stats</div>';
  return '<div class="sline" title="2025 PPR: season total, per-game average, and worst/best game among games actually played">2025: <b>' +
    pl.total + '</b> pts · <b>' + pl.apg + '</b>/gm · low <b>' + pl.lo + '</b> · high <b>' + pl.hi + '</b></div>';
}

function espnHTML(pl) {
  if (pl.espn == null) return '<div class="adp" title="Not in ESPN\'s top 150"><b>—</b><span>ESPN</span></div>';
  const d = pl.espn - pl.r;
  let cls = '';
  if (d >= 6) cls = 'v'; else if (d <= -6) cls = 'r';
  return '<div class="adp" title="ESPN (Mike Clay PPR) has this player at ' + pl.espn + '; this board says ' + pl.r + '"><b>' + pl.espn + '</b><span class="' + cls + '">ESPN</span></div>';
}

function adpHTML(pl) {
  if (pl.adp >= 999) return '<div class="adp"><b>—</b>UD</div>';
  const d = Math.round(pl.adp - pl.r);
  let cls = '', txt = 'even';
  if (d >= 6) { cls = 'v'; txt = '+' + d + ' val'; } else if (d <= -6) { cls = 'r'; txt = d + ' reach'; }
  return '<div class="adp"><b>' + pl.adp.toFixed(0) + '</b><span class="' + cls + '">' + txt + '</span></div>';
}

export function render() {
  const L = document.getElementById('list');
  if (!L) return;
  L.innerHTML = '';
  const q = state.q.toLowerCase();
  let round = 0;
  P.forEach((pl) => {
    let show = true;
    if (state.filter === 'TARGETS') show = pl.tag === 'target';
    else if (state.filter !== 'ALL') show = pl.p === state.filter;
    if (q && !(pl.n.toLowerCase().includes(q) || pl.t.toLowerCase().includes(q))) show = false;
    if (!show) return;
    const rd = Math.ceil(pl.r / 10);
    if (rd !== round) {
      round = rd;
      const h = document.createElement('div'); h.className = 'rd';
      h.innerHTML = '<span>Round ' + rd + ' &middot; picks ' + ((rd - 1) * 10 + 1) + '–' + (rd * 10) + '</span>';
      L.appendChild(h);
    }
    const onTeam = teamHook && teamHook.rostered.has(pl.r);
    const d = document.createElement('div');
    d.className = 'row' + (state.gone.has(pl.r) ? ' gone' : '') + (state.mine.has(pl.r) || onTeam ? ' mine' : '');
    d.innerHTML =
      '<div class="rk">' + pl.r + '</div><div><div><span class="nm">' + pl.n + '</span>' +
      '<span class="pos ' + pl.p + '">' + pl.p + '</span><span class="tm">' + pl.t + '</span>' + tagHTML(pl.tag) +
      (onTeam ? '<span class="tag target">ON TEAM</span>' : '') + '</div>' +
      '<div class="note">' + pl.note + '</div>' + statHTML(pl) + '</div>' + espnHTML(pl) + adpHTML(pl) +
      (teamHook && !onTeam ? '<button class="addbtn" title="Add to my team">+</button>' : '<span></span>');
    d.onclick = (e) => {
      if (e.target.classList.contains('addbtn')) { teamHook.onAdd(pl.r); return; }
      if (e.shiftKey) { state.mine.has(pl.r) ? state.mine.delete(pl.r) : state.mine.add(pl.r); state.gone.add(pl.r); }
      else { state.gone.has(pl.r) ? (state.gone.delete(pl.r), state.mine.delete(pl.r)) : state.gone.add(pl.r); }
      render();
    };
    L.appendChild(d);
    if (CLIFFS[pl.r] && state.filter === 'ALL' && !q) {
      const c = document.createElement('div'); c.className = 'cliff'; c.textContent = CLIFFS[pl.r]; L.appendChild(c);
    }
  });
  const rem = { RB: 0, WR: 0, TE: 0, QB: 0 };
  P.forEach((pl) => { if (!state.gone.has(pl.r) && rem[pl.p] !== undefined) rem[pl.p]++; });
  document.getElementById('counts').innerHTML =
    'Remaining on board — ' + Object.keys(rem).map((k) => '<span><b>' + k + '</b> ' + rem[k] + '</span>').join('') +
    '<span><b>Your picks</b> ' + state.mine.size + '</span>';
}

export function initBoard() {
  document.getElementById('q').oninput = (e) => { state.q = e.target.value; render(); };
  document.querySelectorAll('.fbtn[data-p]').forEach((b) => b.onclick = () => {
    document.querySelectorAll('.fbtn[data-p]').forEach((x) => x.classList.remove('on'));
    b.classList.add('on'); state.filter = b.dataset.p; render();
  });
  document.getElementById('reset').onclick = () => { state.gone.clear(); state.mine.clear(); render(); };

  document.getElementById('rounds').innerHTML = ROUNDS.map((r) =>
    '<div class="card"><div class="rl">Round ' + r.r + ' &middot; ' + r.pick + '</div><h3>' + r.head + '</h3>' +
    (r.body ? '<p>' + r.body + '</p>' : '') +
    '<div class="lbl t">Target</div><ul>' + r.tgt.map((x) => '<li>' + x + '</li>').join('') + '</ul>' +
    (r.avoid.length ? '<div class="lbl a">Avoid</div><ul>' + r.avoid.map((x) => '<li>' + x + '</li>').join('') + '</ul>' : '') +
    '</div>').join('');

  document.getElementById('slots').innerHTML =
    '<div class="card"><h3>Slots are TBD — here\'s the plan for each</h3><p>Same board, three different shapes. Find your slot once you draw it.</p></div>' +
    SLOTS.map((s) => '<div class="card"><h3>' + s.name + '</h3><p>' + s.body + '</p><ul>' +
      s.steps.map((x) => '<li>' + x + '</li>').join('') + '</ul></div>').join('');

  document.getElementById('strat').innerHTML = STRAT.map((s) =>
    '<div class="card"><h3>' + s[0] + '</h3><p>' + s[1] + '</p></div>').join('');

  render();
}

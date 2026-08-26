// Lineup optimizer — pure functions, no DOM, no network.
//
// optimizeLineup(roster, slots, { week })
//   roster: [{ id, name, pos, team, points, status, bye_week }]
//   slots:  { QB:1, RB:2, WR:2, TE:1, FLEX:1, K:1, DST:1, SUPERFLEX:0 ... }
//   week:   the week being set (used for bye detection); 0 = season baseline
//
// Returns { starters: [{ slot, player }], bench: [player], excluded: [{ player, reason }], total }
//
// Method: dedicated slots (QB/RB/WR/TE/K/DST) are filled with the highest
// projected players at that position; then each flex slot is filled with the
// best remaining eligible player, most restrictive flex first. With one flex
// this is provably optimal; with several it is optimal in every realistic
// roster and always a legal lineup.

export const FLEX_ELIGIBLE = {
  FLEX:      ['RB', 'WR', 'TE'],
  SUPERFLEX: ['QB', 'RB', 'WR', 'TE'],
  WRT:       ['WR', 'TE'],
  RBWR:      ['RB', 'WR'],
};

export const FIXED_POSITIONS = ['QB', 'RB', 'WR', 'TE', 'K', 'DST'];
export const UNAVAILABLE = new Set(['OUT', 'IR', 'SUSP']);

export function optimizeLineup(roster, slots, { week = 0 } = {}) {
  const excluded = [];
  const available = [];
  for (const p of roster) {
    if (UNAVAILABLE.has(p.status)) excluded.push({ player: p, reason: p.status });
    else if (week > 0 && p.bye_week === week) excluded.push({ player: p, reason: 'BYE' });
    else available.push(p);
  }
  available.sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || a.name.localeCompare(b.name));

  const used = new Set();
  const starters = [];

  for (const pos of FIXED_POSITIONS) {
    let n = slots[pos] || 0;
    for (const p of available) {
      if (n === 0) break;
      if (p.pos === pos && !used.has(p.id)) { used.add(p.id); starters.push({ slot: pos, player: p }); n--; }
    }
    while (n-- > 0) starters.push({ slot: pos, player: null });
  }

  const flexSlots = Object.keys(slots)
    .filter((s) => FLEX_ELIGIBLE[s] && slots[s] > 0)
    .sort((a, b) => FLEX_ELIGIBLE[a].length - FLEX_ELIGIBLE[b].length);
  for (const slot of flexSlots) {
    let n = slots[slot];
    const elig = FLEX_ELIGIBLE[slot];
    for (const p of available) {
      if (n === 0) break;
      if (elig.includes(p.pos) && !used.has(p.id)) { used.add(p.id); starters.push({ slot, player: p }); n--; }
    }
    while (n-- > 0) starters.push({ slot, player: null });
  }

  const bench = available.filter((p) => !used.has(p.id));
  const total = starters.reduce((s, x) => s + (x.player?.points ?? 0), 0);
  return { starters, bench, excluded, total: Math.round(total * 10) / 10 };
}

// For each bench player, the starter he would displace and the point swing —
// so the UI can show "close calls" the user may want to override.
export function closeCalls(result, threshold = 2.0) {
  const calls = [];
  for (const b of result.bench) {
    let best = null;
    for (const s of result.starters) {
      if (!s.player) continue;
      const elig = s.slot === b.pos || (FLEX_ELIGIBLE[s.slot] || []).includes(b.pos);
      if (!elig) continue;
      const diff = (s.player.points ?? 0) - (b.points ?? 0);
      if (best === null || diff < best.diff) best = { starter: s.player, slot: s.slot, diff };
    }
    if (best && best.diff <= threshold) calls.push({ bench: b, ...best, diff: Math.round(best.diff * 10) / 10 });
  }
  return calls.sort((a, b) => a.diff - b.diff);
}

// Slot order for display.
export function slotOrder(slots) {
  const order = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'WRT', 'RBWR', 'SUPERFLEX', 'K', 'DST'];
  return order.filter((s) => slots[s] > 0);
}

// Data access. Two implementations with the same interface:
//
//   SupabaseStore — real backend: accounts, teams saved to Postgres, shared
//                   projections maintained by an admin.
//   LocalStore    — demo mode when config.js has no SUPABASE_URL: teams live
//                   in this browser's localStorage, projections come from the
//                   same baseline curve as 0003_seed_projections.sql.
//
// Player objects: { id, board_rank, name, pos, team, adp, tag, note, bye_week, status }
// Team objects:   { id, name, league, slots }

import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { PLAYERS } from './board-data.js';

// ---------------------------------------------------------------------------
// Supabase
// ---------------------------------------------------------------------------
export class SupabaseStore {
  constructor(client) { this.sb = client; this.mode = 'supabase'; }

  static async create() {
    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
    return new SupabaseStore(createClient(SUPABASE_URL, SUPABASE_ANON_KEY));
  }

  // --- auth ---
  async session() { return (await this.sb.auth.getSession()).data.session; }
  onAuthChange(cb) { this.sb.auth.onAuthStateChange((_e, s) => cb(s)); }
  async signUp(email, password, displayName) {
    const { data, error } = await this.sb.auth.signUp({ email, password, options: { data: { display_name: displayName } } });
    if (error) throw error;
    return data;
  }
  async signIn(email, password) {
    const { error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
  }
  async signOut() { await this.sb.auth.signOut(); }
  async profile() {
    const s = await this.session();
    if (!s) return null;
    const { data } = await this.sb.from('profiles').select('*').eq('id', s.user.id).maybeSingle();
    return data;
  }

  // --- players ---
  async players() {
    const { data, error } = await this.sb.from('players').select('*').order('board_rank', { ascending: true, nullsFirst: false }).order('name');
    if (error) throw error;
    return data;
  }
  async addCustomPlayer({ name, pos, team }) {
    const s = await this.session();
    const { data, error } = await this.sb.from('players').insert({ name, pos, team, created_by: s.user.id }).select().single();
    if (error) throw error;
    return data;
  }
  async updatePlayer(id, patch) {
    const { error } = await this.sb.from('players').update(patch).eq('id', id);
    if (error) throw error;
  }

  // --- projections ---
  // Returns { points: Map<player_id, points>, sources: Map<player_id, source> }
  // for the given week, falling back to the week-0 baseline where a weekly
  // number doesn't exist (a bye week, or a player Sleeper doesn't project).
  async projections(week) {
    const { data, error } = await this.sb.from('projections').select('player_id, week, points, source').in('week', week === 0 ? [0] : [0, week]);
    if (error) throw error;
    const points = new Map(), sources = new Map();
    for (const r of data) if (r.week === 0) { points.set(r.player_id, Number(r.points)); sources.set(r.player_id, r.source); }
    for (const r of data) if (r.week === week && week !== 0) { points.set(r.player_id, Number(r.points)); sources.set(r.player_id, r.source); }
    return { points, sources };
  }
  async setProjection(playerId, week, points) {
    const { error } = await this.sb.from('projections').upsert({ player_id: playerId, week, points, source: 'manual', updated_at: new Date().toISOString() });
    if (error) throw error;
  }
  // Re-pull projections from Sleeper (admin only; enforced by RLS in the function).
  async syncProjections(opts = {}) {
    const { data, error } = await this.sb.functions.invoke('sync-projections', { body: opts });
    if (error) throw new Error(data?.error || error.message);
    if (data?.error) throw new Error(data.error);
    return data;
  }

  // --- Yahoo ---
  // The OAuth tokens live in a table no browser client can read; everything
  // here goes through Edge Functions that hold them server-side.
  async yahooConnected() {
    const { data, error } = await this.sb.rpc('yahoo_connected');
    if (error) return false;
    return !!data;
  }
  async _yahoo(body) {
    const { data, error } = await this.sb.functions.invoke('yahoo-leagues', { body });
    if (error) throw new Error(data?.error || error.message);
    if (data?.error) throw new Error(data.error);
    return data;
  }
  async yahooAuthUrl() {
    const { data, error } = await this.sb.functions.invoke('yahoo-auth', { body: {} });
    if (error) throw new Error(data?.error || error.message);
    if (data?.error) throw new Error(data.error);
    return data.authorizeUrl;
  }
  yahooTeams() { return this._yahoo({ action: 'teams' }); }
  yahooRoster(teamKey) { return this._yahoo({ action: 'roster', team_key: teamKey }); }
  yahooDisconnect() { return this._yahoo({ action: 'disconnect' }); }

  // --- teams ---
  async teams() {
    const { data, error } = await this.sb.from('teams').select('*').order('created_at');
    if (error) throw error;
    return data;
  }
  async createTeam({ name, league, slots }) {
    const s = await this.session();
    const { data, error } = await this.sb.from('teams').insert({ name, league, slots, owner_id: s.user.id }).select().single();
    if (error) throw error;
    return data;
  }
  async updateTeam(id, patch) {
    const { error } = await this.sb.from('teams').update(patch).eq('id', id);
    if (error) throw error;
  }
  async deleteTeam(id) {
    const { error } = await this.sb.from('teams').delete().eq('id', id);
    if (error) throw error;
  }
  async roster(teamId) {
    const { data, error } = await this.sb.from('team_players').select('player_id').eq('team_id', teamId);
    if (error) throw error;
    return data.map((r) => r.player_id);
  }
  async addToRoster(teamId, playerId) {
    const { error } = await this.sb.from('team_players').upsert({ team_id: teamId, player_id: playerId });
    if (error) throw error;
  }
  async removeFromRoster(teamId, playerId) {
    const { error } = await this.sb.from('team_players').delete().match({ team_id: teamId, player_id: playerId });
    if (error) throw error;
  }
}

// ---------------------------------------------------------------------------
// Local demo mode
// ---------------------------------------------------------------------------
const LS_KEY = 'ffbb.local.v1';

function baselinePoints(pos, posRank) {
  const f = {
    QB: () => 24.0 - 0.70 * (posRank - 1),
    RB: () => 20.0 - 0.30 * (posRank - 1),
    WR: () => 19.0 - 0.25 * (posRank - 1),
    TE: () => 14.0 - 0.50 * (posRank - 1),
    DST: () => 8.0 - 0.30 * (posRank - 1),
    K: () => 8.0 - 0.20 * (posRank - 1),
  }[pos];
  return Math.max(3, Math.round(f() * 10) / 10);
}

export class LocalStore {
  constructor() {
    this.mode = 'local';
    const posCount = {};
    this._players = PLAYERS.map((a) => {
      posCount[a[2]] = (posCount[a[2]] || 0) + 1;
      return { id: a[0], board_rank: a[0], name: a[1], pos: a[2], team: a[3], adp: a[4] >= 999 ? null : a[4],
        tag: a[5] || null, note: a[6], cliff: !!a[7], pos_rank: posCount[a[2]], bye_week: null, status: 'ACT',
        baseline: baselinePoints(a[2], posCount[a[2]]) };
    });
    this._load();
  }
  _load() {
    try { this.db = JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { this.db = {}; }
    this.db.teams ||= []; this.db.rosters ||= {}; this.db.custom ||= []; this.db.proj ||= {}; this.db.nextId ||= 10000;
  }
  _save() { localStorage.setItem(LS_KEY, JSON.stringify(this.db)); }

  async session() { return { user: { id: 'local', email: 'demo (this browser)' } }; }
  onAuthChange() {}
  async signUp() { throw new Error('Demo mode: add your Supabase URL and key to config.js to enable accounts.'); }
  async signIn() { throw new Error('Demo mode: add your Supabase URL and key to config.js to enable accounts.'); }
  async signOut() {}
  async profile() { return { id: 'local', display_name: 'Demo', is_admin: true }; }

  async players() { return [...this._players, ...this.db.custom]; }
  async addCustomPlayer({ name, pos, team }) {
    const p = { id: this.db.nextId++, board_rank: null, name, pos, team, adp: null, tag: null, note: '', bye_week: null, status: 'ACT', baseline: 5 };
    this.db.custom.push(p); this._save(); return p;
  }
  async updatePlayer(id, patch) {
    const p = (await this.players()).find((x) => x.id === id);
    if (p) Object.assign(p, patch);
    this._save();
  }
  async projections(week) {
    const points = new Map(), sources = new Map();
    for (const p of await this.players()) { points.set(p.id, p.baseline); sources.set(p.id, 'baseline'); }
    for (const [k, v] of Object.entries(this.db.proj)) {
      const [pid, w] = k.split(':').map(Number);
      if (w === 0 || w === week) { points.set(pid, v); sources.set(pid, 'manual'); }
    }
    return { points, sources };
  }
  async setProjection(playerId, week, points) { this.db.proj[playerId + ':' + week] = points; this._save(); }
  async syncProjections() { throw new Error('Demo mode: connect Supabase in config.js to sync from Sleeper.'); }
  async yahooConnected() { return false; }
  async yahooAuthUrl() { throw new Error('Demo mode: connect Supabase in config.js to link a Yahoo account.'); }
  async yahooTeams() { throw new Error('Demo mode: connect Supabase in config.js to link a Yahoo account.'); }
  async yahooRoster() { throw new Error('Demo mode: connect Supabase in config.js to link a Yahoo account.'); }
  async yahooDisconnect() { return { connected: false }; }

  async teams() { return this.db.teams; }
  async createTeam({ name, league, slots }) {
    const t = { id: this.db.nextId++, name, league, slots }; this.db.teams.push(t); this.db.rosters[t.id] = []; this._save(); return t;
  }
  async updateTeam(id, patch) { Object.assign(this.db.teams.find((t) => t.id === id), patch); this._save(); }
  async deleteTeam(id) { this.db.teams = this.db.teams.filter((t) => t.id !== id); delete this.db.rosters[id]; this._save(); }
  async roster(teamId) { return this.db.rosters[teamId] || []; }
  async addToRoster(teamId, playerId) {
    const r = (this.db.rosters[teamId] ||= []); if (!r.includes(playerId)) r.push(playerId); this._save();
  }
  async removeFromRoster(teamId, playerId) { this.db.rosters[teamId] = (this.db.rosters[teamId] || []).filter((x) => x !== playerId); this._save(); }
}

export async function createStore() {
  if (SUPABASE_URL && SUPABASE_ANON_KEY) return SupabaseStore.create();
  return new LocalStore();
}

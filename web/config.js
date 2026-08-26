// ---------------------------------------------------------------------------
// Connection settings
// ---------------------------------------------------------------------------
// Get both values from: Supabase dashboard -> Project Settings -> API.
// The anon/publishable key is designed to ship in frontend code: every table
// is protected by the row-level security policies in
// supabase/migrations/0001_schema.sql (users can only touch their own teams).
//
// Leave SUPABASE_URL empty to run in local demo mode: the board works, and
// "My Team" / "Lineup" save to this browser's localStorage instead of an
// account. Handy for trying it out before the backend exists.
export const SUPABASE_URL = 'https://kkynrkuupllndfvmjnkl.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_X6F7A8xD6ibhzOSD-u4w5A_BpfqZVEj';

// ---------------------------------------------------------------------------
// League defaults
// ---------------------------------------------------------------------------
export const DEFAULT_SLOTS = { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, K: 1, DST: 1 };

// Lineup presets offered when creating a team.
export const SLOT_PRESETS = {
  'Standard (1 FLEX)':        { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, K: 1, DST: 1 },
  '3 WR + FLEX':              { QB: 1, RB: 2, WR: 3, TE: 1, FLEX: 1, K: 1, DST: 1 },
  '2 FLEX':                   { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 2, K: 1, DST: 1 },
  'Superflex':                { QB: 1, RB: 2, WR: 2, TE: 1, FLEX: 1, SUPERFLEX: 1, K: 1, DST: 1 },
  'No K / DST':               { QB: 1, RB: 2, WR: 3, TE: 1, FLEX: 1 },
};

// Number of weeks in the regular season (for the week selector).
export const SEASON_WEEKS = 18;

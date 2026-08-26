-- Baseline projections (week 0 = expected PPR points per game).
--
-- The draft board only carries ranks and ADP, not point projections, so this
-- derives a placeholder baseline from each player's rank within his position.
-- It is deliberately simple — a straight line per position, floored at 3 —
-- and exists so the lineup optimizer has something to work with on day one.
-- Replace these numbers with real projections as the season goes (an admin
-- can edit them in the app under "Projections", or re-run this with better
-- curves). Weekly rows (week 1-18) override the baseline for that week.
--
-- Safe to re-run: only overwrites rows whose source is still 'baseline'.

begin;

insert into projections (player_id, week, points, source)
select
  id,
  0,
  greatest(3.0, round((
    case pos
      when 'QB'  then 24.0 - 0.70 * (pos_rank - 1)
      when 'RB'  then 20.0 - 0.30 * (pos_rank - 1)
      when 'WR'  then 19.0 - 0.25 * (pos_rank - 1)
      when 'TE'  then 14.0 - 0.50 * (pos_rank - 1)
      when 'DST' then  8.0 - 0.30 * (pos_rank - 1)
      when 'K'   then  8.0 - 0.20 * (coalesce(pos_rank, 1) - 1)
    end)::numeric, 1)),
  'baseline'
from players
where board_rank is not null
on conflict (player_id, week) do update
  set points = excluded.points, updated_at = now()
  where projections.source = 'baseline';

commit;

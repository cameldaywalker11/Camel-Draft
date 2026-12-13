/*
 * profile.service.js
 * What other players may see about a player (shown before a game starts and when searching by player ID),
 * and a player's own match history.
 *
 * A public profile has: name ("First L."), player ID, picture, division, rank in that division, trophies,
 * and the results of the last 5 matches. No phone number, email or money details are ever included.
 */
const db = require('../config/db');
const { publicPlayer } = require('../utils/validate');
const { queryRanking } = require('./match.service');

const RESULT_SQL = `
  case when m.winner_phone is null then 'D' when m.winner_phone = $1 then 'W' else 'L' end`;

/** The last matches of a player, newest first. */
async function recentMatches(phone, limit = 5, offset = 0) {
  const { rows } = await db.query(
    `select m.id, m.mode, m.division, m.end_reason, m.end_text, m.move_count, m.ended_at, ${RESULT_SQL} as result,
            o.first_name, o.last_name, o.player_id, o.profile_picture_url, o.division as opp_division
       from matches m
       join players o on o.phone_number = case when m.blue_phone = $1 then m.yellow_phone else m.blue_phone end
      where $1 in (m.blue_phone, m.yellow_phone)
      order by m.ended_at desc, m.id desc
      limit $2 offset $3`, [phone, limit, offset]);
  return rows.map(r => ({
    id: Number(r.id), result: r.result, mode: r.mode, division: r.division, endReason: r.end_reason, endText: r.end_text,
    moves: r.move_count, endedAt: r.ended_at,
    opponent: { name: publicPlayer({ first_name: r.first_name, last_name: r.last_name, player_id: r.player_id, profile_picture_url: r.profile_picture_url }).name,
                playerId: r.player_id, profilePictureUrl: r.profile_picture_url }
  }));
}

/** The public profile of one player. */
async function profileOf(phone, opts = {}) {
  const { rows: [p] } = await db.query('select * from players where phone_number = $1', [phone]);
  if (!p) return null;
  const ranking = await queryRanking(db, p.division);
  const mine = ranking.find(r => r.phone === phone);
  // A system player plays in every division: show it in the division it is playing in now.
  const shown = p.is_system && opts.division ? opts.division : p.division;
  let rankTotal = ranking.length;
  if (p.is_system && shown !== p.division) rankTotal = ranking.length + (await queryRanking(db, shown)).length;
  const { rows: [t] } = await db.query(
    `select count(*)::int as total, (count(*) filter (where medal_key is not null and trophy_name like '%Medal%'))::int as medals
       from trophies where phone_number = $1`, [phone]);
  const { rows: latest } = await db.query('select trophy_name from trophies where phone_number = $1 order by awarded_at desc, id desc limit 3', [phone]);
  const recent = await recentMatches(phone, 5);
  const { rows: [tot] } = await db.query(
    `select count(*)::int as played, (count(*) filter (where winner_phone = $1))::int as wins
       from matches where $1 in (blue_phone, yellow_phone)`, [phone]);
  return {
    ...publicPlayer({ ...p, division: shown }),
    rank: mine ? Number(mine.rank) : null, rankTotal,
    trophies: { total: t.total, medals: t.medals, zone: p.zone_trophies, latest: latest.map(x => x.trophy_name) },
    allTime: { played: tot.played, wins: tot.wins },
    recent: recent.map(r => ({ result: r.result, opponentName: r.opponent.name, mode: r.mode, endedAt: r.endedAt }))
  };
}

/** A player's own history, newest first, with totals. */
async function history(phone, page = 1, limit = 20) {
  const safeLimit = Math.min(50, Math.max(1, limit | 0 || 20)), safePage = Math.max(1, page | 0 || 1);
  const rows = await recentMatches(phone, safeLimit + 1, (safePage - 1) * safeLimit);
  const { rows: [tot] } = await db.query(
    `select count(*)::int as played,
            (count(*) filter (where winner_phone = $1))::int as wins,
            (count(*) filter (where winner_phone is null))::int as draws
       from matches where $1 in (blue_phone, yellow_phone)`, [phone]);
  return {
    matches: rows.slice(0, safeLimit), page: safePage, hasMore: rows.length > safeLimit,
    totals: { played: tot.played, wins: tot.wins, draws: tot.draws, losses: tot.played - tot.wins - tot.draws }
  };
}

module.exports = { profileOf, recentMatches, history };

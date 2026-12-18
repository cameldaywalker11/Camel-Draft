/*
 * event.service.js
 * Paid events. The main one is the SUNDAY SPECIAL (every Sunday 12:00 Ghana time).
 *
 *   1. A player registers before the start and pays the entry fee from the wallet (a 'stake' transaction).
 *   2. At the start time the players are split into ZONES of 16 (160 players = 10 zones). If fewer than
 *      EVENT_MIN_PLAYERS registered, the event is cancelled and every fee is refunded.
 *   3. Every zone is a knockout: round of 16, quarter-final, semi-final, final. The winner of a zone gets the zone
 *      prize and a zone trophy.
 *   4. The zone winners then play a knockout. Gold, silver and bronze are paid from it.
 *
 * Matches start by themselves: when both players of a match are known, the match becomes READY and both are told.
 * They open the match page ("join"), and when both are there the game starts (3, 2, 1, then the usual rules).
 * A player who has not come within EVENT_WAIT_MINUTES loses the match. A match that ends level (no capture for
 * 50 moves and the same number of pieces) is replayed with the colours swapped, then decided by a coin toss.
 *
 * Everything that changes an event runs inside one database transaction with a lock on that event, so two
 * things happening at the same moment cannot confuse it. Money uses fixed references, so nothing is paid twice.
 */
const crypto = require('crypto');
const db = require('../config/db');
const AppError = require('../utils/appError');
const { eventDefaults, waitMs, maxReplays, engineFill, engineSimMs } = require('../config/events');
const R = require('../game/rules');
const E = require('../game/botEngine');
const bots = require('../game/bots');
const { buildKnockout, zoneSizes } = require('./bracket');
const { publicPlayer } = require('../utils/validate');

const gm = () => require('../game/gameManager');                   // loaded when needed (the game manager also needs this file)
const lock = (client, eventId) => client.query('select pg_advisory_xact_lock(7002, $1::int)', [eventId]);
const shuffle = list => { const a = [...list]; for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const dateText = ev => new Date(ev.starts_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const money = n => Number(n);

/** The first Sunday at `hour`:00 (Ghana time = UTC) after `now`. */
function nextSunday(now, hour) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour));
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
  if (d <= now) d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

/** Adds a successful transaction only if its reference is new. Returns true if it was added. */
async function insertTx(client, { phone, type, amount, reference, description }) {
  const r = await client.query(
    `insert into transactions (phone_number, type, status, amount, reference, description, provider)
     select $1::text, $2::text, 'success', $3::numeric, $4::text, $5::text, 'camel_draft'
      where not exists (select 1 from transactions where reference = $4::text)`,
    [phone, type, amount, reference, description]);
  return r.rowCount === 1;
}

const isEnginePhone = async (client, phone) => !!phone && (await client.query('select is_engine from players where phone_number = $1', [phone])).rows[0]?.is_engine === true;

async function payPrize(client, { phone, amount, ref, description, trophyName }) {
  if (await isEnginePhone(client, phone)) return false;              // prize money won by a Camel Engine is not paid to anybody: it stays with the house
  if (amount > 0) await insertTx(client, { phone, type: 'payout', amount, reference: ref, description });
  await client.query(
    `insert into trophies (phone_number, trophy_name, amount, medal_key) values ($1, $2, $3, $4)
     on conflict (medal_key) where medal_key is not null do nothing`, [phone, trophyName, amount, ref]);
  return true;
}

async function namesFor(runner, phones) {
  const list = [...new Set(phones.filter(Boolean))];
  if (!list.length) return new Map();
  const { rows } = await runner.query('select * from players where phone_number = any($1::text[])', [list]);
  return new Map(rows.map(r => [r.phone_number, { ...publicPlayer(r), phone: r.phone_number }]));
}

// ---------------------------------------------------------------------------------------------
// Making events
// ---------------------------------------------------------------------------------------------
/** Creates the next Sunday Special if it does not exist yet. */
async function ensureSundayEvent(now = new Date()) {
  const d = eventDefaults();
  const startsAt = nextSunday(now, d.startHour);
  await db.query(
    `insert into events (kind, title, starts_at, fee, zone_size, zone_prize, prize_gold, prize_silver, prize_bronze, min_players)
     values ('sunday_special', 'Sunday Special', $1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (starts_at) where kind = 'sunday_special' do nothing`,
    [startsAt, d.fee, d.zoneSize, d.zonePrize, d.gold, d.silver, d.bronze, d.minPlayers]);
}

/** A change in .env reaches the next open Sunday Special. The fee only changes while nobody has paid yet. */
async function syncOpenEvents() {
  const d = eventDefaults();
  await db.query(
    `update events set zone_size = $1, zone_prize = $2, prize_gold = $3, prize_silver = $4, prize_bronze = $5, min_players = $6
      where status = 'open' and kind = 'sunday_special'`, [d.zoneSize, d.zonePrize, d.gold, d.silver, d.bronze, d.minPlayers]);
  await db.query(
    `update events set fee = $1 where status = 'open' and kind = 'sunday_special'
        and not exists (select 1 from event_entries e where e.event_id = events.id)`, [d.fee]);
}

/** A one-off event (used by  npm run event:create). */
async function createCustomEvent({ title, startsAt, fee, zoneSize, zonePrize, gold, silver, bronze, minPlayers }) {
  const d = eventDefaults();
  const { rows: [ev] } = await db.query(
    `insert into events (kind, title, starts_at, fee, zone_size, zone_prize, prize_gold, prize_silver, prize_bronze, min_players)
     values ('custom', $1, $2, $3, $4, $5, $6, $7, $8, $9) returning *`,
    [title, startsAt, fee ?? d.fee, zoneSize ?? d.zoneSize, zonePrize ?? d.zonePrize, gold ?? d.gold, silver ?? d.silver, bronze ?? d.bronze, minPlayers ?? d.minPlayers]);
  return ev;
}

// ---------------------------------------------------------------------------------------------
// Registering
// ---------------------------------------------------------------------------------------------
async function register(phone, eventId, { engineOk = false } = {}) {
  if (engineFill() && !engineOk) throw new AppError('Please read and accept the Camel Engine notice before you register.', 400);
  return db.withTransaction(async client => {
    await lock(client, eventId);
    const { rows: [ev] } = await client.query('select * from events where id = $1 for update', [eventId]);
    if (!ev) throw new AppError('Event not found.', 404);
    if (ev.status !== 'open' || new Date(ev.starts_at) <= new Date()) throw new AppError('Registration for this event is closed.', 409);
    const have = await client.query('select 1 from event_entries where event_id = $1 and phone_number = $2', [eventId, phone]);
    if (have.rowCount) throw new AppError('You are already registered.', 409);
    const fee = money(ev.fee);
    if (fee > 0) {
      try {
        await insertTx(client, { phone, type: 'stake', amount: fee, reference: `event-${eventId}-${phone}`, description: `${ev.title} entry (${dateText(ev)})` });
      } catch (err) {
        if (err.code === '23514') throw new AppError('You do not have enough balance. Add money to your wallet first.', 402);
        throw err;
      }
    }
    await client.query('insert into event_entries (event_id, phone_number, fee_paid, engine_ok_at) values ($1, $2, $3, $4)', [eventId, phone, fee, engineFill() ? new Date() : null]);
    return { eventId, feePaid: fee };
  });
}

/** How big the bracket becomes: 16 places at least (one zone), then 32, 64, 128 ... always a full power of two. */
function bracketTarget(humans, zoneSize) {
  let t = 2; while (t < Math.max(zoneSize, 2)) t *= 2;
  while (t < humans) t *= 2;
  return t;
}

/** Leaves the event before it starts and gets the fee back. */
async function unregister(phone, eventId) {
  return db.withTransaction(async client => {
    await lock(client, eventId);
    const { rows: [ev] } = await client.query('select * from events where id = $1 for update', [eventId]);
    if (!ev) throw new AppError('Event not found.', 404);
    if (ev.status !== 'open' || new Date(ev.starts_at) <= new Date()) throw new AppError('The event has started, so you cannot leave it.', 409);
    const { rows: [entry] } = await client.query('delete from event_entries where event_id = $1 and phone_number = $2 returning fee_paid', [eventId, phone]);
    if (!entry) throw new AppError('You are not registered.', 404);
    const fee = money(entry.fee_paid);
    if (fee > 0) await insertTx(client, { phone, type: 'refund', amount: fee, reference: `refund-event-${eventId}-${phone}`, description: `${ev.title} entry refunded` });
    return { eventId, refunded: fee };
  });
}

// ---------------------------------------------------------------------------------------------
// Running an event
// ---------------------------------------------------------------------------------------------
const newCtx = () => ({ ready: new Set(), done: [], cancelled: [], started: [] });

async function insertMatches(client, ev, stage, zone, list) {
  const ids = {};
  for (const m of list) {
    const st = m.bronze ? 'bronze' : stage;
    const { rows: [row] } = await client.query(
      `insert into event_matches (event_id, stage, zone, round, slot, round_label, a_phone, b_phone, a_set, b_set)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning id`,
      [ev.id, st, zone, m.round, m.slot, m.label, m.a, m.b, m.aSet, m.bSet]);
    ids[m.key] = row.id;
  }
  for (const m of list) {
    await client.query(
      `update event_matches set win_next_id = $2, win_next_side = $3, lose_next_id = $4, lose_next_side = $5 where id = $1`,
      [ids[m.key], m.winNext ? ids[m.winNext.key] : null, m.winNext ? m.winNext.side : null,
       m.loseNext ? ids[m.loseNext.key] : null, m.loseNext ? m.loseNext.side : null]);
  }
}

async function setSlot(client, matchId, side, phone) {
  await client.query(`update event_matches set ${side}_phone = $2, ${side}_set = true where id = $1`, [matchId, phone]);
}

async function completeMatch(client, m, winner, loser, note, ctx) {
  await client.query(
    `update event_matches set status = 'done', winner_phone = $2, loser_phone = $3, ended_note = $4, finished_at = now() where id = $1`,
    [m.id, winner, loser, note]);
  if (m.win_next_id) await setSlot(client, m.win_next_id, m.win_next_side, winner);
  if (m.lose_next_id) await setSlot(client, m.lose_next_id, m.lose_next_side, loser);
  if (m.stage === 'zone' && !m.win_next_id && winner) {
    const { rows: [ev] } = await client.query('select * from events where id = $1', [m.event_id]);
    const single = ev.number_of_zones === 1;                         // one zone only: the champion gets gold, not a zone prize as well
    const paid = await payPrize(client, {
      phone: winner, amount: single ? 0 : money(ev.zone_prize), ref: `event-${ev.id}-zone-${m.zone}`,
      description: `${ev.title} zone ${m.zone} winner (${dateText(ev)})`, trophyName: `${ev.title} ${dateText(ev)} – Zone ${m.zone} Winner`
    });
    if (paid) await client.query('update players set zone_trophies = zone_trophies + 1 where phone_number = $1', [winner]);
    await client.query('update event_entries set result = $3 where event_id = $1 and phone_number = $2', [ev.id, winner, `Zone ${m.zone} winner`]);
  }
  if (note !== 'bye' && note !== 'empty') ctx.done.push({ match: m, winner, loser, note });
}

/** A match whose two places are known: ready to play, or a bye (only one player), or empty. */
async function advance(client, m, ctx) {
  if (m.a_phone && m.b_phone) {
    await client.query(`update event_matches set status = 'ready', ready_at = now(), deadline_at = now() + ($2 || ' milliseconds')::interval where id = $1`, [m.id, String(waitMs())]);
    ctx.ready.add(m.id);
  } else if (m.a_phone || m.b_phone) {
    await completeMatch(client, m, m.a_phone || m.b_phone, null, 'bye', ctx);
  } else {
    await completeMatch(client, m, null, null, 'empty', ctx);
  }
}

/** Keeps going until nothing is waiting to be decided: byes, zone winners, the final stage, the end. */
async function settle(client, eventId, ctx) {
  for (let guard = 0; guard < 500; guard++) {
    const { rows: pending } = await client.query(
      `select * from event_matches where event_id = $1 and status = 'pending' and a_set and b_set order by id limit 50`, [eventId]);
    if (pending.length) { for (const m of pending) await advance(client, m, ctx); continue; }
    const { rows: [ev] } = await client.query('select * from events where id = $1', [eventId]);
    if (ev.status !== 'running') return;
    const { rows: [left] } = await client.query(
      `select count(*)::int as n from event_matches where event_id = $1 and status <> 'done' and stage = any($2::text[])`,
      [eventId, ev.stage === 'zones' ? ['zone', 'bronze'] : ['final', 'bronze']]);
    if (left.n > 0) return;
    if (ev.stage === 'zones') { await startFinalStage(client, ev, ctx); continue; }
    await finishEvent(client, ev, ctx); return;
  }
}

async function startFinalStage(client, ev, ctx) {
  const { rows: winners } = await client.query(
    `select phone_number from event_entries where event_id = $1 and result like 'Zone % winner' order by zone`, [ev.id]);
  const list = shuffle(winners.map(w => w.phone_number));
  if (list.length >= 2) {
    await insertMatches(client, ev, 'final', null, buildKnockout(list, { bronze: true }));
  }
  await client.query(`update events set stage = 'final' where id = $1`, [ev.id]);   // with one zone only, the loop below finishes the event
}

async function finishEvent(client, ev, ctx) {
  const prize = (place, phone, amount) => payPrize(client, {
    phone, amount, ref: `event-${ev.id}-${place.toLowerCase()}`, description: `${ev.title} ${place} (${dateText(ev)})`,
    trophyName: `${ev.title} ${dateText(ev)} – ${place} Medal`
  }).then(() => client.query('update event_entries set result = $3 where event_id = $1 and phone_number = $2', [ev.id, phone, place]));
  const { rows: fin } = await client.query(
    `select * from event_matches where event_id = $1 and stage = 'final' and win_next_id is null`, [ev.id]);
  const { rows: bro } = await client.query(`select * from event_matches where event_id = $1 and stage = 'bronze'`, [ev.id]);
  let gold = null, silver = null, bronze = null;
  if (fin[0]) { gold = fin[0].winner_phone; silver = fin[0].loser_phone; }
  else {
    // only one zone: the final of that zone decides gold and silver, its bronze match the bronze
    const { rows: [zf] } = await client.query(`select * from event_matches where event_id = $1 and stage = 'zone' and win_next_id is null`, [ev.id]);
    if (zf) { gold = zf.winner_phone; silver = zf.loser_phone; }
  }
  if (bro[0]) bronze = bro[0].winner_phone;
  if (gold) await prize('Gold', gold, money(ev.prize_gold));
  if (silver) await prize('Silver', silver, money(ev.prize_silver));
  if (bronze) await prize('Bronze', bronze, money(ev.prize_bronze));
  await client.query(`update events set status = 'finished', finished_at = now() where id = $1`, [ev.id]);
  // YOUR result of this event: entry fees of the real players minus the prizes paid to real players
  const { rows: [fees] } = await client.query(`select coalesce(sum(fee_paid), 0)::numeric as t from event_entries where event_id = $1 and not is_engine`, [ev.id]);
  const { rows: [paid] } = await client.query(`select coalesce(sum(amount), 0)::numeric as t from transactions where type = 'payout' and status = 'success' and reference like $1`, [`event-${ev.id}-%`]);
  await client.query(`insert into house_ledger (game_ref, kind, amount) values ($1, 'event', $2) on conflict do nothing`, [`event-${ev.id}`, Number(fees.t) - Number(paid.t)]);
  ctx.finished = ev.id;
}

async function startEvent(eventId) {
  const ctx = newCtx();
  await db.withTransaction(async client => {
    await lock(client, eventId);
    const { rows: [ev] } = await client.query('select * from events where id = $1 for update', [eventId]);
    if (!ev || ev.status !== 'open') return;
    const { rows: entries } = await client.query('select phone_number, fee_paid from event_entries where event_id = $1 order by registered_at', [eventId]);
    if (entries.length < ev.min_players) {
      for (const e of entries) {
        if (money(e.fee_paid) > 0) await insertTx(client, { phone: e.phone_number, type: 'refund', amount: money(e.fee_paid),
          reference: `refund-event-${eventId}-${e.phone_number}`, description: `${ev.title} cancelled: entry refunded` });
      }
      await client.query(`update events set status = 'cancelled', players_count = $2, finished_at = now() where id = $1`, [eventId, entries.length]);
      ctx.cancelled = entries.map(e => e.phone_number);
      ctx.cancelledEvent = ev;
      return;
    }
    const humans = entries.map(e => e.phone_number);
    let engines = [];
    if (engineFill()) {                                           // fill the empty places of the bracket with Camel Engine entrants (computers)
      const target = bracketTarget(humans.length, ev.zone_size);
      const need = target - humans.length;
      if (need > 0) {
        const { rows } = await client.query(
          `select phone_number from players where is_engine
              and phone_number not in (select en.phone_number from event_entries en join events x on x.id = en.event_id where en.is_engine and x.status = 'running')
            order by random() limit $1`, [need]);
        engines = rows.map(r => r.phone_number);
        for (const ph of engines) await client.query('insert into event_entries (event_id, phone_number, fee_paid, is_engine, engine_ok_at) values ($1, $2, 0, true, now())', [eventId, ph]);
      }
    }
    const players = shuffle([...humans, ...engines]);
    const sizes = zoneSizes(players.length, ev.zone_size);
    await client.query(`update events set status = 'running', stage = 'zones', started_at = now(), number_of_zones = $2, players_count = $3, bracket_size = $4, engines_added = $5 where id = $1`,
      [eventId, sizes.length, players.length, players.length, engines.length]);
    let at = 0;
    for (let z = 0; z < sizes.length; z++) {
      const group = players.slice(at, at + sizes[z]); at += sizes[z];
      await client.query('update event_entries set zone = $3 where event_id = $1 and phone_number = any($2::text[])', [eventId, group, z + 1]);
      await insertMatches(client, ev, 'zone', z + 1, buildKnockout(group, { bronze: sizes.length === 1 }));
    }
    ctx.started = humans;
    ctx.startedEvent = ev;
    await settle(client, eventId, ctx);
  });
  await flush(ctx);
}

// ---------------------------------------------------------------------------------------------
// Playing the matches
// ---------------------------------------------------------------------------------------------
/** Used by the game server when a player opens an event match. */
async function getReadyMatchFor(phone, matchId) {
  const { rows: [m] } = await db.query(
    `select m.*, e.title from event_matches m join events e on e.id = m.event_id
      where m.id = $1 and e.status = 'running' and (m.a_phone = $2 or m.b_phone = $2)`, [matchId, phone]);
  if (!m) throw new Error('That match is not yours.');
  if (m.status === 'playing') throw new Error('That match is already being played.');
  if (m.status !== 'ready') throw new Error(m.status === 'done' ? 'That match is already finished.' : 'Your opponent is not decided yet. Please wait.');
  return m;
}

/** Marks the match as being played. Returns the match only for the first caller. */
async function markPlaying(matchId) {
  const { rows } = await db.query(`update event_matches set status = 'playing' where id = $1 and status = 'ready' returning *`, [matchId]);
  return rows[0] || null;
}

/** Called by the game server when an event game ends. winnerPhone is null when the match ended level. */
async function onGameFinished(eventMatchId, winnerPhone, endReason) {
  const ctx = newCtx();
  const { rows: [pre] } = await db.query('select event_id from event_matches where id = $1', [eventMatchId]);
  if (!pre) return;
  await db.withTransaction(async client => {
    await lock(client, pre.event_id);
    const { rows: [m] } = await client.query('select * from event_matches where id = $1 for update', [eventMatchId]);
    if (!m || m.status !== 'playing') return;
    if (!winnerPhone) {
      if (m.attempts < maxReplays()) {
        await client.query(`update event_matches set status = 'ready', attempts = attempts + 1, ready_at = now(), deadline_at = now() + ($2 || ' milliseconds')::interval where id = $1`, [m.id, String(waitMs())]);
        ctx.ready.add(m.id); ctx.replay = true;
        return;
      }
      winnerPhone = crypto.randomInt(2) === 0 ? m.a_phone : m.b_phone;
      endReason = 'coin toss';
    }
    const loser = winnerPhone === m.a_phone ? m.b_phone : m.a_phone;
    await completeMatch(client, m, winnerPhone, loser, endReason, ctx);
    await settle(client, pre.event_id, ctx);
  });
  await flush(ctx);
}

/** Every few seconds: matches whose players did not come in time, and games lost in a server restart. */
async function processDeadlines() {
  const { rows: late } = await db.query(`select id, event_id from event_matches where status = 'ready' and deadline_at < now()`);
  for (const l of late) {
    const ctx = newCtx();
    await db.withTransaction(async client => {
      await lock(client, l.event_id);
      const { rows: [m] } = await client.query('select * from event_matches where id = $1 for update', [l.id]);
      if (!m || m.status !== 'ready' || new Date(m.deadline_at) > new Date()) return;
      const here = gm().eventPresent(m.id);
      const eng = await enginesAmong(client, [m.a_phone, m.b_phone]);
      if (eng.has(m.a_phone) && eng.has(m.b_phone)) return;           // two engines: they are played by playEngineMatches()
      const aHere = here.has(m.a_phone) || eng.has(m.a_phone), bHere = here.has(m.b_phone) || eng.has(m.b_phone);
      if (aHere && bHere) return;                                   // both arrived at the last second: the game starts
      const winner = aHere ? m.a_phone : bHere ? m.b_phone : (crypto.randomInt(2) === 0 ? m.a_phone : m.b_phone);
      const loser = winner === m.a_phone ? m.b_phone : m.a_phone;
      await completeMatch(client, m, winner, loser, aHere || bHere ? 'forfeit' : 'nobody came (coin toss)', ctx);
      await settle(client, l.event_id, ctx);
    });
    await flush(ctx);
  }
  const { rows: lost } = await db.query(`select id, event_id from event_matches where status = 'playing'`);
  for (const l of lost) {
    if (gm().hasEventGame(l.id) || simulating.has(String(l.id))) continue;
    const ctx = newCtx();
    await db.withTransaction(async client => {
      await lock(client, l.event_id);
      const { rows: [m] } = await client.query('select * from event_matches where id = $1 for update', [l.id]);
      if (!m || m.status !== 'playing' || gm().hasEventGame(m.id)) return;
      await client.query(`update event_matches set status = 'ready', ready_at = now(), deadline_at = now() + ($2 || ' milliseconds')::interval where id = $1`, [m.id, String(waitMs())]);
      ctx.ready.add(m.id);
    });
    await flush(ctx);
  }
}

// ---------------------------------------------------------------------------------------------
// Camel Engine against Camel Engine: really played, move by move, with the same rules and the same search
// ---------------------------------------------------------------------------------------------
const simulating = new Set();
async function enginesAmong(runner, phones) {
  const list = phones.filter(Boolean);
  if (!list.length) return new Set();
  const { rows } = await runner.query('select phone_number from players where is_engine and phone_number = any($1::text[])', [list]);
  return new Set(rows.map(r => r.phone_number));
}

/** Plays one whole game between two engines. Returns 'b', 'y' or null (level). The first plies are random so games differ. */
async function simulateGame(thinkMs) {
  const pos = R.newPosition();
  const drawAfter = Number(process.env.DRAW_AFTER_MOVES) || 50;
  let turn = 'b', quiet = 0;
  for (let ply = 0; ply < 400; ply++) {
    const moves = R.genMoves(pos, turn);
    const over = R.checkGameOver(pos, turn, moves);
    if (over) return over.winner;
    let m;
    if (ply < 4) m = moves[crypto.randomInt(moves.length)];
    else {
      const r = await bots.think(E.fromRules(pos), turn === 'b' ? 1 : -1, thinkMs, { minMs: thinkMs, capMs: 5000 }).catch(() => null);
      if (r && r.move) {
        const from = E.toRC(r.move.from), path = r.move.path.map(E.toRC);
        m = moves.find(x => x.from[0] === from[0] && x.from[1] === from[1] && x.path.length === path.length && x.path.every((s, i) => s[0] === path[i][0] && s[1] === path[i][1]));
      }
      if (!m) m = moves[0];
    }
    const piece = pos.pieces[m.id];
    pos.grid[m.from[0]][m.from[1]] = null;
    const last = m.path[m.path.length - 1];
    piece.r = last[0]; piece.c = last[1];
    R.completeMove(pos, piece, m.caps);
    quiet = m.caps.length ? 0 : quiet + 1;
    if (quiet >= drawAfter) {                                       // same rule as every event match: more pieces wins, level = no winner
      const score = c => pos.pieces.filter(p => p.alive && p.color === c).reduce((s, p) => s + (p.king ? 3 : 1), 0);
      const sb = score('b'), sy = score('y');
      return sb === sy ? null : sb > sy ? 'b' : 'y';
    }
    turn = turn === 'b' ? 'y' : 'b';
  }
  return null;
}

let engineBusy = false;
/** Finds ready matches where both places are engines and plays them (two at a time). */
async function playEngineMatches() {
  if (engineBusy) return;
  engineBusy = true;
  try {
    for (let round = 0; round < 1000; round++) {
      const { rows } = await db.query(
        `select m.id, m.a_phone, m.b_phone, m.attempts from event_matches m
           join players pa on pa.phone_number = m.a_phone and pa.is_engine
           join players pb on pb.phone_number = m.b_phone and pb.is_engine
           join events e on e.id = m.event_id and e.status = 'running'
          where m.status = 'ready' order by m.id limit 2`);
      if (!rows.length) return;
      await Promise.all(rows.map(async m => {
        const playing = await markPlaying(m.id);
        if (!playing) return;
        simulating.add(String(m.id));
        try {
          const color = await simulateGame(engineSimMs());                // a is blue on even attempts, yellow on odd ones
          const aBlue = m.attempts % 2 === 0;
          const winner = color === null ? null : (color === 'b') === aBlue ? m.a_phone : m.b_phone;
          await onGameFinished(m.id, winner, 'engine game');
        } catch (err) {
          console.error('Engine match failed:', err.message);
          await db.query(`update event_matches set status = 'ready' where id = $1 and status = 'playing'`, [m.id]);
        } finally { simulating.delete(String(m.id)); }
      }));
    }
  } finally { engineBusy = false; }
}

// ---------------------------------------------------------------------------------------------
// Telling the players
// ---------------------------------------------------------------------------------------------
async function flush(ctx) {
  try {
    const g = gm();
    if (ctx.cancelled && ctx.cancelled.length) {
      for (const ph of ctx.cancelled) g.notify(ph, { type: 'event_update', eventId: ctx.cancelledEvent.id, text: `${ctx.cancelledEvent.title} was cancelled because too few players registered. Your entry fee has been refunded.` });
    }
    if (ctx.started && ctx.started.length) {
      for (const ph of ctx.started) g.notify(ph, { type: 'event_update', eventId: ctx.startedEvent.id, text: `${ctx.startedEvent.title} has started. Open Events to see your zone.` });
    }
    for (const d of ctx.done) {
      const m = d.match;
      const names = await namesFor(db, [m.a_phone, m.b_phone]);
      let next = null;
      if (m.win_next_id) { const { rows } = await db.query('select round_label from event_matches where id = $1', [m.win_next_id]); next = rows[0] && rows[0].round_label; }
      const why = /forfeit/.test(d.note) ? ' (the opponent did not come)' : /coin/.test(d.note) ? ' (decided by a coin toss)' : '';
      if (d.winner) g.notify(d.winner, { type: 'event_update', eventId: m.event_id, text: m.win_next_id ? `You won the ${m.round_label}${why}. You are through to the ${next}.` : `You won the ${m.round_label}${why}.`, won: true });
      if (d.loser) g.notify(d.loser, { type: 'event_update', eventId: m.event_id, text: m.stage === 'bronze' ? `You lost the bronze match${why}.` : `You lost the ${m.round_label}${why}.`, won: false });
    }
    if (ctx.ready.size) {
      const { rows } = await db.query(
        `select m.*, e.title from event_matches m join events e on e.id = m.event_id where m.id = any($1::bigint[]) and m.status = 'ready'`, [[...ctx.ready]]);
      const names = await namesFor(db, rows.flatMap(r => [r.a_phone, r.b_phone]));
      for (const m of rows) {
        for (const [me, other] of [[m.a_phone, m.b_phone], [m.b_phone, m.a_phone]]) {
          g.notify(me, { type: 'event_ready', eventId: m.event_id, matchId: Number(m.id), title: m.title, roundLabel: m.round_label,
            deadlineAt: m.deadline_at, replay: m.attempts > 0, opponent: names.get(other) ? { name: names.get(other).name, playerId: names.get(other).playerId } : null });
        }
      }
    }
  } catch (err) { console.error('Could not notify event players:', err.message); }
}

// ---------------------------------------------------------------------------------------------
// The clock
// ---------------------------------------------------------------------------------------------
let ticking = false;
async function tick(now = new Date()) {
  if (ticking) return;
  ticking = true;
  try {
    await ensureSundayEvent(now);
    await syncOpenEvents();
    const { rows: due } = await db.query(`select id from events where status = 'open' and starts_at <= now()`);
    for (const e of due) await startEvent(e.id);
    await processDeadlines();
    playEngineMatches().catch(err => console.error('Engine matches error:', err.message));      // in the background
  } catch (err) { console.error('Event clock error:', err.message); }
  ticking = false;
}
let timer = null;
function startEventScheduler() {
  if (timer) return;
  tick();
  timer = setInterval(tick, 10 * 1000);
  if (timer.unref) timer.unref();
}
function stopEventScheduler() { clearInterval(timer); timer = null; }

// ---------------------------------------------------------------------------------------------
// Reading (for the pages)
// ---------------------------------------------------------------------------------------------
const eventJson = (ev, extra = {}) => ({
  id: Number(ev.id), kind: ev.kind, title: ev.title, startsAt: ev.starts_at, status: ev.status, stage: ev.stage,
  fee: money(ev.fee), zoneSize: ev.zone_size, zonePrize: money(ev.zone_prize), minPlayers: ev.min_players,
  prizes: { gold: money(ev.prize_gold), silver: money(ev.prize_silver), bronze: money(ev.prize_bronze) },
  numberOfZones: ev.number_of_zones, playersCount: ev.players_count, enginesAdded: ev.engines_added || 0, engineFill: engineFill(), ...extra
});

async function myMatch(phone, eventId) {
  const { rows: [m] } = await db.query(
    `select * from event_matches where event_id = $1 and status in ('ready', 'playing') and (a_phone = $2 or b_phone = $2) order by id limit 1`, [eventId, phone]);
  if (!m) return null;
  const other = m.a_phone === phone ? m.b_phone : m.a_phone;
  const names = await namesFor(db, [other]);
  return { id: Number(m.id), roundLabel: m.round_label, status: m.status, deadlineAt: m.deadline_at, replay: m.attempts > 0,
           opponent: names.get(other) ? { name: names.get(other).name, playerId: names.get(other).playerId, profilePictureUrl: names.get(other).profilePictureUrl } : null };
}

async function overview(phone) {
  const { rows: live } = await db.query(
    `select e.*, (select count(*)::int from event_entries x where x.event_id = e.id and not x.is_engine) as entries,
            (select row_to_json(x) from (select zone, result from event_entries where event_id = e.id and phone_number = $1) x) as mine
       from events e where e.status in ('open', 'running') order by e.starts_at`, [phone]);
  const events = [];
  for (const ev of live) {
    events.push(eventJson(ev, {
      playersCount: ev.status === 'open' ? ev.entries : ev.players_count,
      registered: !!ev.mine, myZone: ev.mine ? ev.mine.zone : null, myResult: ev.mine ? ev.mine.result : null,
      myMatch: ev.mine && ev.status === 'running' ? await myMatch(phone, ev.id) : null
    }));
  }
  const { rows: past } = await db.query(
    `select e.*, (select row_to_json(x) from (select p.first_name, p.last_name, p.player_id from event_entries en join players p on p.phone_number = en.phone_number
                    where en.event_id = e.id and en.result = 'Gold') x) as champ,
            exists (select 1 from event_entries en where en.event_id = e.id and en.phone_number = $1) as took_part
       from events e where e.status in ('finished', 'cancelled') order by e.starts_at desc limit 8`, [phone]);
  return {
    now: new Date().toISOString(), events,
    past: past.map(ev => eventJson(ev, { tookPart: ev.took_part, champion: ev.champ ? publicPlayer({ first_name: ev.champ.first_name, last_name: ev.champ.last_name, player_id: ev.champ.player_id }) : null }))
  };
}

async function detail(phone, eventId, zoneWanted) {
  const { rows: [ev] } = await db.query('select * from events where id = $1', [eventId]);
  if (!ev) throw new AppError('Event not found.', 404);
  const { rows: [cnt] } = await db.query('select count(*)::int as n from event_entries where event_id = $1 and not is_engine', [eventId]);
  const { rows: [mine] } = await db.query('select zone, result from event_entries where event_id = $1 and phone_number = $2', [eventId, phone]);
  // the zone shown: the one asked for, otherwise my own
  const zone = Number.isInteger(zoneWanted) && zoneWanted > 0 ? zoneWanted : mine && mine.zone ? mine.zone : null;
  const { rows: ms } = await db.query(
    `select * from event_matches where event_id = $1 and (stage in ('final', 'bronze') or (stage = 'zone' and zone = $2)) order by stage desc, round, slot`, [eventId, zone === null ? -1 : zone]);
  const { rows: zrows } = await db.query('select zone, count(*)::int as n from event_entries where event_id = $1 and zone is not null group by zone order by zone', [eventId]);
  const names = await namesFor(db, ms.flatMap(m => [m.a_phone, m.b_phone, m.winner_phone]));
  const who = ph => (ph && names.get(ph) ? { name: names.get(ph).name, playerId: names.get(ph).playerId, me: ph === phone } : null);
  const num = v => (v === null || v === undefined ? null : Number(v));
  const row = m => ({ id: Number(m.id), stage: m.stage, zone: m.zone, round: m.round, slot: m.slot, roundLabel: m.round_label, status: m.status,
    a: who(m.a_phone), b: who(m.b_phone), aSet: m.a_set, bSet: m.b_set, winner: who(m.winner_phone), note: m.ended_note,
    winNextId: num(m.win_next_id), winNextSide: m.win_next_side, loseNextId: num(m.lose_next_id), loseNextSide: m.lose_next_side });
  // For an event that has not started: how the bracket will look with the players registered so far.
  let projection = null;
  if (ev.status === 'open') {
    const { zoneSizes } = require('./bracket');
    const sizes = cnt.n >= 2 ? zoneSizes(cnt.n, ev.zone_size) : [];
    projection = { players: cnt.n, zoneSize: ev.zone_size, zones: sizes, byesInBiggestZone: sizes.length ? Math.max(...sizes.map(n => { let b = 2; while (b < n) b *= 2; return b - n; })) : 0 };
    if (engineFill() && cnt.n >= 1) { const t = bracketTarget(cnt.n, ev.zone_size); projection = { players: cnt.n, zoneSize: ev.zone_size, bracket: t, engines: t - cnt.n, zones: Array(t / ev.zone_size >= 1 ? Math.ceil(t / ev.zone_size) : 1).fill(Math.min(t, ev.zone_size)), byesInBiggestZone: 0 }; }
  }
  const { rows: podium } = await db.query(
    `select en.result, p.first_name, p.last_name, p.player_id from event_entries en join players p on p.phone_number = en.phone_number
      where en.event_id = $1 and en.result in ('Gold', 'Silver', 'Bronze') order by en.result`, [eventId]);
  return eventJson(ev, {
    playersCount: ev.status === 'open' ? cnt.n : ev.players_count, registered: !!mine, myZone: mine ? mine.zone : null, myResult: mine ? mine.result : null,
    myMatch: mine && ev.status === 'running' ? await myMatch(phone, eventId) : null,
    zoneShown: zone, zoneCounts: zrows.map(z => ({ zone: z.zone, players: z.n })), projection,
    zoneMatches: ms.filter(m => m.stage === 'zone').map(row), finalMatches: ms.filter(m => m.stage !== 'zone').map(row),
    podium: podium.map(p => ({ place: p.result, ...publicPlayer({ first_name: p.first_name, last_name: p.last_name, player_id: p.player_id }) }))
  });
}

module.exports = {
  ensureSundayEvent, syncOpenEvents, createCustomEvent, register, unregister, startEvent, tick, startEventScheduler, stopEventScheduler,
  getReadyMatchFor, markPlaying, onGameFinished, processDeadlines, playEngineMatches, bracketTarget, overview, detail, nextSunday
};

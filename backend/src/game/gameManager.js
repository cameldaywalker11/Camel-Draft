/*
 * gameManager.js
 * The brain of online play. Everything here lives in memory:
 *   - who is connected (sessions)
 *   - the matchmaking queues (one per division)
 *   - friendly challenges between two players
 *   - the games being played, with the 30-second move clock
 *
 * The server is the referee. A player only sends "from" and "path"; the server works out
 * for itself whether that is a legal move, using the same rules file as the game page.
 *
 * If the server restarts, games being played are lost (nothing has been saved yet because a
 * match is saved when it ends). With several server copies this memory must move to Redis.
 */
const crypto = require('crypto');
const R = require('./rules');
const db = require('../config/db');
const matchService = require('../services/match.service');
const { publicPlayer } = require('../utils/validate');
const profileService = require('../services/profile.service');
const bots = require('./bots');
const E = require('./botEngine');
const ultra = require('../services/ultra.service');
const eventService = () => require('../services/event.service');       // loaded when needed (event.service also needs this file)

const TURN_MS = (Number(process.env.TURN_SECONDS) || 30) * 1000;      // time allowed for each move
// Draw rule: after DRAW_AFTER_MOVES (50) moves in a row with no capture the server PROPOSES a draw to both players.
// If it is declined (or not answered in drawAnswerMs()) the count starts again. After two declined offers
// the next time is a COMPULSORY draw: nobody is asked.
// (read each time, so a test can change them)
const drawAfter = () => Number(process.env.DRAW_AFTER_MOVES) || 50;
const drawAnswerMs = () => (Number(process.env.DRAW_ANSWER_SECONDS) || 15) * 1000;
const MAX_OFFERS = 2;
// ---- system players (the 14 day-named players) ----
// BOT_WAIT_SECONDS: how long a player searching in a division waits for a real opponent before a system player steps in.
// BOT_THINK_MS: how long a system player thinks about a move. BOT_ENABLED=false switches them off (no bot games at all).
const botWaitMs = () => { const s = Number(process.env.BOT_WAIT_SECONDS); return (Number.isFinite(s) && s >= 0 ? s : 3) * 1000; };
const botThinkMs = () => Number(process.env.BOT_THINK_MS) || 1200;
const botsOn = () => String(process.env.BOT_ENABLED || 'true').toLowerCase() !== 'false';
const botPhones = new Set();    // phones of system players (filled as they are loaded)
const enginePhones = new Set(); // phones of Camel Engine players (a subset of botPhones)
const botTimers = new Map();    // phone of a searching player -> timer that brings a system player in
let botTotal = null;            // how many system players exist (cached)
const sleep = ms => new Promise(r => setTimeout(r, ms));
// ---- PvP Ultra (paid mode) ----
// ULTRA_WAIT_SECONDS: how long a player waits for a human opponent before being ASKED whether to play the Camel Engine.
// ULTRA_OFFER_SECONDS: how long the question stays open. ULTRA_ENGINE_ENABLED=false removes the engine offer.
// ULTRA_ENGINE_THINK_MS: thinking time of the Camel Engine per move (the 30 s move clock of the OPPONENT is not affected).
const ultraWaitMs = () => { const s = Number(process.env.ULTRA_WAIT_SECONDS); return (Number.isFinite(s) && s >= 0 ? s : 10) * 1000; };
const ultraOfferMs = () => (Number(process.env.ULTRA_OFFER_SECONDS) || 45) * 1000;
const ultraEngineOn = () => String(process.env.ULTRA_ENGINE_ENABLED || 'true').toLowerCase() !== 'false';
const ultraThinkMs = () => Number(process.env.ULTRA_ENGINE_THINK_MS) || 8000;
const ultraTimers = new Map();  // phone -> timer (wait for a human, then the offer)
const ultraOffers = new Set();  // phones that have been asked "play the Camel Engine?"
const activeUltra = new Set();  // game refs of PvP Ultra games in progress on this server
const CHALLENGE_MS = 30 * 1000;                                        // how long a challenge waits
// The 3, 2, 1 before the first move. Read each time, so a test can change it. 0 = no countdown.
const countdownMs = () => { const s = Number(process.env.COUNTDOWN_SECONDS); return (Number.isFinite(s) && s >= 0 ? s : 3) * 1000; };

// Before the 3, 2, 1 the players see each other's profile for this long (seconds, PREVIEW_SECONDS in .env). 0 = no preview.
const previewMs = () => { const s = Number(process.env.PREVIEW_SECONDS); return (Number.isFinite(s) && s >= 0 ? s : 8) * 1000; };

const sessions = new Map();     // phone -> Set of sockets
const queues = new Map();       // division -> [phone, ...] waiting in order
const queued = new Map();       // phone -> division
const inGame = new Map();       // phone -> game
const challenges = new Map();   // challenge id -> { id, from, to, timer }
const challengeOf = new Map();  // challenger phone -> challenge id (one open challenge per player)
const eventPresence = new Map(); // event match id -> Set of phones that opened the match page
const eventGames = new Map();    // event match id -> game

// ---------- sending ----------
function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function sendTo(phone, msg) { (sessions.get(phone) || []).forEach(ws => send(ws, msg)); }
const isOnline = phone => (sessions.get(phone) || new Set()).size > 0;

async function loadPlayer(phone) {
  const { rows } = await db.query('select * from players where phone_number = $1', [phone]);
  return rows[0];
}

// ---------- connecting ----------
async function connect(phone, ws) {
  if (!sessions.has(phone)) sessions.set(phone, new Set());
  sessions.get(phone).add(ws);
  const p = await loadPlayer(phone);
  const u = ultra.terms();
  send(ws, { type: 'ready', player: publicPlayer(p), division: p.division, inGame: inGame.has(phone),
    ultra: { stake: u.stake, payout: u.payout, fee: u.fee, engine: ultraEngineOn() } });
  if (inGame.has(phone)) send(ws, { type: 'state', game: snapshot(inGame.get(phone), phone) });   // came back to a game in progress
}

const notify = (phone, msg) => sendTo(phone, msg);

function disconnect(phone, ws) {
  const set = sessions.get(phone);
  if (!set) return;
  set.delete(ws);
  if (set.size) return;
  sessions.delete(phone);
  for (const set of eventPresence.values()) set.delete(phone);
  leaveQueue(phone);                                  // nobody is listening any more
  const cid = challengeOf.get(phone);
  if (cid) endChallenge(cid, 'cancelled');
  // A player in a game who leaves is NOT removed: the move clock keeps running, and they can come back.
}

// ---------- matchmaking (Play Division) ----------
async function joinQueue(phone) {
  if (inGame.has(phone)) throw new Error('You are already in a game.');
  if (queued.has(phone)) return;
  if (challengeOf.has(phone)) throw new Error('Cancel your challenge first.');
  const p = await loadPlayer(phone);
  if (inGame.has(phone) || queued.has(phone)) return;                  // re-check after the database wait
  const division = p.division;                                         // always taken from the database, never from the player
  const line = queues.get(division) || [];
  const opponent = line.find(x => x !== phone && isOnline(x) && !inGame.has(x));
  if (opponent) {
    queues.set(division, line.filter(x => x !== opponent));
    queued.delete(opponent);
    await startGame('division', division, phone, opponent);
    return;
  }
  line.push(phone); queues.set(division, line); queued.set(phone, division);
  sendTo(phone, { type: 'queued', division });
  scheduleBotFill(phone, botWaitMs());                                  // nobody to play with? a system player will come in
}

function scheduleBotFill(phone, delay) {
  clearTimeout(botTimers.get(phone));
  if (!botsOn()) return;
  botTimers.set(phone, setTimeout(() => botFill(phone).catch(err => console.error('System player error:', err.message)), delay));
}

/** Picks a system player that is not in a game at the moment. */
async function pickBot() {
  const busy = [...botPhones].filter(ph => inGame.has(ph));
  const { rows } = await db.query('select * from players where is_system and not is_engine and not (phone_number = any($1::text[])) order by random() limit 1', [busy]);
  if (rows[0]) botPhones.add(rows[0].phone_number);
  return rows[0] || null;
}

async function botFill(phone) {
  botTimers.delete(phone);
  if (!botsOn() || !queued.has(phone) || inGame.has(phone) || !isOnline(phone)) return;
  const division = queued.get(phone);
  const bot = await pickBot();
  if (!bot) return scheduleBotFill(phone, 3000);                        // all 14 are busy: try again soon
  if (!queued.has(phone) || inGame.has(phone) || inGame.has(bot.phone_number)) return;   // a real player came along while we looked
  leaveQueue(phone);
  await startGame('division', division, phone, bot.phone_number);
}

function leaveQueue(phone) {
  clearTimeout(botTimers.get(phone)); botTimers.delete(phone);
  clearTimeout(ultraTimers.get(phone)); ultraTimers.delete(phone); ultraOffers.delete(phone);
  const d = queued.get(phone);
  if (d === undefined) return false;
  queues.set(d, (queues.get(d) || []).filter(x => x !== phone));
  queued.delete(phone);
  return true;
}

// ---------- friendly challenges (Play 1v1) ----------
async function challenge(fromPhone, targetPlayerId) {
  if (inGame.has(fromPhone)) throw new Error('You are already in a game.');
  if (challengeOf.has(fromPhone)) throw new Error('You already have a challenge waiting.');
  if (!/^[1-9]\d{7}$/.test(String(targetPlayerId))) throw new Error('A player ID has 8 digits.');
  leaveQueue(fromPhone);
  const me = await loadPlayer(fromPhone);
  const { rows: [target] } = await db.query('select * from players where player_id = $1', [String(targetPlayerId)]);
  if (!target) throw new Error('No player found with that ID.');
  if (target.phone_number === fromPhone) throw new Error('That is your own player ID.');
  if (target.is_engine) throw new Error('The Camel Engine only plays in PvP Ultra.');
  if (target.is_system) {                                                // system players are always there for a friendly game
    if (!botsOn()) throw new Error(`${publicPlayer(target).name} is not online right now.`);
    if (inGame.has(target.phone_number)) throw new Error(`${publicPlayer(target).name} is in a game right now.`);
    botPhones.add(target.phone_number);
    return startGame('friendly', null, fromPhone, target.phone_number);
  }
  if (!isOnline(target.phone_number)) throw new Error(`${publicPlayer(target).name} is not online right now.`);
  if (inGame.has(target.phone_number)) throw new Error(`${publicPlayer(target).name} is in a game right now.`);
  if (inGame.has(fromPhone) || challengeOf.has(fromPhone)) throw new Error('You are busy.');
  const id = crypto.randomUUID();
  const c = { id, from: fromPhone, to: target.phone_number, timer: setTimeout(() => endChallenge(id, 'expired'), CHALLENGE_MS) };
  challenges.set(id, c); challengeOf.set(fromPhone, id);
  sendTo(fromPhone, { type: 'challenge_sent', challengeId: id, to: publicPlayer(target), expiresInMs: CHALLENGE_MS });
  sendTo(target.phone_number, { type: 'challenge_received', challengeId: id, from: publicPlayer(me), expiresInMs: CHALLENGE_MS });
}

function endChallenge(id, reason) {
  const c = challenges.get(id);
  if (!c) return;
  clearTimeout(c.timer);
  challenges.delete(id); challengeOf.delete(c.from);
  sendTo(c.from, { type: 'challenge_ended', challengeId: id, reason });
  sendTo(c.to, { type: 'challenge_ended', challengeId: id, reason });
}

async function answerChallenge(phone, id, accept) {
  const c = challenges.get(id);
  if (!c || c.to !== phone) throw new Error('That challenge is no longer open.');
  if (!accept) return endChallenge(id, 'declined');
  if (inGame.has(phone) || inGame.has(c.from)) { endChallenge(id, 'cancelled'); throw new Error('That challenge is no longer open.'); }
  if (!isOnline(c.from)) { endChallenge(id, 'offline'); throw new Error('The player who challenged you has left.'); }
  clearTimeout(c.timer); challenges.delete(id); challengeOf.delete(c.from);
  leaveQueue(phone);
  await startGame('friendly', null, c.from, phone);
}

function cancelChallenge(phone) {
  const id = challengeOf.get(phone);
  if (id) endChallenge(id, 'cancelled');
}

// ---------- the game ----------
async function startGame(mode, division, phoneA, phoneB, opts = {}) {
  let [pa, pb] = await Promise.all([loadPlayer(phoneA), loadPlayer(phoneB)]);
  // A system player plays in every division: it is shown in the division of its opponent.
  const shown = d => (division || d);
  if (pa.is_engine) enginePhones.add(pa.phone_number);
  if (pb.is_engine) enginePhones.add(pb.phone_number);
  if (pa.is_system) { botPhones.add(pa.phone_number); pa = { ...pa, division: shown(pb.division) }; }
  if (pb.is_system) { botPhones.add(pb.phone_number); pb = { ...pb, division: shown(pa.division) }; }
  // what each player sees about the other before the game (name, ID, rank, trophies, last 5 results)
  const [profA, profB] = await Promise.all([
    profileService.profileOf(phoneA, { division: pa.is_system ? pa.division : undefined }).catch(() => null),
    profileService.profileOf(phoneB, { division: pb.is_system ? pb.division : undefined }).catch(() => null)]);
  const aIsBlue = opts.aIsBlue !== undefined ? opts.aIsBlue : Math.random() < 0.5;   // colours are drawn at random; Blue moves first
  const blue = aIsBlue ? pa : pb, yellow = aIsBlue ? pb : pa;
  const game = {
    id: opts.gameId || crypto.randomUUID(), ultra: opts.ultra || null, mode, division, eventMatchId: opts.eventMatchId || null, eventInfo: opts.eventInfo || null,
    profiles: { [pa.phone_number]: profA, [pb.phone_number]: profB },
    blue: blue.phone_number, yellow: yellow.phone_number,
    info: { b: publicPlayer(blue), y: publicPlayer(yellow) },
    pos: R.newPosition(), turn: 'b', moveNo: 0, over: false,
    startedAt: Date.now(), turnStartedAt: 0, timer: null, starting: false, startsAt: 0,
    blueMoves: 0, yellowMoves: 0, blueThinkMs: 0, yellowThinkMs: 0, moveCount: 0, log: [],
    quiet: 0, offers: 0, proposal: null, pausedLeft: 0
  };
  for (const ph of [game.blue, game.yellow]) { leaveQueue(ph); cancelChallenge(ph); inGame.set(ph, game); }
  // 3, 2, 1: nobody can move and no clock runs until the countdown ends. Then Blue's clock starts.
  game.previewMs = previewMs();
  const wait = game.previewMs + countdownMs();
  game.starting = wait > 0; game.startsAt = Date.now() + wait;
  if (game.eventMatchId) { eventGames.set(game.eventMatchId, game); eventPresence.delete(game.eventMatchId); }
  for (const ph of [game.blue, game.yellow]) sendTo(ph, { type: 'state', game: snapshot(game, ph) });
  if (wait > 0) game.timer = setTimeout(() => beginPlay(game), wait); else beginPlay(game);
  return game;
}

function beginPlay(game) {
  if (game.over) return;
  game.starting = false;
  startTurn(game);
  [game.blue, game.yellow].forEach(ph => sendTo(ph, { type: 'go', turn: game.turn, msLeft: TURN_MS }));
  botTurn(game);
}

const colorOf = (game, phone) => (game.blue === phone ? 'b' : game.yellow === phone ? 'y' : null);
const msLeft = game => (game.starting ? TURN_MS : game.proposal ? game.pausedLeft : Math.max(0, TURN_MS - (Date.now() - game.turnStartedAt)));

function startTurn(game) {
  clearTimeout(game.timer);
  game.turnStartedAt = Date.now();
  game.timer = setTimeout(() => timeUp(game), TURN_MS);
}

function snapshot(game, forPhone) {
  return {
    id: game.id, mode: game.mode, division: game.division, you: colorOf(game, forPhone),
    previewMs: game.previewMs, countdownMs: countdownMs(), event: game.eventInfo,
    opponent: game.profiles[game.blue === forPhone ? game.yellow : game.blue] || null,
    players: game.info, turn: game.turn, startsInMs: game.starting ? Math.max(0, game.startsAt - Date.now()) : 0, msLeft: msLeft(game), turnSeconds: TURN_MS / 1000, moveNo: game.moveNo,
    pieces: game.pos.pieces.map(p => ({ id: p.id, r: p.r, c: p.c, color: p.color, king: p.king, alive: p.alive })),
    log: game.log.slice(-60),
    draw: game.proposal ? { offer: game.offers, answerMs: Math.max(0, game.proposal.endsAt - Date.now()), answered: game.proposal.answers[colorOf(game, forPhone)] !== undefined } : null,
    quietMoves: game.quiet, drawAfter: drawAfter(),
    ultra: game.ultra ? { stake: game.ultra.stake, payout: game.ultra.payout, engine: game.mode === 'ultra_engine' } : null
  };
}

const sameSquare = (a, b) => a[0] === b[0] && a[1] === b[1];

/** A player sends { from: [r, c], path: [[r, c], ...] } (every landing square of the whole move). */
function playMove(phone, from, path) {
  const game = inGame.get(phone);
  if (!game || game.over) throw new Error('You are not in a game.');
  if (game.starting) throw new Error('The game has not started yet.');
  if (game.proposal) throw new Error('Answer the draw offer first.');
  const color = colorOf(game, phone);
  if (game.turn !== color) throw new Error('It is not your turn.');
  const okSquare = s => Array.isArray(s) && s.length === 2 && Number.isInteger(s[0]) && Number.isInteger(s[1]);
  if (!okSquare(from) || !Array.isArray(path) || path.length < 1 || path.length > 40 || !path.every(okSquare)) throw new Error('That move is not valid.');
  const legal = R.genMoves(game.pos, color);
  const m = legal.find(x => sameSquare(x.from, from) && x.path.length === path.length && x.path.every((s, i) => sameSquare(s, path[i])));
  if (!m) throw new Error('That move is not allowed.');
  if (msLeft(game) <= 0) throw new Error('Your time is up.');

  // The move is legal. Count the time it took, then play it.
  const spent = Math.min(TURN_MS, Date.now() - game.turnStartedAt);
  if (color === 'b') { game.blueMoves++; game.blueThinkMs += spent; } else { game.yellowMoves++; game.yellowThinkMs += spent; }
  game.moveCount++; game.moveNo++;
  const piece = game.pos.pieces[m.id];
  game.pos.grid[from[0]][from[1]] = null;
  const last = m.path[m.path.length - 1];
  piece.r = last[0]; piece.c = last[1];
  R.completeMove(game.pos, piece, m.caps);
  game.log.push({ n: game.moveNo, color, from: m.from, path: m.path, caps: m.caps.length });

  game.turn = color === 'b' ? 'y' : 'b';
  const result = R.checkGameOver(game.pos, game.turn, R.genMoves(game.pos, game.turn));
  const out = { type: 'move', color, from: m.from, path: m.path, caps: m.caps, moveNo: game.moveNo, turn: game.turn, king: piece.king };
  if (result) {
    clearTimeout(game.timer);
    const msg = { ...out, msLeft: 0 };
    [game.blue, game.yellow].forEach(ph => sendTo(ph, msg));
    return finishGame(game, result.winner, 'finished', result.reason);
  }
  // 50 moves without a capture: draw (offered twice, then compulsory)
  game.quiet = m.caps.length ? 0 : game.quiet + 1;
  if (game.quiet >= drawAfter() && game.eventMatchId) {
    // Event matches need a winner, so there is no draw offer: the player with more pieces wins.
    // Level on pieces and kings: the match ends level and the event replays it.
    clearTimeout(game.timer);
    [game.blue, game.yellow].forEach(ph => sendTo(ph, { ...out, msLeft: 0 }));
    const score = c => game.pos.pieces.filter(p => p.alive && p.color === c).reduce((s, p) => s + (p.king ? 3 : 1), 0);
    const sb = score('b'), sy = score('y');
    if (sb !== sy) return finishGame(game, sb > sy ? 'b' : 'y', 'finished', `No capture in ${drawAfter()} moves: the player with more pieces wins.`);
    return finishGame(game, null, 'draw', `Level after ${drawAfter()} moves without a capture. The match will be replayed.`);
  }
  if (game.quiet >= drawAfter()) {
    clearTimeout(game.timer);
    [game.blue, game.yellow].forEach(ph => sendTo(ph, { ...out, msLeft: TURN_MS }));
    if (game.offers >= MAX_OFFERS) {
      return finishGame(game, null, 'draw', `Draw. ${drawAfter()} moves without a capture, and two draw offers were declined, so this draw is compulsory.`);
    }
    return offerDraw(game);
  }
  startTurn(game);
  const msg = { ...out, msLeft: TURN_MS };
  [game.blue, game.yellow].forEach(ph => sendTo(ph, msg));
  botTurn(game);
}

/** The server proposes a draw. The move clock stops while the players answer. */
function offerDraw(game) {
  game.offers++;
  game.pausedLeft = TURN_MS;
  game.proposal = { answers: {}, endsAt: Date.now() + drawAnswerMs() };
  game.proposal.timer = setTimeout(() => resolveDraw(game, false), drawAnswerMs());          // no answer counts as "no"
  [game.blue, game.yellow].forEach(ph => sendTo(ph, { type: 'draw_offer', offer: game.offers, of: MAX_OFFERS, quietMoves: game.quiet,
    answerMs: drawAnswerMs(), lastOffer: game.offers >= MAX_OFFERS }));
  // a system player answers too: it accepts when it is not clearly better, and refuses when it is winning
  for (const ph of [game.blue, game.yellow]) {
    if (!botPhones.has(ph)) continue;
    const side = ph === game.blue ? 1 : -1;
    const ahead = side * E.evaluate(Int8Array.from(E.fromRules(game.pos)));
    setTimeout(() => { try { answerDraw(ph, ahead < 150); } catch (e) { /* the offer already ended */ } }, 1500 + Math.random() * 2500);
  }
}

function answerDraw(phone, accept) {
  const game = inGame.get(phone);
  if (!game || game.over || !game.proposal) throw new Error('There is no draw offer.');
  const color = colorOf(game, phone);
  if (game.proposal.answers[color] !== undefined) return;
  game.proposal.answers[color] = !!accept;
  if (!accept) return resolveDraw(game, false);
  const other = color === 'b' ? 'y' : 'b';
  if (game.proposal.answers[other] === true) return resolveDraw(game, true);
  sendTo(phone, { type: 'draw_waiting' });
}

function resolveDraw(game, agreed) {
  if (game.over || !game.proposal) return;
  clearTimeout(game.proposal.timer);
  game.proposal = null;
  if (agreed) return finishGame(game, null, 'draw', 'Draw. Both players accepted the draw offer.');
  game.quiet = 0;                                         // count another stretch of moves before the next offer
  startTurn(game);
  [game.blue, game.yellow].forEach(ph => sendTo(ph, { type: 'draw_declined', turn: game.turn, msLeft: TURN_MS, offersLeft: MAX_OFFERS - game.offers }));
  botTurn(game);
}

function timeUp(game) {
  if (game.over || game.proposal) return;
  const loser = game.turn;
  if (loser === 'b') game.blueThinkMs += TURN_MS; else game.yellowThinkMs += TURN_MS;
  const name = game.info[loser].name;
  finishGame(game, loser === 'b' ? 'y' : 'b', 'timeout', `${name} did not move within ${TURN_MS / 1000} seconds.`);
}

/** The page asks for the whole game again (after a lost connection or a doubt). */
function resync(phone) {
  const game = inGame.get(phone);
  if (game && !game.over) sendTo(phone, { type: 'state', game: snapshot(game, phone) });
}

function resign(phone) {
  const game = inGame.get(phone);
  if (!game || game.over) throw new Error('You are not in a game.');
  const color = colorOf(game, phone);
  finishGame(game, color === 'b' ? 'y' : 'b', 'resign', `${game.info[color].name} resigned.`);
}

async function finishGame(game, winnerColor, endReason, endText) {
  if (game.over) return;
  game.over = true;
  clearTimeout(game.timer);
  if (game.proposal) { clearTimeout(game.proposal.timer); game.proposal = null; }
  let saved = true;
  try { await matchService.recordResult(game, winnerColor, endReason, endText); }
  catch (err) { saved = false; console.error('Could not save the match:', err.message); }
  const winnerPhone = winnerColor === 'b' ? game.blue : winnerColor === 'y' ? game.yellow : null;
  let paid = null;                                           // PvP Ultra: pay the winner / return a drawn stake BEFORE telling the players
  if (game.ultra) {
    for (let i = 0; i < 3 && !paid; i++) {
      try { paid = await ultra.settle(game.id, winnerPhone); }
      catch (err) { console.error('PvP Ultra settle failed:', err.message); await sleep(500); }
    }
    if (paid) activeUltra.delete(game.id);                   // if it failed it stays "active" and recoverStale() finishes it later
  }
  for (const ph of [game.blue, game.yellow]) {
    const color = colorOf(game, ph);
    const money = game.ultra && !botPhones.has(ph)
      ? (paid ? { stake: game.ultra.stake, won: winnerPhone === ph ? paid.payout : 0, refunded: paid.refunded || 0, net: winnerPhone === ph ? +(paid.payout - game.ultra.stake).toFixed(2) : winnerPhone ? -game.ultra.stake : 0 }
              : { stake: game.ultra.stake, pending: true }) : null;
    sendTo(ph, { type: 'game_over', winner: winnerColor, result: !winnerColor ? 'draw' : color === winnerColor ? 'win' : 'loss', reason: endText, endReason,
                 mode: game.mode, division: game.division, saved, money });
    if (inGame.get(ph) === game) inGame.delete(ph);
  }
  if (game.eventMatchId) {
    eventGames.delete(game.eventMatchId);
    try { await eventService().onGameFinished(game.eventMatchId, winnerPhone, endReason); }
    catch (err) { console.error('Could not update the event:', err.message); }
  }
}

// ---------- system players: thinking and moving ----------
function botTurn(game) {
  if (game.over || game.starting || game.proposal || game.botBusy) return;
  const phone = game.turn === 'b' ? game.blue : game.yellow;
  if (!botPhones.has(phone)) return;
  game.botBusy = true;
  const side = game.turn === 'b' ? 1 : -1, moveNo = game.moveNo, began = Date.now();
  const strong = game.mode === 'ultra_engine' || (game.mode === 'event' && enginePhones.has(phone));
  const think = strong ? bots.think(E.fromRules(game.pos), side, ultraThinkMs(), { minMs: ultraThinkMs() * 0.6, capMs: Math.min(20000, TURN_MS - 8000) })
                       : bots.think(E.fromRules(game.pos), side, botThinkMs());
  think.then(async r => {
    // a short pause, so moves do not appear the instant the other player moves
    await sleep(Math.max(0, (strong ? 200 : 300 + Math.random() * 700) - (Date.now() - began)));
    game.botBusy = false;
    if (game.over || game.proposal || game.moveNo !== moveNo || game.turn !== (side > 0 ? 'b' : 'y')) return;
    let from, path;
    if (r && r.move) { from = E.toRC(r.move.from); path = r.move.path.map(E.toRC); }
    else { const m = R.genMoves(game.pos, game.turn)[0]; from = m.from; path = m.path; }
    try { playMove(phone, from, path); }
    catch (err) { console.error('System player could not move:', err.message); }
  }).catch(err => { game.botBusy = false; console.error('System player error:', err.message); });
}

/** How many players are online: everybody connected, plus the system players (who are always there). */
async function onlinePlayers() {
  if (botTotal === null) {
    const { rows } = await db.query('select count(*)::int as n from players where is_system and not is_engine');
    botTotal = rows[0].n;
  }
  return (botsOn() ? botTotal : 0) + sessions.size;
}

// ---------- PvP Ultra ----------
async function joinUltra(phone) {
  if (inGame.has(phone)) throw new Error('You are already in a game.');
  if (queued.has(phone)) return;
  if (challengeOf.has(phone)) throw new Error('Cancel your challenge first.');
  const u = ultra.terms();
  const bal = await ultra.balanceOf(phone);
  if (bal < u.stake) return sendTo(phone, { type: 'ultra_low_balance', stake: u.stake, balance: bal });
  if (inGame.has(phone) || queued.has(phone)) return;
  ultra.recoverStale(activeUltra).catch(() => {});
  const line = queues.get('ultra') || [];
  const opponent = line.find(x => x !== phone && isOnline(x) && !inGame.has(x));
  if (opponent) {
    queues.set('ultra', line.filter(x => x !== opponent)); queued.delete(opponent);
    clearTimeout(ultraTimers.get(opponent)); ultraTimers.delete(opponent); ultraOffers.delete(opponent);
    return startUltra('ultra', phone, opponent);
  }
  line.push(phone); queues.set('ultra', line); queued.set(phone, 'ultra');
  sendTo(phone, { type: 'queued', mode: 'ultra', stake: u.stake });
  ultraTimers.set(phone, setTimeout(() => ultraOffer(phone), ultraWaitMs()));
}

/** Nobody came: ASK the player whether to play the Camel Engine (a computer). Nothing is taken until they say yes. */
function ultraOffer(phone) {
  ultraTimers.delete(phone);
  if (queued.get(phone) !== 'ultra' || inGame.has(phone)) return;
  const u = ultra.terms();
  if (!ultraEngineOn()) { leaveQueue(phone); return sendTo(phone, { type: 'ultra_nobody', stake: u.stake }); }
  ultraOffers.add(phone);
  sendTo(phone, { type: 'ultra_offer', stake: u.stake, payout: u.payout, seconds: Math.round(ultraOfferMs() / 1000) });
  ultraTimers.set(phone, setTimeout(() => {                 // no answer: back to the home page, nothing charged
    ultraTimers.delete(phone);
    if (leaveQueue(phone)) sendTo(phone, { type: 'ultra_offer_expired' });
  }, ultraOfferMs()));
}

async function answerUltraEngine(phone, accept) {
  if (!ultraOffers.has(phone) || queued.get(phone) !== 'ultra') throw new Error('That offer is no longer open.');
  if (!accept) { leaveQueue(phone); return sendTo(phone, { type: 'queue_cancelled' }); }
  if (!ultraEngineOn()) { leaveQueue(phone); return sendTo(phone, { type: 'ultra_nobody', stake: ultra.terms().stake }); }
  // a human may have arrived while the question was open
  const line = queues.get('ultra') || [];
  const human = line.find(x => x !== phone && isOnline(x) && !inGame.has(x));
  leaveQueue(phone);
  if (human) { queues.set('ultra', (queues.get('ultra') || []).filter(x => x !== human)); queued.delete(human); clearTimeout(ultraTimers.get(human)); ultraTimers.delete(human); ultraOffers.delete(human); return startUltra('ultra', phone, human); }
  const busy = [...botPhones].filter(ph => inGame.has(ph));
  const eng = await ultra.pickEngine(busy);
  if (!eng) return sendTo(phone, { type: 'ultra_nobody', stake: ultra.terms().stake });
  botPhones.add(eng.phone_number);
  return startUltra('ultra_engine', phone, eng.phone_number);
}

/** Takes the stakes (all together or none), then starts the game. A game that cannot start gives the money back. */
async function startUltra(mode, a, b) {
  const gameRef = crypto.randomUUID();
  const humans = mode === 'ultra' ? [a, b] : [a];
  let t;
  try { t = await ultra.startStakes({ gameRef, mode, blue: a, yellow: b, humans }); }
  catch (err) {
    if (err.lowPhone) {
      const u = ultra.terms();
      sendTo(err.lowPhone, { type: 'ultra_low_balance', stake: u.stake, balance: await ultra.balanceOf(err.lowPhone) });
      const other = humans.find(x => x !== err.lowPhone);
      if (other && mode === 'ultra' && isOnline(other)) return joinUltra(other);       // the other player keeps searching
      return;
    }
    throw err;
  }
  activeUltra.add(gameRef);
  try { await startGame(mode, null, a, b, { gameId: gameRef, ultra: { stake: t.stake, payout: t.payout, fee: t.fee } }); }
  catch (err) { activeUltra.delete(gameRef); await ultra.refundGame(gameRef, 'PvP Ultra game could not start: stake returned').catch(() => {}); throw err; }
}

// ---------- event matches ----------
/** A player opened their event match page. When both players are there, the game starts. */
async function eventJoin(phone, matchId) {
  matchId = Number(matchId);
  if (!Number.isInteger(matchId)) throw new Error('That match is not valid.');
  const existing = inGame.get(phone);
  if (existing && existing.eventMatchId === matchId) return resync(phone);        // came back to the running game
  if (existing) throw new Error('Finish your current game first.');
  const m = await eventService().getReadyMatchFor(phone, matchId);
  leaveQueue(phone); cancelChallenge(phone);
  if (!eventPresence.has(matchId)) eventPresence.set(matchId, new Set());
  const here = eventPresence.get(matchId);
  here.add(phone);
  const other = m.a_phone === phone ? m.b_phone : m.a_phone;
  const { rows: [o] } = await db.query('select * from players where phone_number = $1', [other]);
  const oEng = o.is_engine === true;                       // an engine opponent is always there
  if (oEng) here.add(other);
  sendTo(phone, { type: 'event_waiting', matchId, title: m.title, roundLabel: m.round_label, deadlineAt: m.deadline_at, opponent: publicPlayer(o), opponentHere: here.has(other) });
  if (here.has(other)) sendTo(other, { type: 'event_opponent_here', matchId });
  if (!(here.has(m.a_phone) && here.has(m.b_phone))) return;
  const up = ph => isOnline(ph) || (oEng && ph === other);
  if (!up(m.a_phone) || !up(m.b_phone) || inGame.has(m.a_phone) || inGame.has(m.b_phone)) return;
  const playing = await eventService().markPlaying(matchId);
  if (!playing) return;
  here.clear(); eventPresence.delete(matchId);
  // after a level result the colours swap on each replay
  await startGame('event', null, playing.a_phone, playing.b_phone, {
    eventMatchId: matchId, aIsBlue: playing.attempts % 2 === 0, eventInfo: { title: m.title, roundLabel: m.round_label, matchId }
  });
}

const eventPresent = matchId => new Set(eventPresence.get(Number(matchId)) || []);
const hasEventGame = matchId => eventGames.has(Number(matchId));

// ---------- shutting down (used by tests) ----------
function reset() {
  for (const g of new Set(inGame.values())) { clearTimeout(g.timer); if (g.proposal) clearTimeout(g.proposal.timer); }
  for (const c of challenges.values()) clearTimeout(c.timer);
  for (const t of botTimers.values()) clearTimeout(t);
  for (const t of ultraTimers.values()) clearTimeout(t);
  ultraTimers.clear(); ultraOffers.clear(); activeUltra.clear();
  botTimers.clear(); enginePhones.clear(); botTotal = null;
  eventPresence.clear(); eventGames.clear();
  sessions.clear(); queues.clear(); queued.clear(); inGame.clear(); challenges.clear(); challengeOf.clear();
}

module.exports = { onlinePlayers, notify, eventJoin, eventPresent, hasEventGame, connect, disconnect, joinQueue, joinUltra, answerUltraEngine, activeUltra, leaveQueue, challenge, answerChallenge, cancelChallenge, playMove, answerDraw, resign, resync, reset, TURN_MS, isOnline };

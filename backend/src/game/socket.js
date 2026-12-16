/*
 * socket.js
 * The WebSocket door of the game server: ws://localhost:7000/ws
 *
 * The first message must be { type: 'auth', token } with the same login token the website uses.
 * After that the page can send:
 *   { type: 'queue' }                         look for a Division opponent
 *   { type: 'cancel_queue' }
 *   { type: 'challenge', playerId }           challenge a friend by their 8-digit ID
 *   { type: 'cancel_challenge' }
 *   { type: 'accept', challengeId } / { type: 'decline', challengeId }
 *   { type: 'move', from: [r, c], path: [[r, c], ...] }
 *   { type: 'event_join', matchId }           open my event match (when both players are there, the game starts)
 *   { type: 'resign' }
 *   { type: 'sync' }                          send me the whole game again
 * Replies are described in GAME_SERVER.md.
 */
const { WebSocketServer } = require('ws');
const { verifyToken } = require('../utils/token');
const db = require('../config/db');
const gm = require('./gameManager');

function attach(server) {
  const allowed = (process.env.FRONTEND_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  const wss = new WebSocketServer({
    server, path: '/ws', maxPayload: 4 * 1024,
    // Only your own website may open a connection from a browser.
    verifyClient: ({ origin }) => !origin || allowed.includes(origin) || process.env.NODE_ENV !== 'production' && allowed.length === 0
  });

  wss.on('connection', ws => {
    let phone = null, busy = Promise.resolve(), tokens = 20, lastFill = Date.now();
    const err = message => { if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'error', message })); };
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    const authTimer = setTimeout(() => { if (!phone) ws.close(4001, 'auth timeout'); }, 5000);

    ws.on('message', raw => {
      // at most about 10 messages a second per connection
      const now = Date.now(); tokens = Math.min(20, tokens + (now - lastFill) / 100); lastFill = now;
      if (tokens < 1) return err('Slow down.');
      tokens -= 1;
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch (e) { return err('Bad message.'); }
      if (!msg || typeof msg.type !== 'string') return err('Bad message.');
      // Messages from one player are handled one after the other.
      busy = busy.then(() => handle(msg)).catch(e => err(e && e.message ? e.message : 'Something went wrong.'));
    });

    async function handle(msg) {
      if (!phone) {
        if (msg.type !== 'auth') throw new Error('Log in first.');
        let p;
        try { p = verifyToken(String(msg.token || '')); } catch (e) { ws.close(4401, 'bad token'); return; }
        const { rows } = await db.query('select email_verified from players where phone_number = $1', [p]);
        if (!rows[0] || !rows[0].email_verified) { ws.close(4401, 'no account'); return; }
        clearTimeout(authTimer);
        phone = p;
        return gm.connect(phone, ws);
      }
      switch (msg.type) {
        case 'queue': return gm.joinQueue(phone);
        case 'cancel_queue': gm.leaveQueue(phone); return ws.send(JSON.stringify({ type: 'queue_cancelled' }));
        case 'ultra_queue': return gm.joinUltra(phone);
        case 'ultra_engine': return gm.answerUltraEngine(phone, !!msg.accept);
        case 'challenge': return gm.challenge(phone, msg.playerId);
        case 'cancel_challenge': return gm.cancelChallenge(phone);
        case 'accept': return gm.answerChallenge(phone, String(msg.challengeId), true);
        case 'decline': return gm.answerChallenge(phone, String(msg.challengeId), false);
        case 'move': return gm.playMove(phone, msg.from, msg.path);
        case 'draw_answer': return gm.answerDraw(phone, !!msg.accept);
        case 'event_join': return gm.eventJoin(phone, msg.matchId);
        case 'resign': return gm.resign(phone);
        case 'sync': return gm.resync(phone);
        default: throw new Error('Unknown message.');
      }
    }

    ws.on('close', () => { clearTimeout(authTimer); if (phone) gm.disconnect(phone, ws); });
    ws.on('error', () => {});
  });

  // Drop connections that stopped answering (closed laptop, lost signal).
  const beat = setInterval(() => {
    wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); });
  }, 25000);
  wss.on('close', () => clearInterval(beat));
  return wss;
}

module.exports = { attach };

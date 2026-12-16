/*
 * play.js
 * An online match. The game server is the referee; this page only draws the board and sends moves.
 *
 *   play.html?mode=division      look for an opponent in my division
 *   play.html?challenge=12345678 challenge the player with that ID
 *   play.html?accept=<id>        accept a challenge I received on the home page
 *   play.html?event=<matchId>    open my Sunday Special / event match (the game starts when both players are here)
 *   play.html                    come back to a game that is already running
 *
 * All messages are described in backend/GAME_SERVER.md.
 */
(() => {
  const R = DraughtsRules;
  const { N } = R;
  const CELL = 100 / N, STEP = 240;
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  let ws = null, ready = false, wantClose = false, retry = 0, chain = null;
  let g = null, pos = null, you = null, turn = 'b', legal = [], selected = null, last = null, busy = false, over = false, flipped = false;
  let ultraCfg = {}, deadline = 0, turnSeconds = 30, clockTimer = null, queue = Promise.resolve();
  let started = true, cdTimer = null, evMatchId = null, waitTimer = null;
  let paused = false, pausedLeft = 0, quiet = 0, drawAfter = 50, drawTimer = null;   // paused = a draw offer is open                        // started = false during the 3, 2, 1 countdown
  const els = new Map();

  function toast(t) { const e = $('toast'); e.textContent = t; e.classList.add('show'); clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('show'), 2800); }
  const initials = n => String(n || '?').replace(/[^A-Za-z ]/g, '').split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  function photo(img, ini, url, name) {
    ini.textContent = initials(name); ini.hidden = false; img.hidden = true;
    if (!url) return;
    img.onload = () => { img.hidden = false; ini.hidden = true; }; img.onerror = () => { img.hidden = true; ini.hidden = false; }; img.src = url;
  }

  // ---------- the cover on top of the board (searching, waiting, result) ----------
  function cover({ title, text = '', spin = false, again = false, home = false, cancel = false, events = false, offer = false, wallet = false }) {
    $('over').hidden = false; $('overT').textContent = title; $('overP').textContent = text; $('spin').hidden = !spin;
    $('overBtn').hidden = !again; $('homeBtn').hidden = !(home || events); $('cancelBtn').hidden = !cancel;
    $('homeBtn').href = events ? 'events.html' : 'home.html'; $('homeBtn').textContent = events ? 'Back to events' : 'Back to home';
    $('engYes').hidden = !offer; $('engNo').hidden = !offer; $('walletBtn').hidden = !wallet;
    $('overBtns').hidden = !(again || home || cancel || events || offer || wallet);
  }
  const uncover = () => { $('over').hidden = true; };

  // ---------- event match: waiting for the other player ----------
  const clockText = iso => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });
  function eventWaiting(m) {
    evMatchId = m.matchId; clearInterval(waitTimer);
    const who = m.opponent ? m.opponent.name : 'your opponent';
    const tick = () => {
      const s = Math.max(0, Math.ceil((new Date(m.deadlineAt) - Date.now()) / 1000));
      cover({ title: `Waiting for ${who}`, text: `${m.title} · ${m.roundLabel}. The game starts as soon as both of you are here. If ${who} does not arrive within ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} (by ${clockText(m.deadlineAt)}), you win by forfeit. Keep this page open.`, spin: true, events: true });
    };
    tick(); waitTimer = setInterval(tick, 1000);
  }

  // ---------- connection ----------
  function connect() {
    if (!CamelAPI.requireLogin()) return;
    ws = new WebSocket(CamelAPI.WS_URL);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: CamelAPI.getToken() }));
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (x) { return; } queue = queue.then(() => handle(m)).catch(err => console.error(err)); };
    ws.onclose = ev => {
      ready = false;
      if (wantClose || over) return;
      if (ev.code === 4401) { CamelAPI.logout(); return; }
      if (g) $('hint').textContent = 'Connection lost. Reconnecting…';
      else if (!g) cover({ title: 'Cannot reach the game server', text: 'Retrying…', spin: true });
      setTimeout(connect, Math.min(5000, 600 * ++retry));
    };
  }
  const send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };

  async function handle(m) {
    switch (m.type) {
      case 'ready': {
        retry = 0; ready = true;
        if (m.inGame) break;                                   // the server sends the game next
        if (params.get('mode') === 'ultra') {
          ultraCfg = m.ultra || {};
          cover({ title: 'PvP Ultra: looking for an opponent', text: `Stake GHS ${ultraCfg.stake}. Nothing is taken until a game starts.`, spin: true, cancel: true }); send({ type: 'ultra_queue' });
        } else if (params.get('mode') === 'division') { cover({ title: 'Looking for an opponent', text: `Division ${m.division}. You are matched with someone in your own division.`, spin: true, cancel: true }); send({ type: 'queue' }); }
        else if (params.get('challenge')) { send({ type: 'challenge', playerId: params.get('challenge') }); cover({ title: 'Sending your challenge…', spin: true, cancel: true }); }
        else if (params.get('accept')) send({ type: 'accept', challengeId: params.get('accept') });
        else if (params.get('event')) { evMatchId = Number(params.get('event')); cover({ title: 'Opening your event match…', spin: true, events: true }); send({ type: 'event_join', matchId: evMatchId }); }
        else cover({ title: 'No game in progress', text: 'Go back to the home page to start one.', home: true });
        break;
      }
      case 'queued': break;
      case 'ultra_low_balance': cover({ title: 'Not enough balance', text: `PvP Ultra needs GHS ${m.stake.toFixed(2)} in your wallet. You have GHS ${Number(m.balance).toFixed(2)}.`, home: true, wallet: true }); break;
      case 'ultra_offer': {
        // nobody else is searching: the player decides whether to play the Camel Engine (a computer)
        cover({ title: 'No player is searching in PvP Ultra', text: `Nobody else is looking for a PvP Ultra game right now. Do you want to play the Camel Engine instead? It is a computer, not a person, and it plays very strongly. You stake GHS ${m.stake.toFixed(2)}; if you win you get GHS ${m.payout.toFixed(2)}, if you lose the stake is gone. Nothing is taken until you say yes.`, offer: true });
        break;
      }
      case 'ultra_nobody': cover({ title: 'No player is searching', text: 'Nobody else is looking for a PvP Ultra game right now. Nothing was charged. Please try again in a moment.', home: true }); break;
      case 'ultra_offer_expired': cover({ title: 'Offer closed', text: 'You did not answer in time, so the search was cancelled. Nothing was charged.', home: true }); break;
      case 'event_waiting': eventWaiting(m); break;
      case 'event_opponent_here': toast('Your opponent is here. The game starts now.'); break;
      case 'event_update': toast(m.text); break;
      case 'queue_cancelled': cover({ title: 'Search cancelled', home: true, again: true }); break;
      case 'challenge_sent': cover({ title: `Waiting for ${m.to.name}`, text: 'They have 30 seconds to accept.', spin: true, cancel: true }); break;
      case 'challenge_ended': {
        const why = { declined: 'declined your challenge.', expired: 'did not answer in time.', cancelled: 'The challenge was cancelled.', offline: 'went offline.' }[m.reason] || 'The challenge ended.';
        if (!g) cover({ title: 'No game', text: m.reason === 'cancelled' ? why : 'The other player ' + why, home: true });
        break;
      }
      case 'state': loadState(m.game); break;
      case 'go': begin(m); break;
      case 'draw_offer': showDraw(m); break;
      case 'draw_waiting': $('drawYes').disabled = true; $('drawNo').disabled = true; $('drawP').textContent = 'You accepted. Waiting for your opponent\u2026'; break;
      case 'draw_declined': hideDraw(); turn = m.turn; quiet = 0; showQuiet(); setTurn(); setClock(m.msLeft); render();
        toast(m.offersLeft > 0 ? 'Draw declined. You can be offered one more.' : 'Draw declined. The next time will be a compulsory draw.'); break;
      case 'move': await onMove(m); break;
      case 'game_over': onGameOver(m); break;
      case 'error':
        if (g && !over) { toast(m.message); send({ type: 'sync' }); }
        else if (!g) cover({ title: 'Cannot start', text: m.message, home: true });
        break;
    }
  }

  // ---------- board labels (reversed when I play Yellow, so I always sit at the bottom) ----------
  function labels() {
    const rank = i => (flipped ? i + 1 : N - i), file = i => String.fromCharCode(65 + (flipped ? N - 1 - i : i));
    $('ranks').innerHTML = Array.from({ length: N }, (_, i) => `<span>${rank(i)}</span>`).join('');
    $('files').innerHTML = Array.from({ length: N }, (_, i) => `<span>${file(i)}</span>`).join('');
    $('board').classList.toggle('flip', flipped);
  }

  // ---------- a whole game from the server ----------
  function loadState(game) {
    g = game; you = g.you; over = false; chain = null; selected = null; busy = false; last = null;
    flipped = you === 'y'; labels();
    pos = { grid: Array.from({ length: N }, () => Array(N).fill(null)), pieces: g.pieces.map(p => ({ ...p })) };
    pos.pieces.forEach(p => { if (p.alive) pos.grid[p.r][p.c] = p; });
    els.forEach(e => e.remove()); els.clear();
    $('log').innerHTML = ''; $('logEmpty').hidden = false; g.log.forEach(addLog);
    quiet = g.quietMoves || 0; drawAfter = g.drawAfter || 50; showQuiet(); hideDraw();
    turn = g.turn; turnSeconds = g.turnSeconds; $('limit').textContent = turnSeconds; setClock(g.msLeft);
    const opp = you === 'b' ? 'y' : 'b';
    const me = g.players[you], ot = g.players[opp];
    $('meName').textContent = me.name + ' (you)'; $('oppName').textContent = ot.name;
    $('meMeta').textContent = 'ID ' + me.playerId + (g.mode !== 'friendly' ? ' · Div ' + me.division : '');
    $('oppMeta').textContent = 'ID ' + ot.playerId + (g.mode !== 'friendly' ? ' · Div ' + ot.division : '');
    $('meDot').className = 'dot ' + you; $('oppDot').className = 'dot ' + opp;
    photo($('meImg'), $('meIni'), me.profilePictureUrl, me.name); photo($('oppImg'), $('oppIni'), ot.profilePictureUrl, ot.name);
    clearInterval(waitTimer);
    if (g.event) evMatchId = g.event.matchId;
    $('modeTag').textContent = g.mode === 'ultra' ? `PvP Ultra · GHS ${g.ultra ? g.ultra.stake : ''}` : g.mode === 'ultra_engine' ? 'PvP Ultra · against the Camel Engine (computer)' : g.mode === 'division' ? `Division ${g.division} match` : g.mode === 'event' && g.event ? `${g.event.title} · ${g.event.roundLabel}` : 'Friendly match';
    $('resignBtn').disabled = false;
    started = !(g.startsInMs > 0);
    clearInterval(cdTimer);
    if (started) { uncover(); hidePreview(); } else countdown(g.startsInMs, g.countdownMs || 0, g.opponent);
    if (g.draw) { showDraw({ offer: g.draw.offer, of: 2, quietMoves: quiet, answerMs: g.draw.answerMs, lastOffer: g.draw.offer >= 2 }); if (g.draw.answered) { $('drawYes').disabled = true; $('drawNo').disabled = true; } }
    drawClock();
    history.replaceState(null, '', 'play.html');               // a refresh now returns to this game
    setTurn(); render();
  }
  function setTurn() { legal = !over && started && turn === you ? R.genMoves(pos, you) : []; }

  // ---------- before the game: opponent profile, then 3, 2, 1 ----------
  function hidePreview() { $('pvWrap').hidden = true; }
  function countdown(ms, countMs, opponent) {
    const endAt = Date.now() + ms;
    const evTitle = g && g.event ? `<div class="evbadge">${CamelProfile.esc(g.event.title)} · ${CamelProfile.esc(g.event.roundLabel)}</div>` : '';
    if (opponent && ms > countMs) $('pvBody').innerHTML = evTitle + CamelProfile.html(opponent);
    const tick = () => {
      const left = endAt - Date.now();
      if (left > countMs && opponent) {                          // the preview: who am I about to play
        $('pvWrap').hidden = false;
        $('pvCount').innerHTML = `Game starts in <b>${Math.ceil((left - countMs) / 1000)}</b>`;
        cover({ title: 'Get ready', text: 'Your opponent is shown on screen.' });
        return;
      }
      hidePreview();
      cover({ title: left > 0 ? String(Math.ceil(left / 1000)) : 'Go!', text: 'Get ready. Your move clock starts when the countdown ends.' });
    };
    tick(); clearInterval(cdTimer); cdTimer = setInterval(tick, 100);
  }
  function begin(m) {                                          // the server says: go
    started = true; clearInterval(cdTimer); hidePreview(); if (!over) uncover();
    turn = m.turn; setTurn(); setClock(m.msLeft); render();
  }

  // ---------- the clock ----------
  function setClock(ms) { deadline = Date.now() + ms; clearInterval(clockTimer); clockTimer = setInterval(drawClock, 200); drawClock(); }
  function drawClock() {
    const left = over ? 0 : !started ? turnSeconds * 1000 : paused ? pausedLeft : Math.max(0, deadline - Date.now()), pct = Math.min(100, left / (turnSeconds * 1000) * 100);
    for (const [who, side] of [['me', you], ['opp', you === 'b' ? 'y' : 'b']]) {
      const active = !over && started && turn === side;
      $(who === 'me' ? 'pMe' : 'pOpp').classList.toggle('active', active);
      $(who === 'me' ? 'pMe' : 'pOpp').classList.toggle('low', active && left <= 10000);
      $(who + 'Clock').style.width = (active ? pct : 0) + '%';
      $(who + 'Secs').textContent = active ? Math.ceil(left / 1000) : '';
    }
  }

  // ---------- draw offers ----------
  function showQuiet() { $('quiet').textContent = quiet; $('quietMax').textContent = drawAfter; $('drawAfter').textContent = drawAfter; }
  function showDraw(m) {
    paused = true; pausedLeft = turnSeconds * 1000; busy = false; selected = null; chain = null; setTurn();
    $('drawBox').hidden = false; $('drawYes').disabled = false; $('drawNo').disabled = false;
    $('drawT').textContent = `Draw offer ${m.offer} of ${m.of}`;
    $('drawP').textContent = `${m.quietMoves || drawAfter} moves have passed with no capture. Do both of you accept a draw?` +
      (m.lastOffer ? ' If either of you declines, the next time will be a compulsory draw.' : '');
    const endAt = Date.now() + (m.answerMs || 15000);
    clearInterval(drawTimer);
    drawTimer = setInterval(() => { $('drawSecs').textContent = Math.max(0, Math.ceil((endAt - Date.now()) / 1000)) + 's'; }, 250);
    $('hint').textContent = 'Draw offer: the move clock is stopped.'; drawClock(); render();
  }
  function hideDraw() { paused = false; clearInterval(drawTimer); $('drawBox').hidden = true; }
  $('drawYes').addEventListener('click', () => send({ type: 'draw_answer', accept: true }));
  $('drawNo').addEventListener('click', () => send({ type: 'draw_answer', accept: false }));

  // ---------- my moves ----------
  const mustCapture = () => legal.length > 0 && legal[0].caps.length > 0;
  function hopsOf() {
    const h = chain ? chain.h : 0;
    const pool = chain ? chain.cands : (selected ? legal.filter(m => m.id === selected.id) : []);
    return { pool: R.preferContinuing(pool, h), h };
  }
  $('board').addEventListener('click', e => {
    if (!g || over || busy || !started || paused || turn !== you) return;
    const rect = $('board').getBoundingClientRect();
    let c = Math.floor((e.clientX - rect.left) / rect.width * N), r = Math.floor((e.clientY - rect.top) / rect.height * N);
    if (flipped) { r = N - 1 - r; c = N - 1 - c; }
    if (!R.inb(r, c)) return;
    const { pool, h } = hopsOf();
    const hit = pool.filter(m => m.path[h] && m.path[h][0] === r && m.path[h][1] === c);
    if (hit.length) { hop(hit); return; }
    if (chain) { toast('Keep capturing with the same piece. Tap a green square.'); return; }
    const p = pos.grid[r][c];
    if (p && p.color === you) {
      if (legal.some(m => m.id === p.id)) selected = p;
      else { selected = null; toast(mustCapture() ? 'You must capture. Use a pulsing piece.' : 'That piece has no moves.'); }
    } else selected = null;
    render();
  });

  function hop(hit) {
    busy = true;
    const m0 = hit[0], p = pos.pieces[m0.id];
    if (!chain) { chain = { p, from: [p.r, p.c], h: 0, caps: [], path: [] }; pos.grid[p.r][p.c] = null; }
    chain.cands = hit;
    const h = chain.h, [r, c] = m0.path[h];
    if (m0.caps[h] !== undefined) { pos.pieces[m0.caps[h]].dying = true; chain.caps.push(m0.caps[h]); }
    p.r = r; p.c = c; chain.path.push([r, c]); chain.h = h + 1;
    last = { from: chain.from, to: [r, c] }; selected = p;
    render();
    setTimeout(() => {
      if (!chain || chain.p !== p) return;
      if (m0.path.length > chain.h) { busy = false; render(); } else finish();
    }, STEP);
  }
  function finish() {
    const { p, from, caps, path } = chain;
    caps.forEach(id => { pos.pieces[id].dying = false; });
    R.completeMove(pos, p, caps);
    quiet = caps.length ? 0 : quiet + 1; showQuiet();
    send({ type: 'move', from, path });                         // the server checks it and tells both players
    chain = null; selected = null; busy = false; turn = you === 'b' ? 'y' : 'b'; legal = [];
    setClock(turnSeconds * 1000);
    render();
  }

  // ---------- a move the server announces ----------
  function onMove(m) {
    return new Promise(resolve => {
      if (m.color !== you) { quiet = m.caps.length ? 0 : quiet + 1; showQuiet(); }
      if (m.color === you) {                                    // my own move came back as confirmed
        addLog({ n: m.moveNo, color: m.color, from: m.from, path: m.path, caps: m.caps.length });
        turn = m.turn; setTurn(); setClock(m.msLeft); render(); resolve(); return;
      }
      busy = true;
      const p = pos.grid[m.from[0]][m.from[1]];
      if (!p) { send({ type: 'sync' }); busy = false; resolve(); return; }
      pos.grid[p.r][p.c] = null;
      let i = 0;
      (function stepHop() {
        const [r, c] = m.path[i];
        if (m.caps[i] !== undefined) pos.pieces[m.caps[i]].dying = true;
        p.r = r; p.c = c; last = { from: m.from, to: [r, c] };
        render();
        i++;
        setTimeout(() => {
          if (i < m.path.length) return stepHop();
          m.caps.forEach(id => { pos.pieces[id].dying = false; });
          R.completeMove(pos, p, m.caps);
          addLog({ n: m.moveNo, color: m.color, from: m.from, path: m.path, caps: m.caps.length });
          busy = false; turn = m.turn; setTurn(); setClock(m.msLeft); render(); resolve();
        }, STEP);
      })();
    });
  }

  function addLog(m) {
    const cap = m.caps, li = document.createElement('li');
    li.innerHTML = `<span class="n">${m.n}</span><span class="dot ${m.color}" style="width:12px;height:12px;align-self:center"></span><span>${R.sq(m.from)} ${m.path.map(R.sq).join(cap ? ' × ' : ' – ')}</span>${cap ? `<span class="cap">+${cap}</span>` : ''}`;
    $('log').prepend(li); $('logEmpty').hidden = true;
  }

  // ---------- the end ----------
  function onGameOver(m) {
    hideDraw(); over = true; busy = false; chain = null; selected = null; legal = []; clearInterval(clockTimer); drawClock();
    $('resignBtn').disabled = true;
    const win = m.result === 'win', draw = m.result === 'draw';
    let extra = '';
    if (m.mode === 'division') extra = ` This match counts toward your ranking in Division ${m.division}${draw ? ' (a draw is not a win)' : ''}. Promotions are done at the start of every month.`;
    if (m.mode === 'event') extra = m.endReason === 'draw' ? ' The match was level, so it will be replayed with the colours swapped. Open it again from the Events page.' : ' Open the Events page to follow the event.';
    if (m.money) {
      const mo = m.money;
      if (mo.pending) extra += ` Your result is being settled: check your wallet in a minute.`;
      else if (mo.won) extra += ` You won GHS ${mo.won.toFixed(2)} (stake GHS ${mo.stake.toFixed(2)}). It is in your wallet.`;
      else if (mo.refunded) extra += ` Your stake of GHS ${mo.refunded.toFixed(2)} was returned to your wallet.`;
      else extra += ` You lost your stake of GHS ${mo.stake.toFixed(2)}.`;
    }
    if (m.saved === false) extra += ' (The result could not be saved. Please tell support.)';
    hidePreview(); clearInterval(cdTimer);
    cover({ title: draw ? (m.mode === 'event' ? 'Level: replay' : 'Draw') : win ? 'You win!' : 'You lose', text: m.reason + extra, again: m.mode === 'division' || m.mode === 'ultra' || m.mode === 'ultra_engine', home: m.mode !== 'event', events: m.mode === 'event' });
    $('hint').textContent = 'Game over.'; render();
  }

  // ---------- drawing ----------
  function render() {
    if (!pos) return;
    const hl = [];
    const cellDiv = (cls, r, c) => `<div class="cell ${cls}" style="left:${c * CELL}%;top:${r * CELL}%"></div>`;
    if (last) hl.push(cellDiv('last', last.from[0], last.from[1]), cellDiv('last', last.to[0], last.to[1]));
    if (selected) {
      hl.push(cellDiv('sel', selected.r, selected.c));
      const seen = new Set(), { pool, h } = hopsOf();
      pool.forEach(m => {
        if (!m.path[h]) return;
        const [r, c] = m.path[h], k = r * N + c;
        if (seen.has(k)) return; seen.add(k);
        hl.push(cellDiv('dest' + (m.caps[h] !== undefined ? ' cap' : ''), r, c));
      });
    }
    $('hlLayer').innerHTML = hl.join('');
    const mustIds = new Set(!over && !busy && !chain && turn === you && mustCapture() ? legal.map(m => m.id) : []);
    for (const p of pos.pieces) {
      let el = els.get(p.id);
      if (!el) { el = document.createElement('div'); el.innerHTML = '<i></i>'; $('pcLayer').appendChild(el); els.set(p.id, el); }
      el.style.left = p.c * CELL + '%'; el.style.top = p.r * CELL + '%';
      el.className = `piece ${p.color}${p.king ? ' k' : ''}${mustIds.has(p.id) ? ' must' : ''}${p.alive ? '' : ' gone'}${p.dying ? ' dying' : ''}`;
      if (!p.alive && !el.dataset.rm) { el.dataset.rm = 1; setTimeout(() => { el.remove(); els.delete(p.id); }, 320); }
    }
    const opp = you === 'b' ? 'y' : 'b';
    $('meNum').textContent = R.piecesLeft(pos, you); $('oppNum').textContent = R.piecesLeft(pos, opp);
    $('turnDot').className = 'dot ' + turn;
    const mine = turn === you;
    $('turnText').textContent = over ? 'Game over' : mine ? 'Your move' : g.players[opp].name + ' to move';
    const h = $('hint'); h.className = 'hint';
    if (over) h.textContent = '';
    else if (!started) h.textContent = 'Get ready…';
    else if (paused) h.textContent = 'Draw offer: the move clock is stopped.';
    else if (!mine) h.textContent = 'Waiting for your opponent…';
    else if (busy) h.textContent = 'Moving…';
    else if (chain) { h.textContent = 'Capture not finished. Keep going with the same piece.'; h.classList.add('warn'); }
    else if (mustCapture()) { h.textContent = 'Capture is compulsory. Pick a pulsing piece.'; h.classList.add('warn'); }
    else h.textContent = `Tap a piece, then a green square. You have ${turnSeconds} seconds.`;
  }

  // ---------- buttons ----------
  $('resignBtn').addEventListener('click', () => { if (g && !over && confirm('Resign this match? You will lose it.')) send({ type: 'resign' }); });
  $('cancelBtn').addEventListener('click', () => {
    if (params.get('mode') === 'division') send({ type: 'cancel_queue' });
    else if (params.get('mode') === 'ultra') { send({ type: 'cancel_queue' }); wantClose = true; location.href = 'home.html'; }
    else { send({ type: 'cancel_challenge' }); wantClose = true; location.href = 'home.html'; }
  });
  $('pvLeave').addEventListener('click', () => { if (g && !over && confirm('Resign before the game even starts? You will lose it.')) send({ type: 'resign' }); });
  $('overBtn').addEventListener('click', () => { wantClose = true; location.href = 'play.html?mode=' + (g && String(g.mode).startsWith('ultra') ? 'ultra' : 'division'); });
  $('engYes').addEventListener('click', () => { $('engYes').disabled = true; cover({ title: 'Starting your game against the Camel Engine…', spin: true }); send({ type: 'ultra_engine', accept: true }); });
  $('engNo').addEventListener('click', () => { send({ type: 'ultra_engine', accept: false }); wantClose = true; location.href = 'home.html'; });
  window.addEventListener('pagehide', () => { wantClose = true; });

  labels(); connect();
})();

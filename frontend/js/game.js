/*
 * game.js
 * Front end for the draughts page: board drawing, clicks, move animation,
 * wallet panel and move log. All rules come from game-rules.js.
 */
(() => {
  const R = DraughtsRules;
  const { N } = R;
  const CELL = 100 / N, STEP = 240;
  const $ = id => document.getElementById(id);
  const money = n => n.toFixed(2);

  let pos, turn, busy, chain = null, selected = null, legal = [], last = null, over = false;
  let moveNo = 0, balance = 250, stake = 20, staked = false;
  const els = new Map();

  // Board labels
  $('ranks').innerHTML = Array.from({ length: N }, (_, i) => `<span>${N - i}</span>`).join('');
  $('files').innerHTML = Array.from({ length: N }, (_, i) => `<span>${String.fromCharCode(65 + i)}</span>`).join('');

  function toast(t) {
    const e = $('toast');
    e.textContent = t; e.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => e.classList.remove('show'), 2600);
  }

  function newGame() {
    pos = R.newPosition();
    els.forEach(e => e.remove()); els.clear();
    turn = 'b'; busy = false; chain = null; selected = null; last = null; over = false; moveNo = 0;
    $('log').innerHTML = ''; $('logEmpty').hidden = false; $('over').hidden = true;
    staked = false;
    if (balance < stake) toast('Balance too low for a GHS ' + money(stake) + ' stake. Deposit first.');
    else { balance -= stake; staked = true; }
    legal = R.genMoves(pos, turn);
    render();
  }

  const mustCapture = () => legal.length > 0 && legal[0].caps.length > 0;

  // Squares the player can tap right now: first hop, or the next hop of a capture in progress.
  function hopsOf() {
    const h = chain ? chain.h : 0;
    const pool = chain ? chain.cands : (selected ? legal.filter(m => m.id === selected.id) : []);
    return { pool: R.preferContinuing(pool, h), h };
  }

  $('board').addEventListener('click', e => {
    if (over || busy) return;
    const rect = $('board').getBoundingClientRect();
    const c = Math.floor((e.clientX - rect.left) / rect.width * N);
    const r = Math.floor((e.clientY - rect.top) / rect.height * N);
    if (!R.inb(r, c)) return;
    const { pool, h } = hopsOf();
    const hit = pool.filter(m => m.path[h] && m.path[h][0] === r && m.path[h][1] === c);
    if (hit.length) { hop(hit); return; }
    if (chain) { toast('Keep capturing with the same piece. Tap a green square.'); return; }
    const p = pos.grid[r][c];
    if (p && p.color === turn) {
      if (legal.some(m => m.id === p.id)) selected = p;
      else { selected = null; toast(mustCapture() ? 'You must capture. Use a pulsing piece.' : 'That piece has no moves.'); }
    } else selected = null;
    render();
  });

  // One hop at a time. A capture that has started must be finished by the same piece.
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
      if (m0.path.length > chain.h) { busy = false; render(); }
      else finish();
    }, STEP);
  }

  function finish() {
    const { p, from, caps, path } = chain;
    caps.forEach(id => { pos.pieces[id].dying = false; });
    R.completeMove(pos, p, caps);
    addLog(p.color, from, { path, caps });
    chain = null; selected = null; busy = false;
    turn = turn === 'b' ? 'y' : 'b';
    legal = R.genMoves(pos, turn);
    const result = R.checkGameOver(pos, turn, legal);
    if (result) endGame(result.winner, result.reason);
    render();
  }

  function addLog(color, from, m) {
    moveNo++;
    const cap = m.caps.length;
    const li = document.createElement('li');
    li.innerHTML = `<span class="n">${moveNo}</span><span class="dot ${color}" style="width:12px;height:12px;align-self:center"></span><span>${R.sq(from)} ${m.path.map(R.sq).join(cap ? ' × ' : ' – ')}</span>${cap ? `<span class="cap">+${cap}</span>` : ''}`;
    $('log').prepend(li); $('logEmpty').hidden = true;
  }

  function endGame(winner, reason) {
    over = true;
    const youWin = winner === 'b';
    let msg = `${R.NAMES[winner]} wins. ${reason}`;
    if (staked) {
      if (youWin) { const pay = stake * 2 * 0.9; balance += pay; msg += ` You receive GHS ${money(pay)} (sample).`; }
      else msg += ` Your stake of GHS ${money(stake)} is lost (sample).`;
    }
    $('overT').textContent = R.NAMES[winner] + ' wins';
    $('overP').textContent = msg; $('over').hidden = false;
  }

  function render() {
    const hl = [];
    const cellDiv = (cls, r, c) => `<div class="cell ${cls}" style="left:${c * CELL}%;top:${r * CELL}%"></div>`;
    if (last) hl.push(cellDiv('last', last.from[0], last.from[1]), cellDiv('last', last.to[0], last.to[1]));
    if (selected) {
      hl.push(cellDiv('sel', selected.r, selected.c));
      const seen = new Set();
      const { pool, h } = hopsOf();
      pool.forEach(m => {
        if (!m.path[h]) return;
        const [r, c] = m.path[h], k = r * N + c;
        if (seen.has(k)) return; seen.add(k);
        hl.push(cellDiv('dest' + (m.caps[h] !== undefined ? ' cap' : ''), r, c));
      });
    }
    $('hlLayer').innerHTML = hl.join('');

    const mustIds = new Set(!over && !busy && !chain && mustCapture() ? legal.map(m => m.id) : []);
    for (const p of pos.pieces) {
      let el = els.get(p.id);
      if (!el) { el = document.createElement('div'); el.innerHTML = '<i></i>'; $('pcLayer').appendChild(el); els.set(p.id, el); }
      el.style.left = p.c * CELL + '%'; el.style.top = p.r * CELL + '%';
      el.className = `piece ${p.color}${p.king ? ' k' : ''}${mustIds.has(p.id) ? ' must' : ''}${p.alive ? '' : ' gone'}${p.dying ? ' dying' : ''}`;
      if (!p.alive && !el.dataset.rm) { el.dataset.rm = 1; setTimeout(() => { el.remove(); els.delete(p.id); }, 320); }
    }

    const nb = R.piecesLeft(pos, 'b'), ny = R.piecesLeft(pos, 'y');
    const total = pos.pieces.filter(p => p.color === 'b').length;
    $('numB').textContent = nb; $('numY').textContent = ny;
    $('capB').textContent = 'Captured ' + (total - ny); $('capY').textContent = 'Captured ' + (total - nb);
    $('pB').classList.toggle('active', !over && turn === 'b'); $('pY').classList.toggle('active', !over && turn === 'y');
    $('turnDot').className = 'dot ' + turn;
    $('turnText').textContent = over ? 'Game over' : R.NAMES[turn] + ' to move';
    const h = $('hint'); h.className = 'hint';
    if (over) h.textContent = 'Press Play again to restart.';
    else if (busy) h.textContent = 'Moving…';
    else if (chain) { h.textContent = 'Capture not finished. Keep going with the same piece.'; h.classList.add('warn'); }
    else if (mustCapture()) { h.textContent = 'Capture is compulsory. Pick a pulsing piece.'; h.classList.add('warn'); }
    else h.textContent = 'Tap a piece, then a green square.';
    $('bal').textContent = money(balance); $('walletTop').textContent = 'GHS ' + money(balance);
    $('stake').textContent = money(stake); $('pot').textContent = money(stake * 2);
  }

  // Wallet panel (preview only: Paystack is not connected)
  $('depToggle').onclick = () => $('dep').classList.toggle('open');
  $('dep').addEventListener('click', e => {
    const b = e.target.closest('button[data-amt]'); if (!b) return;
    balance += +b.dataset.amt; render();
    toast('Preview deposit of GHS ' + money(+b.dataset.amt) + '. Paystack is not connected yet.');
  });
  $('newBtn').onclick = newGame; $('overBtn').onclick = newGame;
  newGame();
})();

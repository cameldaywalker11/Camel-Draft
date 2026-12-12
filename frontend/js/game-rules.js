/*
 * game-rules.js
 * Pure game logic for 10x10 Ghanaian draughts. No DOM code in here, so the same
 * file can later be reused on the server (Node/Express) to validate moves.
 *
 * Rules implemented:
 *  - 10x10 board, 20 men each, top-left square dark, pieces sit on dark squares.
 *  - Men move one square diagonally forward and capture forwards AND backwards.
 *  - Kings fly: move any distance along a diagonal, capture at any distance,
 *    and may land on any empty square beyond the captured piece.
 *  - Capturing is compulsory, but you choose which capture. No "take the most" rule.
 *  - A capture you start must be finished by the same piece (a king must land on a
 *    square that lets it keep capturing, if one exists).
 *  - A side reduced to one piece loses. A side with no legal move loses.
 */
const DraughtsRules = (() => {
  const N = 10, ROWS = 4;
  const DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const NAMES = { b: 'Blue', y: 'Yellow' };
  const inb = (r, c) => r >= 0 && c >= 0 && r < N && c < N;
  const fwd = color => (color === 'y' ? 1 : -1); // yellow moves down the screen, blue moves up
  const sq = ([r, c]) => String.fromCharCode(65 + c) + (N - r); // e.g. "A4"

  // A position is { grid, pieces }. grid[r][c] holds a piece object or null.
  function newPosition() {
    const grid = Array.from({ length: N }, () => Array(N).fill(null));
    const pieces = [];
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if ((r + c) % 2) continue; // dark squares only
        const color = r < ROWS ? 'y' : r >= N - ROWS ? 'b' : null;
        if (!color) continue;
        const p = { id: pieces.length, r, c, color, king: false, alive: true };
        pieces.push(p);
        grid[r][c] = p;
      }
    }
    return { grid, pieces };
  }

  // Every complete capture chain for piece p: { id, from, path:[landing squares], caps:[captured ids] }
  function captureSeqs(pos, p) {
    const { grid } = pos;
    const out = [], capSet = new Set();
    const orig = grid[p.r][p.c];
    grid[p.r][p.c] = null; // the moving piece leaves its square while we search
    (function dfs(r, c, path, caps) {
      let any = false;
      for (const [dr, dc] of DIRS) {
        if (p.king) {
          let rr = r + dr, cc = c + dc;
          while (inb(rr, cc) && !grid[rr][cc]) { rr += dr; cc += dc; }
          if (!inb(rr, cc)) continue;
          const e = grid[rr][cc];
          if (e.color === p.color || capSet.has(e.id)) continue;
          let lr = rr + dr, lc = cc + dc;
          while (inb(lr, lc) && !grid[lr][lc]) {
            any = true; capSet.add(e.id);
            dfs(lr, lc, [...path, [lr, lc]], [...caps, e.id]);
            capSet.delete(e.id); lr += dr; lc += dc;
          }
        } else {
          const lr = r + 2 * dr, lc = c + 2 * dc;
          if (!inb(lr, lc)) continue;
          const e = grid[r + dr][c + dc];
          if (!e || e.color === p.color || capSet.has(e.id) || grid[lr][lc]) continue;
          any = true; capSet.add(e.id);
          dfs(lr, lc, [...path, [lr, lc]], [...caps, e.id]);
          capSet.delete(e.id);
        }
      }
      if (!any && path.length) out.push({ id: p.id, from: [p.r, p.c], path, caps: [...caps] });
    })(p.r, p.c, [], []);
    grid[p.r][p.c] = orig;
    return out;
  }

  function quietMoves(pos, p) {
    const { grid } = pos;
    const out = [];
    if (p.king) {
      for (const [dr, dc] of DIRS) {
        let r = p.r + dr, c = p.c + dc;
        while (inb(r, c) && !grid[r][c]) { out.push({ id: p.id, from: [p.r, p.c], path: [[r, c]], caps: [] }); r += dr; c += dc; }
      }
    } else {
      for (const dc of [-1, 1]) {
        const r = p.r + fwd(p.color), c = p.c + dc;
        if (inb(r, c) && !grid[r][c]) out.push({ id: p.id, from: [p.r, p.c], path: [[r, c]], caps: [] });
      }
    }
    return out;
  }

  // All legal moves for a colour. If any capture exists, only captures are legal.
  function genMoves(pos, color) {
    const mine = pos.pieces.filter(p => p.alive && p.color === color);
    const caps = mine.flatMap(p => captureSeqs(pos, p));
    return caps.length ? caps : mine.flatMap(p => quietMoves(pos, p));
  }

  // After jumping a piece, only offer landing squares that let the piece keep capturing, if any do.
  function preferContinuing(pool, h) {
    const cont = new Set();
    pool.forEach(m => { if (m.path[h] && m.path.length > h + 1) cont.add(m.caps[h]); });
    return pool.filter(m => m.path[h] && (m.path.length > h + 1 || !cont.has(m.caps[h])));
  }

  // Finish a move: remove captured pieces, place the mover, crown it if it reached the far row.
  function completeMove(pos, p, capturedIds) {
    capturedIds.forEach(id => {
      const cp = pos.pieces[id];
      cp.alive = false;
      pos.grid[cp.r][cp.c] = null;
    });
    pos.grid[p.r][p.c] = p;
    if (!p.king && ((p.color === 'y' && p.r === N - 1) || (p.color === 'b' && p.r === 0))) p.king = true;
  }

  const piecesLeft = (pos, color) => pos.pieces.filter(p => p.alive && p.color === color).length;

  // Returns null while the game goes on, otherwise { winner, reason }.
  // `turn` is the side about to move and `legal` its legal moves.
  function checkGameOver(pos, turn, legal) {
    const lone = ['b', 'y'].find(c => piecesLeft(pos, c) <= 1);
    if (lone) {
      return { winner: lone === 'b' ? 'y' : 'b', reason: `${NAMES[lone]} is down to one piece, and you cannot play with one piece.` };
    }
    if (!legal.length) {
      return { winner: turn === 'b' ? 'y' : 'b', reason: 'The other side has no legal move.' };
    }
    return null;
  }

  return { N, ROWS, NAMES, inb, sq, newPosition, captureSeqs, quietMoves, genMoves, preferContinuing, completeMove, piecesLeft, checkGameOver };
})();

// Lets Node (backend) require() this file too.
if (typeof module !== 'undefined') module.exports = DraughtsRules;

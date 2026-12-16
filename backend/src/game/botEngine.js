/*
 * botEngine.js
 * The "brain" of the system players. A fast draughts search (alpha-beta with iterative deepening, a transposition
 * table, move ordering and a capture extension) that follows EXACTLY the same rules as rules.js:
 *   10x10, men move forward and capture all ways, flying kings, capture is compulsory (any capture may be chosen),
 *   a capture must be finished, a side left with one piece loses, a side with no move loses.
 *
 * Board: 100 squares, index = row * 10 + col.  Blue = +1 (man) / +2 (king), moves UP the screen (row gets smaller).
 *                                              Yellow = -1 / -2, moves DOWN (row gets bigger).
 * This file has no database or network code, so it can run in a worker thread (botWorker.js) and be tested alone.
 */
const N = 10;
const DR = [1, 1, -1, -1], DC = [1, -1, 1, -1];

// ---------- move generation ----------
// A move: { from, path: [landing squares], caps: [captured squares] }  (all as board indices)
function genCaptures(bd, side) {
  const out = [];
  const taken = new Uint8Array(100);
  for (let i = 0; i < 100; i++) {
    const v = bd[i];
    if (v === 0 || (v > 0) !== (side > 0)) continue;
    const king = v === 2 || v === -2;
    bd[i] = 0;                                               // the moving piece leaves its square while we search
    const path = [], caps = [];
    const dfs = (r, c) => {
      let any = false;
      for (let d = 0; d < 4; d++) {
        const dr = DR[d], dc = DC[d];
        if (king) {
          let rr = r + dr, cc = c + dc;
          while (rr >= 0 && rr < N && cc >= 0 && cc < N && bd[rr * N + cc] === 0) { rr += dr; cc += dc; }
          if (rr < 0 || rr >= N || cc < 0 || cc >= N) continue;
          const ei = rr * N + cc, e = bd[ei];
          if ((e > 0) === (side > 0) || taken[ei]) continue;
          let lr = rr + dr, lc = cc + dc;
          while (lr >= 0 && lr < N && lc >= 0 && lc < N && bd[lr * N + lc] === 0) {
            any = true; taken[ei] = 1; path.push(lr * N + lc); caps.push(ei);
            dfs(lr, lc);
            path.pop(); caps.pop(); taken[ei] = 0;
            lr += dr; lc += dc;
          }
        } else {
          const lr = r + 2 * dr, lc = c + 2 * dc;
          if (lr < 0 || lr >= N || lc < 0 || lc >= N) continue;
          const ei = (r + dr) * N + (c + dc), e = bd[ei];
          if (e === 0 || (e > 0) === (side > 0) || taken[ei] || bd[lr * N + lc] !== 0) continue;
          any = true; taken[ei] = 1; path.push(lr * N + lc); caps.push(ei);
          dfs(lr, lc);
          path.pop(); caps.pop(); taken[ei] = 0;
        }
      }
      if (!any && path.length) out.push({ from: i, path: path.slice(), caps: caps.slice() });
    };
    dfs((i / N) | 0, i % N);
    bd[i] = v;
  }
  return out;
}

function genQuiet(bd, side) {
  const out = [];
  for (let i = 0; i < 100; i++) {
    const v = bd[i];
    if (v === 0 || (v > 0) !== (side > 0)) continue;
    const r = (i / N) | 0, c = i % N;
    if (v === 2 || v === -2) {
      for (let d = 0; d < 4; d++) {
        let rr = r + DR[d], cc = c + DC[d];
        while (rr >= 0 && rr < N && cc >= 0 && cc < N && bd[rr * N + cc] === 0) { out.push({ from: i, path: [rr * N + cc], caps: [] }); rr += DR[d]; cc += DC[d]; }
      }
    } else {
      const rr = r - side;                                    // blue (+1) goes to smaller rows, yellow (-1) to bigger rows
      if (rr < 0 || rr >= N) continue;
      for (const dc of [-1, 1]) { const cc = c + dc; if (cc >= 0 && cc < N && bd[rr * N + cc] === 0) out.push({ from: i, path: [rr * N + cc], caps: [] }); }
    }
  }
  return out;
}

function genMoves(bd, side) { const c = genCaptures(bd, side); return c.length ? c : genQuiet(bd, side); }

// ---------- making and undoing a move ----------
function apply(bd, mv, side) {
  const piece = bd[mv.from];
  const capVals = mv.caps.map(i => bd[i]);
  bd[mv.from] = 0;
  for (const i of mv.caps) bd[i] = 0;
  const dest = mv.path[mv.path.length - 1];
  const dr = (dest / N) | 0;
  let np = piece;
  if ((piece === 1 && dr === 0) || (piece === -1 && dr === N - 1)) np = piece * 2;       // crowned only where the move ENDS
  bd[dest] = np;
  return { piece, capVals };
}
function undo(bd, mv, u) {
  bd[mv.path[mv.path.length - 1]] = 0;
  bd[mv.from] = u.piece;
  for (let k = 0; k < mv.caps.length; k++) bd[mv.caps[k]] = u.capVals[k];
}

// ---------- position helpers ----------
function countPieces(bd, side) { let n = 0; for (let i = 0; i < 100; i++) if (bd[i] !== 0 && (bd[i] > 0) === (side > 0)) n++; return n; }

const MAN = 100, KING = 320;
const CENTER = new Int8Array(100);
for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) CENTER[r * N + c] = Math.max(0, 4 - Math.max(Math.abs(r - 4.5), Math.abs(c - 4.5)) | 0) * 2;

/** Score from Blue's point of view. */
function evaluate(bd) {
  let s = 0, bm = 0, ym = 0, bk = 0, yk = 0;
  for (let i = 0; i < 100; i++) {
    const v = bd[i];
    if (v === 0) continue;
    const r = (i / N) | 0, c = i % N;
    if (v === 1) { bm++; s += MAN + (9 - r) * 4 + CENTER[i] + (r === 9 ? 8 : 0) + (c === 0 || c === 9 ? -2 : 0); }
    else if (v === -1) { ym++; s -= MAN + r * 4 + CENTER[i] + (r === 0 ? 8 : 0) + (c === 0 || c === 9 ? -2 : 0); }
    else if (v === 2) { bk++; s += KING + CENTER[i] * 2; }
    else { yk++; s -= KING + CENTER[i] * 2; }
  }
  // When one side is ahead, trading down is good for it
  const bt = bm + bk, yt = ym + yk;
  if (bt + yt < 14) { const diff = s > 0 ? 1 : s < 0 ? -1 : 0; s += diff * (14 - (bt + yt)) * 6; }
  return s;
}

// ---------- hashing (transposition table) ----------
function rnd32(seed) { let x = seed >>> 0; return () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; }; }
const rng = rnd32(0x9e3779b9);
const Z1 = new Uint32Array(100 * 5), Z2 = new Uint32Array(100 * 5);
for (let i = 0; i < Z1.length; i++) { Z1[i] = rng(); Z2[i] = rng(); }
const SIDE1 = rng(), SIDE2 = rng();
const zi = (sq, v) => sq * 5 + v + 2;
function hashOf(bd, side) {
  let a = side > 0 ? 0 : SIDE1, b = side > 0 ? 0 : SIDE2;
  for (let i = 0; i < 100; i++) if (bd[i] !== 0) { a ^= Z1[zi(i, bd[i])]; b ^= Z2[zi(i, bd[i])]; }
  return [a >>> 0, b >>> 0];
}

const WIN = 100000;

class Searcher {
  constructor(bits = 18) {
    const TT_SIZE = 1 << bits;
    this.ttMask = TT_SIZE - 1;
    this.ttKey = new Uint32Array(TT_SIZE); this.ttChk = new Uint32Array(TT_SIZE);
    this.ttDepth = new Int8Array(TT_SIZE).fill(-1); this.ttScore = new Int32Array(TT_SIZE);
    this.ttFlag = new Uint8Array(TT_SIZE); this.ttFrom = new Int16Array(TT_SIZE); this.ttTo = new Int16Array(TT_SIZE);
  }
  clearTT() { this.ttDepth.fill(-1); }

  /**
   * Chooses a move. board = array of 100 numbers, side = +1 (Blue) or -1 (Yellow).
   * Returns { move, score (from the side's point of view), depth, nodes }.
   */
  search(board, side, { timeMs = 1200, maxDepth = 40, noise = 0 } = {}) {
    const bd = Int8Array.from(board);
    const moves = genMoves(bd, side);
    if (!moves.length) return { move: null, score: -WIN, depth: 0, nodes: 0 };
    if (moves.length === 1) return { move: moves[0], score: 0, depth: 0, nodes: 1, forced: true };
    this.clearTT();
    this.deadline = Date.now() + timeMs; this.nodes = 0; this.stop = false;
    let best = moves[0], bestScore = -Infinity, doneDepth = 0;
    let rootOrder = moves.slice();
    for (let depth = 1; depth <= maxDepth; depth++) {
      let alpha = -Infinity, curBest = null, curScore = -Infinity;
      for (const mv of rootOrder) {
        const u = apply(bd, mv, side);
        let sc;
        if (countPieces(bd, -side) <= 1) sc = WIN - 1;
        else sc = -this.negamax(bd, -side, depth - 1, -Infinity, -alpha, 1);
        undo(bd, mv, u);
        if (this.stop) break;
        if (sc > curScore) { curScore = sc; curBest = mv; }
        if (sc > alpha) alpha = sc;
      }
      if (this.stop) { if (curBest && curScore > bestScore - 150) { /* a partial search that already found a better move is safe to use */ if (curScore >= bestScore) { best = curBest; bestScore = curScore; } } break; }
      best = curBest; bestScore = curScore; doneDepth = depth;
      rootOrder = [curBest, ...rootOrder.filter(m => m !== curBest)];
      if (Math.abs(bestScore) >= WIN - 100) break;                 // a forced win or loss was found
      if (Date.now() > this.deadline - timeMs * 0.45 && depth >= 6) break;   // the next depth would not finish
    }
    return { move: best, score: bestScore, depth: doneDepth, nodes: this.nodes };
  }

  negamax(bd, side, depth, alpha, beta, ply) {
    if ((++this.nodes & 2047) === 0 && Date.now() > this.deadline) this.stop = true;
    if (this.stop) return 0;
    const moves = genMoves(bd, side);
    if (!moves.length) return -WIN + ply;                           // no legal move: this side loses
    const forcing = moves[0].caps.length > 0;
    if (depth <= 0 && (!forcing || ply > 60)) { const e = evaluate(bd); return side > 0 ? e : -e; }
    const [h1, h2] = hashOf(bd, side);
    const slot = h1 & this.ttMask;
    let ttMv = null;
    if (this.ttDepth[slot] >= 0 && this.ttChk[slot] === h2 && this.ttKey[slot] === h1) {
      if (this.ttDepth[slot] >= depth) {
        const sc = this.ttScore[slot], f = this.ttFlag[slot];
        if (f === 0) return sc;
        if (f === 1 && sc >= beta) return sc;
        if (f === 2 && sc <= alpha) return sc;
      }
      ttMv = [this.ttFrom[slot], this.ttTo[slot]];
    }
    // order: the table move, then bigger captures, then men that advance
    const key = m => {
      let k = m.caps.length * 10 + (m.path.length > 1 ? 2 : 0);
      if (ttMv && m.from === ttMv[0] && m.path[m.path.length - 1] === ttMv[1]) k += 1000;
      return k;
    };
    const scored = moves.map(m => [key(m), m]).sort((a, b) => b[0] - a[0]);
    const a0 = alpha;
    let bestSc = -Infinity, bestMv = null;
    for (let k = 0; k < scored.length; k++) {
      const mv = scored[k][1];
      const u = apply(bd, mv, side);
      let sc;
      if (countPieces(bd, -side) <= 1) sc = WIN - ply;
      else sc = -this.negamax(bd, -side, depth - 1, -beta, -alpha, ply + 1);
      undo(bd, mv, u);
      if (this.stop) return 0;
      if (sc > bestSc) { bestSc = sc; bestMv = mv; }
      if (sc > alpha) alpha = sc;
      if (alpha >= beta) break;
    }
    const flag = bestSc <= a0 ? 2 : bestSc >= beta ? 1 : 0;
    this.ttKey[slot] = h1; this.ttChk[slot] = h2; this.ttDepth[slot] = Math.max(0, Math.min(100, depth));
    this.ttScore[slot] = bestSc; this.ttFlag[slot] = flag; this.ttFrom[slot] = bestMv.from; this.ttTo[slot] = bestMv.path[bestMv.path.length - 1];
    return bestSc;
  }
}

// ---------- conversion to and from the game server's position ----------
/** rules.js position -> 100-number board. */
function fromRules(pos) {
  const bd = new Array(100).fill(0);
  for (const p of pos.pieces) if (p.alive) bd[p.r * N + p.c] = (p.color === 'b' ? 1 : -1) * (p.king ? 2 : 1);
  return bd;
}
const toRC = i => [(i / N) | 0, i % N];

module.exports = { Searcher, genMoves, genCaptures, genQuiet, apply, undo, evaluate, countPieces, fromRules, toRC, WIN };

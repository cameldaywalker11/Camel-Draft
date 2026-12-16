/*
 * bots.js
 * A small pool of worker threads that choose moves for the system players (the 14 day-named players).
 *   think(board, side, timeMs) -> Promise<{ move, score, depth }>
 * Settings (.env): BOT_WORKERS (threads, default 2), BOT_THINK_MS (thinking time per move, default 1200),
 * BOT_MAX_MOVE_SECONDS (the longest a move may take, default 10: always well inside 15 seconds).
 * If many system players think at once, each gets a shorter time so nobody waits too long.
 * If a thread cannot start, the search runs in the main thread with a short time limit instead.
 */
const path = require('path');
const { Worker } = require('worker_threads');
const E = require('./botEngine');

const size = () => Math.max(1, Number(process.env.BOT_WORKERS) || 2);
let workers = [];            // { w, busy, job }
const waiting = [];          // jobs waiting for a free thread
let nextId = 1, inline = null, broken = false;

function spawn() {
  const w = new Worker(path.join(__dirname, 'botWorker.js'));
  const slot = { w, busy: false, job: null };
  w.on('message', msg => {
    const job = slot.job; slot.job = null; slot.busy = false;
    if (job) { if (msg.error) job.reject(new Error(msg.error)); else job.resolve(msg); }
    pump();
  });
  w.on('error', err => { console.error('Bot worker error:', err.message); fail(slot); });
  w.on('exit', () => { fail(slot); });
  w.unref();
  return slot;
}
function fail(slot) {
  if (slot.job) { const j = slot.job; slot.job = null; j.reject(new Error('worker stopped')); }
  slot.busy = false;
  workers = workers.filter(s => s !== slot);
}

function pump() {
  while (waiting.length) {
    let slot = workers.find(s => !s.busy);
    if (!slot && workers.length < size() && !broken) { try { slot = spawn(); workers.push(slot); } catch (e) { broken = true; } }
    if (!slot) break;
    const job = waiting.shift();
    slot.busy = true; slot.job = job;
    slot.w.postMessage({ id: job.id, board: job.board, side: job.side, timeMs: job.timeMs });
  }
}

/** Chooses a move. Never rejects: if the threads fail, it searches in the main thread for a short time. */
function think(board, side, timeMs, opts = {}) {
  const busyNow = workers.filter(s => s.busy).length + waiting.length;
  const scaled = Math.max(opts.minMs || 300, Math.round(timeMs / Math.max(1, Math.ceil((busyNow + 1) / size()))));
  return new Promise(resolve => {
    const fallback = () => { inline = inline || new E.Searcher(); resolve(inline.search(board, side, { timeMs: Math.min(scaled, 400) })); };
    if (broken) return fallback();
    // However busy the server is, a system player never takes more than BOT_MAX_MOVE_SECONDS (10) to answer.
    const cap = opts.capMs || (Number(process.env.BOT_MAX_MOVE_SECONDS) || 10) * 1000;
    let done = false;
    const once = fn => v => { if (done) return; done = true; clearTimeout(guard); fn(v); };
    const guard = setTimeout(() => once(fallback)(), cap);
    const job = { id: nextId++, board, side, timeMs: scaled, resolve: once(resolve), reject: once(fallback) };
    waiting.push(job);
    try { pump(); } catch (e) { broken = true; waiting.splice(waiting.indexOf(job), 1); fallback(); }
  });
}

function shutdown() { for (const s of workers) s.w.terminate(); workers = []; waiting.length = 0; }
module.exports = { think, shutdown };

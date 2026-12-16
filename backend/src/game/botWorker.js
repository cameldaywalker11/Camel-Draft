/*
 * botWorker.js
 * Runs the draughts search in a separate thread, so a thinking system player never freezes the game server.
 * Started by bots.js. Receives { id, board, side, timeMs } and answers { id, move, score, depth, nodes }.
 */
const { parentPort } = require('worker_threads');
const { Searcher } = require('./botEngine');
const searcher = new Searcher(Number(process.env.BOT_TT_BITS) || 20);
parentPort.on('message', ({ id, board, side, timeMs }) => {
  try { parentPort.postMessage({ id, ...searcher.search(board, side, { timeMs }) }); }
  catch (e) { parentPort.postMessage({ id, error: String(e && e.message || e) }); }
});

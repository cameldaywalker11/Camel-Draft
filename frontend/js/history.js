/*
 * history.js
 * All the games of the player, newest first, 20 at a time.
 *   GET /players/me/matches?page=N&limit=20 -> { matches: [{ id, result: 'W'|'L'|'D', mode, division, endText, moves, endedAt,
 *                                                 opponent: { name, playerId } }], hasMore, totals: { played, wins, draws, losses } }
 */
(() => {
  if (!CamelAPI.requireLogin()) return;
  const { request, esc } = CamelAPI;
  const $ = id => document.getElementById(id);
  const WORD = { W: 'Won', L: 'Lost', D: 'Draw' };
  const MODE = { division: m => `Division ${m.division}`, friendly: () => 'Friendly 1v1', challenge: () => 'Friendly 1v1', event: () => 'Event match', ultra: () => 'PvP Ultra', ultra_engine: () => 'PvP Ultra (vs Camel Engine)' };
  let page = 1;

  function draw(totals) {
    $('totals').innerHTML = [['Played', totals.played], ['Won', totals.wins], ['Lost', totals.losses], ['Drawn', totals.draws]]
      .map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('');
  }
  function row(m) {
    const mode = (MODE[m.mode] || (() => m.mode))(m);
    const when = new Date(m.endedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
    return `<li><span class="res ${esc(m.result)}" title="${esc(WORD[m.result])}">${esc(m.result)}</span>
      <div class="who"><b>${WORD[m.result]} against ${esc(m.opponent.name)}</b><span>ID ${esc(m.opponent.playerId)} · ${esc(mode)} · ${m.moves} moves${m.endText ? ' · ' + esc(m.endText) : ''}</span></div>
      <div class="dt">${esc(when)}</div></li>`;
  }
  async function load() {
    $('more').disabled = true;
    try {
      const r = await request('/players/me/matches?limit=20&page=' + page);
      draw(r.totals);
      $('list').insertAdjacentHTML('beforeend', r.matches.map(row).join(''));
      $('empty').hidden = r.totals.played > 0;
      $('more').hidden = !r.hasMore; page++;
    } catch (e) { $('notice').textContent = e.message; $('notice').hidden = false; }
    $('more').disabled = false;
  }
  $('more').addEventListener('click', load);
  $('logoutBtn').addEventListener('click', CamelAPI.logout);
  load();
})();

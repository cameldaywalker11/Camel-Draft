/*
 * profile-card.js
 * Draws the public profile of a player: name, ID, division, rank, trophies and the last 5 results.
 * Used before a game starts (play page) and when searching for a player by ID (home page).
 * The data comes from the server: { name, playerId, profilePictureUrl, division, rank, rankTotal,
 *   trophies: { total, medals, zone }, allTime: { played, wins }, recent: [{ result: 'W'|'L'|'D', opponentName }] }
 */
const CamelProfile = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ini = n => String(n || '?').replace(/[^A-Za-z ]/g, '').split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  const WORD = { W: 'Won', L: 'Lost', D: 'Draw' };

  function html(p) {
    if (!p) return '';
    const t = p.trophies || { total: 0, medals: 0, zone: 0 };
    const recent = (p.recent || []).slice(0, 5);
    const chips = recent.length
      ? recent.map(r => `<span class="chip5 ${esc(r.result)}" title="${esc(WORD[r.result] || '')} against ${esc(r.opponentName)}">${esc(r.result)}</span>`).join('')
      : '<span class="chip5 none">–</span>';
    const wins = recent.filter(r => r.result === 'W').length;
    const pic = p.profilePictureUrl ? `<img src="${esc(p.profilePictureUrl)}" alt="" onerror="this.remove()">` : '';
    const rank = p.rank ? `#${p.rank}` : 'Not ranked yet';
    const total = p.allTime ? `${p.allTime.wins} wins in ${p.allTime.played} games` : '';
    return `<div class="prof">
      <div class="prof-top"><div class="pa"><span>${esc(ini(p.name))}</span>${pic}</div>
        <div><b>${esc(p.name)}</b><span>Player ID ${esc(p.playerId)} · Division ${esc(p.division)}</span></div></div>
      <div class="prof-grid">
        <div><small>Ranking</small><b>${esc(rank)}</b>${p.rankTotal ? `<small>of ${esc(p.rankTotal)}</small>` : ''}</div>
        <div><small>Trophies</small><b>${esc(t.total)}</b><small>${esc(t.medals)} medal${t.medals === 1 ? '' : 's'}</small></div>
        <div><small>Zone trophies</small><b>${esc(t.zone || 0)}</b><small>from events</small></div>
      </div>
      <div class="last5"><h4 style="margin:0">Last 5 matches${recent.length ? ` (${wins} won)` : ''}</h4>
        <div class="chips">${chips}</div>${total ? `<span>${esc(total)} overall</span>` : ''}</div>
    </div>`;
  }
  return { html, ini, esc };
})();

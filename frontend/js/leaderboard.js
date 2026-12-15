/*
 * leaderboard.js
 * Ranking of one division, 1st to last, on the last 10 matches in that division.
 *   GET /leaderboard?division=N -> { division, myDivision, players: [{ rank, playerId, name, profilePictureUrl, division, wins, played, avgMoveSeconds }],
 *                                    me: { rank, total, played, wins } }
 *   GET /players/me             -> to mark my own row
 */
(() => {
  if (!CamelAPI.requireLogin()) return;
  const { request, esc } = CamelAPI;
  const $ = id => document.getElementById(id);
  const ini = n => String(n || '?').replace(/[^A-Za-z ]/g, '').split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  // zone -> [short label, what happens at the start of next month]
  const ZONE = {
    top_rank: ['Moves up', 'You are in the top group: you move up at the start of next month.'],
    wins: ['Moves up (wins)', 'You have enough wins: you move up at the start of next month.'],
    stay: ['Stays', 'You stay in this division next month.'],
    eliminated: ['Eliminated', 'You are in the elimination zone: you drop one division at the start of next month.']
  };
  const LEGEND = [['top_rank', 'Top group: moves up'], ['wins', 'Enough wins: moves up'], ['stay', 'Stays'], ['eliminated', 'Eliminated: drops one division']];
  let myId = null, myDiv = null, current = null;

  function tabs() {
    $('tabs').innerHTML = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(l =>
      `<button type="button" data-l="${l}" aria-pressed="${l === current}" class="${l === myDiv ? 'myd' : ''}">Div ${l}</button>`).join('');
  }
  async function show(level) {
    current = level; tabs();
    try {
      const lb = await request('/leaderboard?division=' + level);
      myDiv = lb.myDivision; tabs();
      $('lbTag').textContent = `Division ${level} ranking`;
      $('legend').innerHTML = LEGEND.map(z => `<li class="z-${z[0]}"><i></i>${z[1]}</li>`).join('');
      $('list').innerHTML = lb.players.map(x => `<li class="z-${x.zone} ${x.playerId === myId ? 'me' : ''}">
        <span class="rk">${x.rank}</span>
        <span class="avatar sm">${x.profilePictureUrl ? `<img src="${esc(x.profilePictureUrl)}" alt="" onerror="this.remove()">` : ''}<span>${esc(ini(x.name))}</span></span>
        <div class="nm"><b>${esc(x.name)}${x.playerId === myId ? ' (you)' : ''}</b><span class="zt">${ZONE[x.zone] ? ZONE[x.zone][0] : ''}</span><span>ID ${esc(x.playerId)}</span></div>
        <span class="dv">DIV ${x.division}</span>
        <div class="stat"><b>${x.wins} / ${x.played}</b><span>${x.avgMoveSeconds == null ? 'wins' : x.avgMoveSeconds.toFixed(1) + 's per move'}</span></div>
      </li>`).join('');
      $('empty').hidden = lb.players.length > 0;
      const me = lb.me;
      $('standing').hidden = level !== myDiv;
      $('standing').className = 'standing' + (me.zone ? ' z-' + me.zone : '');
      $('standing').innerHTML = me.rank
        ? `<span class="big">#${me.rank}</span><div><b>Your rank in Division ${myDiv}</b><br><span>out of ${me.total} ranked players \u00b7 ${me.wins} wins in ${me.played} matches<br><b>${ZONE[me.zone] ? ZONE[me.zone][1] : ''}</b></span></div>`
        : `<span class="big">\u2013</span><div><b>Not ranked yet</b><br><span>Play a match in Division ${myDiv} to get a rank.</span></div>`;
    } catch (e) { $('notice').textContent = e.message; $('notice').hidden = false; }
  }
  async function loadTops() {
    try {
      const { tops } = await request('/leaderboard/tops');
      $('tops').innerHTML = tops.map(t => `<button type="button" class="top-card" data-l="${t.division}">
        <b>Division ${t.division}</b>${t.players.length ? t.players.map(p => `<span>${p.rank}. ${esc(p.name)} <i>${p.wins}/${p.played}</i></span>`).join('') : '<span class="muted">No ranked players yet</span>'}</button>`).join('');
    } catch (e) { /* the strip just stays empty */ }
  }
  $('tops').addEventListener('click', e => { const b = e.target.closest('button[data-l]'); if (b) { show(+b.dataset.l); window.scrollTo({ top: $('tabs').offsetTop - 10, behavior: 'smooth' }); } });
  $('tabs').addEventListener('click', e => { const b = e.target.closest('button[data-l]'); if (b) show(+b.dataset.l); });

  (async () => {
    try { const p = (await request('/players/me')).player; myId = p.playerId; myDiv = p.division; } catch (e) {}
    show(myDiv || 10); loadTops();
  })();
  $('logoutBtn').addEventListener('click', CamelAPI.logout);
})();

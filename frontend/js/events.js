/*
 * events.js
 * The Events page: the Sunday Special and any other event, registration, my zone, my next match and results.
 *   GET    /events               -> { now, events: [...], past: [...] }
 *   GET    /events/:id           -> { event: { ...,  zoneMatches, finalMatches, podium } }
 *   POST   /events/:id/register  -> { event }         (takes the fee from the wallet)
 *   DELETE /events/:id/register  -> { refunded }      (only before the start)
 * Live messages (WebSocket): event_ready, event_update, event_waiting, event_opponent_here.
 * Times are Ghana time (the same as UTC).
 */
(() => {
  if (!CamelAPI.requireLogin()) return;
  const { request, money, esc } = CamelAPI;
  const $ = id => document.getElementById(id);
  let skew = 0, events = [];
  const msg = {};

  const fmt = iso => new Date(iso).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' (Ghana time)';
  const left = iso => {
    let s = Math.max(0, Math.floor((new Date(iso) - (Date.now() + skew)) / 1000));
    const d = Math.floor(s / 86400); s %= 86400; const h = Math.floor(s / 3600); s %= 3600; const m = Math.floor(s / 60);
    return d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m ${s % 60}s` : `${m}m ${s % 60}s`;
  };
  const STATUS = { open: ['Registration open', 'ok'], running: ['Playing now', 'ok'], finished: ['Finished', ''], cancelled: ['Cancelled', 'warn'] };

  function prizeBoxes(ev) {
    return `<div class="prizes">
      <div class="prize"><small>Entry fee</small><b>${money(ev.fee)}</b></div>
      <div class="prize"><small>Each zone winner</small><b>${money(ev.zonePrize)}</b><small>+ zone trophy</small></div>
      <div class="prize gold"><small>Gold</small><b>${money(ev.prizes.gold)}</b></div>
      <div class="prize silver"><small>Silver</small><b>${money(ev.prizes.silver)}</b></div>
      <div class="prize bronze"><small>Bronze</small><b>${money(ev.prizes.bronze)}</b></div></div>`;
  }
  const how = ev => `<ol class="how">
    <li>Everyone who registers is split into <b>zones of ${ev.zoneSize} players</b> (for example 160 players make 10 zones).</li>
    <li>Each zone is a knockout: ${ev.zoneSize} → ${ev.zoneSize / 2} → ${ev.zoneSize / 4} → ${Math.max(1, ev.zoneSize / 8)} → 1. The <b>zone winner</b> earns ${money(ev.zonePrize)} and a zone trophy.</li>
    <li>The zone winners then play a knockout for <b>gold, silver and bronze</b>.</li>
    <li>Match not finished in time? The player who arrives wins. Level on pieces after 50 quiet moves? The game is replayed with colours swapped.</li>
    <li>If fewer than ${ev.minPlayers} players register, the event is cancelled and everyone is refunded.</li></ol>`;

  function myBlock(ev) {
    if (!ev.registered) return '';
    if (ev.status === 'open') return `<div class="mine"><b>You are registered.</b><span class="muted">Your zone is picked when the event starts. Open this page at the start time: your match appears here and you also get a message.</span></div>`;
    if (ev.status === 'running') {
      const m = ev.myMatch;
      if (m) return `<div class="mine"><b>Your zone: ${ev.myZone}${ev.myResult ? ' · ' + esc(ev.myResult) : ''}</b>
        <span>Your next match: <b>${esc(m.roundLabel)}</b>${m.opponent ? ' against <b>' + esc(m.opponent.name) + '</b>' : ''}${m.replay ? ' (replay: the last game was level)' : ''}.</span>
        <span class="muted">Be there before <b>${new Date(m.deadlineAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' })}</b> or you lose by forfeit.</span>
        <div class="row2"><a class="btn primary big" href="play.html?event=${m.id}">Join my match</a></div></div>`;
      return `<div class="mine"><b>Your zone: ${ev.myZone}${ev.myResult ? ' · ' + esc(ev.myResult) : ''}</b><span class="muted">${/^(Gold|Silver|Bronze|Zone)/.test(ev.myResult || '') ? 'Well done. Open the bracket to follow the rest.' : 'No match for you right now. Your next match shows up here when your opponent is known.'}</span></div>`;
    }
    return ev.myResult ? `<div class="mine"><b>Your result: ${esc(ev.myResult)}</b></div>` : '';
  }

  function liveCard(ev) {
    const [label, cls] = STATUS[ev.status] || ['', ''];
    let action = '';
    if (ev.status === 'open') {
      action = ev.registered
        ? `<button class="btn big" data-act="leave" data-id="${ev.id}" type="button">Leave and get ${money(ev.fee)} back</button>`
        : `<button class="btn primary big" data-act="join" data-id="${ev.id}" type="button">Register for ${money(ev.fee)}</button>`;
    }
    return `<article class="card ev" data-ev="${ev.id}">
      <div class="ev-top"><div><span class="pill2 ${cls}">${label}</span><h2 style="margin-top:6px">${esc(ev.title)}</h2>
        <div class="ev-when">${ev.status === 'open' ? 'Starts ' : 'Started '}${fmt(ev.startsAt)}${ev.status === 'open' ? ` · in <b data-left="${ev.startsAt}">${left(ev.startsAt)}</b>` : ''}</div></div>
        <div style="text-align:right"><div class="ev-count">${ev.playersCount || 0}</div><span class="muted">${ev.status === 'open' ? 'registered' : 'players'}${ev.numberOfZones ? ' · ' + ev.numberOfZones + ' zones' : ''}</span></div></div>
      ${prizeBoxes(ev)}
      ${myBlock(ev)}
      <div class="row2">${action}<button class="btn big" data-act="detail" data-id="${ev.id}" type="button">${ev.status === 'open' ? 'How it works' : 'Bracket'}</button></div>
      <div class="msg2" id="m${ev.id}" role="status"></div>
    </article>`;
  }
  function pastCard(ev) {
    const [label, cls] = STATUS[ev.status] || ['', ''];
    const champ = ev.champion ? `<span>Champion: <b>${esc(ev.champion.name)}</b></span>` : '';
    return `<article class="card"><div class="ev-top"><div><span class="pill2 ${cls}">${label}</span><h3 style="margin-top:6px">${esc(ev.title)}</h3>
      <div class="ev-when">${fmt(ev.startsAt)}</div></div><div class="muted" style="text-align:right">${ev.playersCount || 0} players${ev.numberOfZones ? ' · ' + ev.numberOfZones + ' zones' : ''}</div></div>
      <div class="row2">${champ}${ev.tookPart ? '<span class="pill2">You took part</span>' : ''}<span class="grow"></span><button class="btn" data-act="detail" data-id="${ev.id}" type="button">Results</button></div></article>`;
  }

  const who = p => p ? `<span class="${p.me ? 'me' : ''}">${esc(p.name)}</span>` : '<span class="muted">to be decided</span>';
  function matchRow(m) {
    const st = m.status === 'done' ? (m.note && m.note !== 'resign' ? esc(m.note) : 'played') : m.status === 'playing' ? 'playing now' : m.status === 'ready' ? 'ready' : 'waiting';
    return `<div class="mt"><span class="rl">${esc(m.roundLabel)}</span><span class="vs">${who(m.a)} <span class="muted">vs</span> ${who(m.b)}${m.winner ? ` <span class="w">→ ${esc(m.winner.name)}</span>` : ''}</span><span class="st">${st}</span></div>`;
  }
  async function showDetail(id) {
    const body = $('detailBody');
    body.innerHTML = '<p class="muted">Loading…</p>';
    const dlg = $('dlgDetail'); if (!dlg.open) dlg.showModal();
    try {
      const { event: ev } = await request('/events/' + id);
      const podium = ev.podium && ev.podium.length ? `<h3 class="sec-title">Podium</h3><div class="podium">${ev.podium.map(p => `<div class="p"><small>${esc(p.place)}</small><b>${esc(p.name)}</b><div class="muted">ID ${esc(p.playerId)}</div></div>`).join('')}</div>` : '';
      const zone = ev.zoneMatches && ev.zoneMatches.length ? `<h3 class="sec-title">My zone (${ev.myZone})</h3><div class="zone-list">${ev.zoneMatches.map(matchRow).join('')}</div>` : '';
      const fin = ev.finalMatches && ev.finalMatches.length ? `<h3 class="sec-title">Zone winners' playoff</h3><div class="zone-list">${ev.finalMatches.map(matchRow).join('')}</div>` : '';
      body.innerHTML = `<button class="x" type="button" data-close aria-label="Close">&times;</button>
        <span class="t-tag">${esc((STATUS[ev.status] || [''])[0])}</span><h2>${esc(ev.title)}</h2>
        <p class="muted">${fmt(ev.startsAt)}</p>${prizeBoxes(ev)}${ev.status === 'open' ? how(ev) : ''}${podium}${zone}${fin}
        ${ev.status !== 'open' && !zone && !fin ? '<p class="muted">No matches to show.</p>' : ''}`;
      body.querySelector('[data-close]').addEventListener('click', () => dlg.close());
    } catch (e) { body.innerHTML = `<p class="msg2 err">${esc(e.message)}</p>`; }
  }
  $('dlgDetail').addEventListener('click', e => { if (e.target === $('dlgDetail')) $('dlgDetail').close(); });

  function draw(r) {
    skew = new Date(r.now) - Date.now(); events = r.events;
    $('live').innerHTML = r.events.length ? r.events.map(liveCard).join('') : '<div class="card"><b>No event open right now</b><span class="muted">The next Sunday Special is created automatically. Check back soon.</span></div>';
    $('past').innerHTML = r.past.map(pastCard).join('');
    $('pastTitle').hidden = !r.past.length;
  }
  async function load() {
    try {
      const [r, w] = await Promise.all([request('/events'), request('/wallet')]);
      $('walletBalance').textContent = money(w.balance); draw(r);
    } catch (e) { $('notice').textContent = e.message; $('notice').hidden = false; }
  }

  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.dataset.id, act = b.dataset.act;
    if (act === 'detail') return showDetail(id);
    const out = $('m' + id), ev = events.find(x => String(x.id) === String(id));
    if (act === 'join' && !confirm(`Register for ${ev ? ev.title : 'this event'}? ${money(ev ? ev.fee : 0)} will be taken from your wallet.`)) return;
    if (act === 'leave' && !confirm('Leave this event? Your entry fee is refunded to your wallet.')) return;
    b.disabled = true; out.className = 'msg2'; out.textContent = 'Please wait…';
    try {
      await request(`/events/${id}/register`, { method: act === 'join' ? 'POST' : 'DELETE' });
      await load();
      const o2 = $('m' + id); if (o2) { o2.className = 'msg2 ok'; o2.textContent = act === 'join' ? 'You are registered. Good luck!' : 'You left the event. Your fee was refunded.'; }
    } catch (err) {
      out.className = 'msg2 err'; out.textContent = err.message + (/balance/i.test(err.message) ? ' Add money in your wallet first.' : ''); b.disabled = false;
    }
  });

  // countdown text
  setInterval(() => document.querySelectorAll('[data-left]').forEach(el => { el.textContent = left(el.dataset.left); }), 1000);

  // live messages from the game server
  let ws = null, retry = 0;
  function listen() {
    ws = new WebSocket(CamelAPI.WS_URL);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: CamelAPI.getToken() }));
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'ready') { retry = 0; if (m.inGame) location.href = 'play.html'; }
      if (m.type === 'event_ready' || m.type === 'event_update') load();
    };
    ws.onclose = ev => { if (ev.code !== 4401) setTimeout(listen, Math.min(8000, 800 * ++retry)); };
  }
  $('logoutBtn').addEventListener('click', CamelAPI.logout);
  load(); listen();
  setInterval(load, 30000);
})();

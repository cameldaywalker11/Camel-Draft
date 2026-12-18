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
    ${ev.engineFill ? `<li>The bracket is always full (16, 32, 64 or 128 places). Empty places are filled by <b>Camel Engine</b> players: computers, clearly marked &ldquo;(computer)&rdquo;, playing real games. Prize money they win is not paid to anyone.</li>` : `<li>If fewer than ${ev.minPlayers} players register, the event is cancelled and everyone is refunded.</li>`}</ol>`;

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
        <div style="text-align:right"><div class="ev-count">${ev.playersCount || 0}</div><span class="muted">${ev.status === 'open' ? 'registered' : 'players'}${ev.numberOfZones ? ' · ' + ev.numberOfZones + ' zone' + (ev.numberOfZones > 1 ? 's' : '') : ''}${ev.enginesAdded ? ' · ' + ev.enginesAdded + ' are computers' : ''}</span></div></div>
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

  const nm = p => (p ? esc(p.name) : '');
  const who = p => p ? `<span class="${p.me ? 'me' : ''}">${esc(p.name)}</span>` : '<span class="muted">to be decided</span>';
  const isBye = m => m.aSet && m.bSet && ((m.a && !m.b) || (!m.a && m.b));
  const isEmpty = m => m.aSet && m.bSet && !m.a && !m.b;

  // One match in the bracket (like a fixtures table).
  function box(m) {
    if (isEmpty(m)) return '';
    const line = (p, set) => `<div class="bk-p ${p && m.winner && m.winner.name === p.name && m.winner.playerId === p.playerId ? 'win' : ''} ${p && p.me ? 'me' : ''}">${p ? esc(p.name) : set ? '<span class="muted">bye</span>' : '<span class="muted">to be decided</span>'}</div>`;
    const st = isBye(m) ? 'goes straight through' : m.status === 'done' ? (m.note && m.note !== 'resign' ? esc(m.note) : 'played') : m.status === 'playing' ? 'playing now' : m.status === 'ready' ? 'ready to play' : 'waiting';
    return `<div class="bk-m ${m.status}">${line(m.a, m.aSet)}${line(m.b, m.bSet)}<div class="bk-s">${st}</div></div>`;
  }
  function columns(list) {
    const rounds = [...new Set(list.map(m => m.round))].sort((x, y) => x - y);
    return `<div class="bk">${rounds.map(r => {
      const ms = list.filter(m => m.round === r && m.stage !== 'bronze').sort((x, y) => x.slot - y.slot);
      if (!ms.length) return '';
      return `<div class="bk-col"><h4>${esc(ms[0].roundLabel)}</h4><div class="bk-list">${ms.map(box).join('')}</div></div>`;
    }).join('')}</div>`;
  }

  // "If you win, you meet ... if you lose ..." for the logged-in player, from the matches shown.
  function path(list, ev) {
    const byId = new Map(list.map(m => [m.id, m]));
    const mine = m => (m.a && m.a.me) || (m.b && m.b.me);
    let cur = list.filter(m => mine(m) && m.status !== 'done' && !isBye(m)).sort((x, y) => (x.stage === 'zone' ? 0 : 1) - (y.stage === 'zone' ? 0 : 1) || x.round - y.round)[0];
    if (!cur) {
      const byeM = list.filter(m => isBye(m) && mine(m) && m.stage === 'zone').sort((x, y) => x.round - y.round)[0];
      const next = byeM && byId.get(byeM.winNextId);
      if (!next || next.status === 'done') return '';
      cur = next;
    }
    const lines = [];
    const sideOf = (m, wantMe) => (m.a && m.a.me) === wantMe ? 'a' : 'b';
    const opponentText = (m, mySide) => {
      const o = mySide === 'a' ? m.b : m.a, oSet = mySide === 'a' ? m.bSet : m.aSet;
      if (o) return `<b>${nm(o)}</b>`;
      if (oSet) return 'nobody (bye)';
      const feeders = list.filter(x => x.winNextId === m.id && x.winNextSide === (mySide === 'a' ? 'b' : 'a'));
      const f = feeders[0];
      if (f && f.a && f.b) return `the winner of <b>${nm(f.a)}</b> vs <b>${nm(f.b)}</b>`;
      if (f && (f.a || f.b)) return `the winner of <b>${nm(f.a || f.b)}</b>'s match`;
      return f ? `the winner of a ${esc(f.roundLabel)} match still to be played` : 'a player still to be decided';
    };
    let m = cur, mySide = m.a && m.a.me ? 'a' : m.b && m.b.me ? 'b' : null;
    if (!mySide) { // I am not in this match yet (I got a bye): my place in it is the side fed by my bye match
      const feeder = list.find(x => x.winNextId === m.id && ((x.a && x.a.me) || (x.b && x.b.me)));
      mySide = feeder ? feeder.winNextSide : 'a';
    }
    lines.push(`<li><b>${esc(m.roundLabel)}</b> <span class="muted">(next)</span>: you play ${opponentText(m, mySide)}</li>`);
    let guard = 0;
    while (m.winNextId && byId.has(m.winNextId) && guard++ < 8) {
      const n = byId.get(m.winNextId);
      const side = m.winNextSide;
      lines.push(`<li>If you win → <b>${esc(n.roundLabel)}</b>: you play ${opponentText(n, side)}</li>`);
      m = n;
    }
    if (m.stage === 'zone') lines.push(`<li>Win your zone → <b>${money(ev.zonePrize)}</b> and a zone trophy, then the zone winners' playoff for gold, silver and bronze.</li>`);
    else if (m.stage === 'final') lines.push('<li>Win the final → <b>Gold</b>.</li>');
    const loseTxt = cur.loseNextId && byId.has(cur.loseNextId) ? `you play the <b>${esc(byId.get(cur.loseNextId).roundLabel)}</b> for bronze` : 'you are out of the event';
    return `<div class="bk-path"><h3 class="sec-title">Your path</h3><ul>${lines.join('')}<li class="lose">If you lose → ${loseTxt}.</li></ul></div>`;
  }

  async function showDetail(id, zone) {
    const body = $('detailBody');
    body.innerHTML = '<p class="muted">Loading…</p>';
    const dlg = $('dlgDetail'); if (!dlg.open) dlg.showModal();
    try {
      const { event: ev } = await request('/events/' + id + (zone ? '?zone=' + zone : ''));
      const podium = ev.podium && ev.podium.length ? `<h3 class="sec-title">Podium</h3><div class="podium">${ev.podium.map(p => `<div class="p"><small>${esc(p.place)}</small><b>${esc(p.name)}</b><div class="muted">ID ${esc(p.playerId)}</div></div>`).join('')}</div>` : '';
      const tabs = ev.zoneCounts && ev.zoneCounts.length > 1 ? `<div class="bk-tabs">${ev.zoneCounts.map(z => `<button type="button" class="btn ${z.zone === ev.zoneShown ? 'primary' : ''}" data-zone="${z.zone}" data-ev="${ev.id}">Zone ${z.zone}</button>`).join('')}</div>` : '';
      const zoneBlock = ev.zoneMatches && ev.zoneMatches.length
        ? `<h3 class="sec-title">Zone ${ev.zoneShown}${ev.zoneShown === ev.myZone ? ' (your zone)' : ''}</h3>${tabs}${columns(ev.zoneMatches)}` : '';
      const finBlock = ev.finalMatches && ev.finalMatches.length ? `<h3 class="sec-title">Zone winners' playoff</h3>${columns(ev.finalMatches.filter(m => m.stage === 'final'))}${ev.finalMatches.some(m => m.stage === 'bronze') ? `<div class="bk"><div class="bk-col"><h4>Bronze match</h4>${ev.finalMatches.filter(m => m.stage === 'bronze').map(box).join('')}</div></div>` : ''}` : '';
      const mine = ev.registered && ev.status === 'running' ? path([...(ev.zoneMatches || []), ...(ev.finalMatches || [])], ev) : '';
      const pjFill = ev.projection && ev.projection.bracket ? `<div class="bk-path"><h3 class="sec-title">How it looks right now</h3><p>${ev.projection.players} player${ev.projection.players > 1 ? 's' : ''} registered → a bracket of <b>${ev.projection.bracket} places</b> (${ev.projection.zones.length} zone${ev.projection.zones.length > 1 ? 's' : ''} of ${ev.zoneSize}). The other <b>${ev.projection.engines}</b> places will be filled by Camel Engine players: computers, marked "(computer)", playing real games.</p></div>` : '';
      const pj = pjFill || (ev.projection && ev.projection.players >= 2 ? `<div class="bk-path"><h3 class="sec-title">How it looks right now</h3><p>${ev.projection.players} registered → <b>${ev.projection.zones.length} zone${ev.projection.zones.length > 1 ? 's' : ''}</b> (${ev.projection.zones.join(' + ')} players). Each zone is a knockout with ${ev.zoneSize} places: when a zone has fewer than ${ev.zoneSize} players, the free places become <b>byes</b> (those players go straight to the next round), so every zone always ends with the quarter-finals, semi-finals and the final.</p></div>` : '');
      body.innerHTML = `<button class="x" type="button" data-close aria-label="Close">&times;</button>
        <span class="t-tag">${esc((STATUS[ev.status] || [''])[0])}</span><h2>${esc(ev.title)}</h2>
        <p class="muted">${fmt(ev.startsAt)}</p>${prizeBoxes(ev)}${ev.status === 'open' ? how(ev) + pj : ''}${mine}${podium}${zoneBlock}${finBlock}
        ${ev.status !== 'open' && !zoneBlock && !finBlock ? '<p class="muted">No matches to show.</p>' : ''}`;
      body.querySelector('[data-close]').addEventListener('click', () => dlg.close());
      body.querySelectorAll('[data-zone]').forEach(b => b.addEventListener('click', () => showDetail(b.dataset.ev, b.dataset.zone)));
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

  function askEngineNotice(ev) {
    return new Promise(resolve => {
      const dlg = $('dlgEngine'), agree = $('engAgree'), go = $('engGo');
      dlg.querySelector('[data-close]').onclick = () => dlg.close();
      agree.checked = false; go.disabled = true; $('engFee').textContent = money(ev.fee) + ' (taken from your wallet)';
      let answered = false;
      const done = v => { if (answered) return; answered = true; agree.onchange = null; go.onclick = null; dlg.onclose = null; if (dlg.open) dlg.close(); resolve(v); };
      agree.onchange = () => { go.disabled = !agree.checked; };
      go.onclick = () => done(agree.checked);
      dlg.onclose = () => done(false);
      if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
    });
  }
  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.dataset.id, act = b.dataset.act;
    if (act === 'detail') return showDetail(id);
    const out = $('m' + id), ev = events.find(x => String(x.id) === String(id));
    let engineOk = false;
    if (act === 'join' && ev && ev.engineFill) {                    // the notice must be accepted BEFORE paying
      engineOk = await askEngineNotice(ev);
      if (!engineOk) return;
    } else if (act === 'join' && !confirm(`Register for ${ev ? ev.title : 'this event'}? ${money(ev ? ev.fee : 0)} will be taken from your wallet.`)) return;
    if (act === 'leave' && !confirm('Leave this event? Your entry fee is refunded to your wallet.')) return;
    b.disabled = true; out.className = 'msg2'; out.textContent = 'Please wait…';
    try {
      await request(`/events/${id}/register`, { method: act === 'join' ? 'POST' : 'DELETE', body: act === 'join' ? { engineOk } : undefined });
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

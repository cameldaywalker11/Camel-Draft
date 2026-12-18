/*
 * home.js
 * The page players land on after logging in: profile (photo, name, player ID, division),
 * and the game modes (Play Division, Play 1v1, Events).
 *
 * Backend routes used (all need the login token):
 *   GET /players/me                  -> { player: { firstName, lastName, profilePictureUrl, playerId, division, divisionPlayed, divisionWins } }
 *   GET /players/divisions           -> { divisions: [{ level, name, windowMatches, winsRequired, autoPromoteTop }] }
 *   GET /players/search?playerId=... -> { player: { playerId, name, profilePictureUrl, division }, profile: { rank, trophies, recent (last 5) ... } }
 *   GET /events                      -> the Sunday Special and other events (for the Events tile)
 *   GET /trophies                    -> { trophies: [{ id, name, amount, currency, awardedAt }], totalAmount }
 *   GET /leaderboard                 -> { players: [...], me: { rank, total, played, wins } }   (my own division)
 *   GET /wallet                      -> { balance }
 * Live play uses the game server (WebSocket). This page connects only to hear about challenges.
 */
(() => {
  if (!CamelAPI.requireLogin()) return;
  const { request, money, esc } = CamelAPI;
  const $ = id => document.getElementById(id);
  let me = null, divisions = [];

  const setMsg = (id, t, kind) => { $(id).textContent = t; $(id).className = 'msg ' + (kind || ''); };
  const notice = t => { $('notice').textContent = t; $('notice').hidden = !t; };
  const initials = (a, b) => ((a || '').charAt(0) + (b || '').charAt(0)).toUpperCase() || '?';

  // Shows the photo; if it is missing or fails to load, the initials show instead.
  function setPhoto(img, fallback, url, text) {
    fallback.textContent = text; fallback.hidden = false; img.hidden = true;
    if (!url) return;
    img.onload = () => { img.hidden = false; fallback.hidden = true; };
    img.onerror = () => { img.hidden = true; fallback.hidden = false; };
    img.src = url;
  }

  // ----- profile and division card -----
  let standing = null;                                          // my rank and wins in my own division
  const ruleOf = level => divisions.find(x => x.level === level);
  const nextPromotion = () => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + 1, 1)).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: 'UTC' }); };
  function drawProfile() {
    $('playerName').textContent = me.firstName + ' ' + me.lastName;
    $('playerId').textContent = me.playerId;
    setPhoto($('avatarImg'), $('avatarInitials'), me.profilePictureUrl, initials(me.firstName, me.lastName));
    const d = ruleOf(me.division), st = standing || { rank: null, total: 0, played: 0, wins: 0 };
    $('divBadge').textContent = 'DIV ' + me.division;
    $('tileDiv').textContent = me.division;
    $('divTitle').textContent = d ? d.name : 'Division ' + me.division;
    const rank = st.rank ? `Rank #${st.rank} of ${st.total}` : 'Play a match to get a rank';
    let pct = 0, sub;
    if (d && d.winsRequired) {
      pct = Math.min(100, Math.round(st.wins / d.winsRequired * 100));
      sub = `${st.wins} of ${d.winsRequired} wins needed (last ${d.windowMatches} matches) \u00b7 ${rank}`;
    } else if (d && d.autoPromoteTop) {
      pct = st.rank ? Math.min(100, Math.round(d.autoPromoteTop / st.rank * 100)) : 0;
      sub = `${rank} \u00b7 the top ${d.autoPromoteTop} move up`;
    } else sub = `Top division \u00b7 ${rank}`;
    $('divFill').style.width = pct + '%';
    $('divBar').setAttribute('aria-valuenow', pct);
    const zoneText = { top_rank: 'moving up', wins: 'moving up', stay: 'staying', eliminated: 'in the elimination zone' }[st.zone];
    $('divSub').textContent = zoneText ? `${sub} \u00b7 ${zoneText}` : sub;
    drawLadder(d);
  }
  function drawLadder(d) {
    $('divLead').textContent = d && d.level === 1 ? 'You are at the top. You meet other Division 1 players.' : `You only meet players in Division ${me.division}.`;
    if (!d) $('ruleMain').innerHTML = '';
    else if (d.league) {
      const L = d.league, parts = [`Divisions 3, 2 and 1 are <b>ranked leagues of ${L.size} players</b> each. Rankings are settled at the <b>start of every month</b>.`];
      if (d.level > 1) parts.push(`The <b>first ${L.promote}</b> move up to Division ${d.level - 1}.`);
      parts.push(`The next ${L.size - L.promote - L.relegate} stay.`);
      parts.push(`The <b>last ${L.relegate}</b> (ranks ${L.size - L.relegate + 1} to ${L.size}) drop to Division ${d.level + 1}.`);
      if (d.level === 3) parts.push('Free seats here are filled by players coming up from Division 4.');
      $('ruleMain').innerHTML = parts.join(' ');
    } else {
      let t = `At the <b>start of every month</b> the ranking decides: the <b>top ${d.autoPromoteTop}</b> move up`;
      if (d.winsRequired) t += `, then up to <b>${d.winsSlots} more</b> players with <b>at least ${d.winsRequired} wins in their last ${d.windowMatches} matches</b> (not in a row) move up too`;
      t += `. The next <b>${d.staySlots}</b> stay in the division.`;
      t += d.level < 10 ? ' Everyone else is <b>eliminated and drops one division</b>.' : ' Division 10 is the bottom, so nobody drops out of it.';
      if (d.level === 4) t += ' Only as many players move up as there are free seats in Division 3.';
      $('ruleMain').innerHTML = t;
    }
    $('ruleMedal').innerHTML = 'Divisions are free to play: no money is paid. The top 3 of every division each month win a gold, silver or bronze medal trophy.';
    $('ruleRank').innerHTML = `Your rank comes from your <b>last ${d ? d.windowMatches : 10} matches</b> in this division. It works fairly for a player who plays a few matches and one who plays many. A tie goes to the lower average time per move.`;
    $('ruleNext').innerHTML = d ? `Next monthly result: <b>${nextPromotion()}</b>. Match limits: every move within 30 seconds; after 50 moves with no capture a draw is offered (the third time it is compulsory).` : '';
  }

  // ----- trophies (a failure here must not break the rest of the page) -----
  async function loadTrophies() {
    try {
      const r = await request('/trophies');
      const list = r.trophies || [];
      $('trophyEmpty').hidden = list.length > 0;
      $('trophyCount').textContent = list.length ? `${list.length} earned \u00b7 ${money(r.totalAmount)} in total` : '';
      $('trophyList').innerHTML = list.map(t => `<li class="trophy">
        <span class="cup" aria-hidden="true"></span>
        <div class="tname">${esc(t.name)}</div>
        <div class="tamt">${money(t.amount)}</div>
        <div class="tdate">${new Date(t.awardedAt).toLocaleDateString('en-GB', { dateStyle: 'medium' })}</div>
      </li>`).join('');
    } catch (e) {
      $('trophyEmpty').hidden = true;
      $('trophyCount').textContent = 'Could not load your trophies.';
    }
  }

  // ----- the Events tile and a message when my event match is ready -----
  // "17 players online" at the top of the page
  async function loadOnline() {
    try {
      const { online } = await request('/players/online');
      $('onlineNum').textContent = online; $('onlineBar').hidden = false;
    } catch (e) { /* the number just stays as it was */ }
  }

  async function loadEventTile() {
    try {
      const r = await request('/events');
      const waiting = r.events.find(e => e.myMatch && e.myMatch.status === 'ready');
      if (waiting) showEventNote(`Your ${waiting.title} match (${waiting.myMatch.roundLabel}) is ready.`, 'play.html?event=' + waiting.myMatch.id, 'Join match');
      const ev = r.events.find(e => e.status === 'open') || r.events[0];
      if (!ev) return;
      const when = new Date(ev.startsAt).toLocaleString('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
      $('evTag').textContent = ev.registered ? 'You are registered' : ev.status === 'running' ? 'Playing now' : ev.title;
      $('evDesc').textContent = ev.status === 'running' ? `${ev.title} is on. Open it to see your zone and match.` :
        `${ev.title}: ${when} (Ghana time). Entry GHS ${ev.fee}. Zone winners get GHS ${ev.zonePrize}; the final gives GHS ${ev.prizes.gold} / ${ev.prizes.silver} / ${ev.prizes.bronze}.`;
    } catch (e) { /* the tile keeps its default text */ }
  }
  function showEventNote(text, href, label) {
    $('evNoteText').textContent = text; $('evNoteLink').href = href; $('evNoteLink').textContent = label; $('evNote').hidden = false;
  }
  async function load() {
    try {
      const [p, dv, w] = await Promise.all([request('/players/me'), request('/players/divisions'), request('/wallet')]);
      me = p.player; divisions = dv.divisions;
      $('walletBalance').textContent = money(w.balance);
      try { standing = (await request('/leaderboard')).me; } catch (e) { standing = null; }
      drawProfile();
    } catch (e) { notice(e.message); }
    loadTrophies(); loadEventTile(); loadOnline(); setInterval(loadOnline, 20000);
  }

  // ----- System Worth (the server only answers the owner; for everybody else this stays hidden) -----
  (async () => {
    try {
      const w = await request('/players/system-worth'), c = w.current, m = x => 'GHS ' + Number(x).toFixed(2);
      const [y, mo] = c.month.split('-');
      $('wTotal').textContent = m(c.total); $('wTotal').classList.toggle('neg', c.total < 0);
      $('wMonth').textContent = new Date(Date.UTC(y, mo - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      $('wDays').textContent = w.daysLeft; $('wPrev').textContent = m(w.previous.total); $('wPct').textContent = w.feePercent;
      $('wFees').textContent = m(c.fees); $('wFeeGames').textContent = c.playerGames + ' player games';
      $('wEngine').textContent = m(c.engineNet); $('wEngine').classList.toggle('neg', c.engineNet < 0);
      $('wEngineGames').textContent = `engine won ${c.engineWon}, lost ${c.engineLost}`;
      $('wEvents').textContent = m(c.events); $('wEvents').classList.toggle('neg', c.events < 0); $('wEventsN').textContent = c.eventsCount + ' event' + (c.eventsCount === 1 ? '' : 's') + ' finished';
      $('wRate').textContent = c.engineWinRate === null ? '-' : c.engineWinRate + '%';
      $('worth').hidden = false;
    } catch (e) { /* not the owner: nothing to show */ }
  })();

  // ----- popups -----
  document.querySelectorAll('[data-open]').forEach(b => b.addEventListener('click', () => {
    const dlg = $(b.dataset.open); if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', '');
  }));
  document.querySelectorAll('dialog').forEach(dlg => {
    dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });       // click outside closes
    dlg.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => dlg.close()));
  });

  // ----- copy my ID -----
  $('copyId').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(me.playerId); $('copyId').textContent = 'Copied'; }
    catch (e) { $('copyId').textContent = 'Select and copy'; }
    setTimeout(() => { $('copyId').textContent = 'Copy'; }, 1800);
  });

  // ----- Play Division: the match is made on the play page -----
  $('findBtn').addEventListener('click', () => { location.href = 'play.html?mode=division'; });
  $('ultraBtn').addEventListener('click', () => { location.href = 'play.html?mode=ultra'; });

  // ----- Play 1v1: find a player by ID -----
  let found = null;
  $('searchId').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 8); });
  $('searchForm').addEventListener('submit', async e => {
    e.preventDefault();
    const id = $('searchId').value;
    $('found').hidden = true; $('foundProf').hidden = true; found = null;
    if (!/^[1-9]\d{7}$/.test(id)) return setMsg('searchMsg', 'A player ID has 8 digits.', 'err');
    $('searchBtn').disabled = true; setMsg('searchMsg', 'Searching…');
    try {
      const r = await request('/players/search?playerId=' + encodeURIComponent(id));
      found = r.player;
      $('foundProf').innerHTML = CamelProfile.html(r.profile); $('foundProf').hidden = !r.profile;
      $('foundName').textContent = found.name;
      $('foundMeta').textContent = `ID ${found.playerId} · Division ${found.division}`;
      setPhoto($('foundImg'), $('foundInitials'), found.profilePictureUrl, initials(found.name));
      $('found').hidden = false; setMsg('searchMsg', '');
    } catch (err) { setMsg('searchMsg', err.message, 'err'); }
    $('searchBtn').disabled = false;
  });
  $('challengeBtn').addEventListener('click', () => {
    if (found) location.href = 'play.html?challenge=' + encodeURIComponent(found.playerId);
  });

  // ----- hear about challenges while I am on this page -----
  let ws = null, challengeId = null, retry = 0, chTimer = null;
  function listen() {
    ws = new WebSocket(CamelAPI.WS_URL);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: CamelAPI.getToken() }));
    ws.onmessage = e => {
      let m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.type === 'ready' && m.ultra) {
        document.querySelectorAll('.uStake').forEach(e => { e.textContent = Number(m.ultra.stake).toString(); });
        document.querySelectorAll('.uPay').forEach(e => { e.textContent = Number(m.ultra.payout).toFixed(2); });
      }
      if (m.type === 'ready') { retry = 0; if (m.inGame) location.href = 'play.html'; }            // I have a game running: go back to it
      if (m.type === 'challenge_received') showChallenge(m);
      if (m.type === 'event_ready') showEventNote(`Your ${m.title || 'event'} match (${m.roundLabel}) is ready${m.opponent ? ' against ' + m.opponent.name : ''}.`, 'play.html?event=' + m.matchId, 'Join match');
      if (m.type === 'event_update') { $('evNoteText').textContent = m.text; $('evNoteLink').href = 'events.html'; $('evNoteLink').textContent = 'Open Events'; $('evNote').hidden = false; loadEventTile(); }
      if (m.type === 'challenge_ended' && m.challengeId === challengeId) closeChallenge();
    };
    ws.onclose = ev => { if (ev.code !== 4401) setTimeout(listen, Math.min(8000, 800 * ++retry)); };
  }
  function showChallenge(m) {
    challengeId = m.challengeId;
    $('chName').textContent = m.from.name;
    $('chMeta').textContent = `ID ${m.from.playerId} \u00b7 Division ${m.from.division} challenges you to a friendly game.`;
    setPhoto($('chImg'), $('chIni'), m.from.profilePictureUrl, initials(m.from.name));
    let left = Math.round(m.expiresInMs / 1000);
    setMsg('chMsg', `Answer within ${left} seconds.`);
    clearInterval(chTimer);
    chTimer = setInterval(() => { left--; if (left <= 0) closeChallenge(); else setMsg('chMsg', `Answer within ${left} seconds.`); }, 1000);
    const d = $('dlgChallenge'); if (!d.open) d.showModal();
  }
  function closeChallenge() { clearInterval(chTimer); challengeId = null; const d = $('dlgChallenge'); if (d.open) d.close(); }
  $('chAccept').addEventListener('click', () => { const id = challengeId; location.href = 'play.html?accept=' + encodeURIComponent(id); });
  $('chDecline').addEventListener('click', () => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'decline', challengeId })); closeChallenge(); });

  $('logoutBtn').addEventListener('click', CamelAPI.logout);
  load();
  listen();
})();

/*
 * notify.js
 * The notification bell (home page and Events page).
 * It lists: the Sunday Special (or any open event) with its start time, and the messages you send with
 * node scripts/announce.js. The red number counts what the player has not opened yet (remembered in this browser only).
 *   GET /events          -> the open events (start time, how many registered)
 *   GET /events/notices  -> messages from the organiser
 */
(() => {
  const mount = document.getElementById('bellMount');
  if (!mount || typeof CamelAPI === 'undefined') return;
  const { request, esc } = CamelAPI;
  const KEY = 'camelSeen';
  const get = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) { return {}; } };
  const set = v => { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* private window: the number just comes back */ } };
  const when = iso => new Date(iso).toLocaleString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' (Ghana time)';

  mount.innerHTML = '<span class="bell-wrap"><button class="bell" type="button" id="bellBtn" aria-label="Notifications" aria-expanded="false">&#128276;<span class="badge" id="bellBadge" hidden>0</span></button><div class="bell-panel" id="bellPanel" hidden></div></span>';
  const btn = document.getElementById('bellBtn'), panel = document.getElementById('bellPanel'), badge = document.getElementById('bellBadge');
  let items = [];

  async function load() {
    try {
      const [ev, nt] = await Promise.all([request('/events'), request('/events/notices')]);
      const seen = get();
      items = [];
      for (const e of ev.events || []) {
        const text = e.status === 'open' ? `Starts ${when(e.startsAt)}. ${e.playersCount || 0} registered so far, entry ${CamelAPI.money(e.fee)}.${e.registered ? ' You are registered.' : ''}`
          : `Playing now. ${e.registered ? 'Open Events to see your match.' : 'Registration is closed.'}`;
        items.push({ key: 'ev' + e.id + e.status, title: e.title, text, kind: 'event', href: 'events.html' });
      }
      for (const n of nt.notices || []) items.push({ key: 'n' + n.id, title: n.title, text: n.body, kind: n.kind, at: n.createdAt });
      items.forEach(i => { i.isNew = !seen[i.key]; });
      draw();
    } catch (e) { /* the bell stays quiet if the server is not reachable */ }
  }
  function draw() {
    const n = items.filter(i => i.isNew).length;
    badge.hidden = n === 0; badge.textContent = n;
    panel.innerHTML = '<h4>Notifications</h4>' + (items.length
      ? items.map(i => `<div class="bell-item ${i.isNew ? 'new' : ''}"><b>${esc(i.title)}</b>${i.text ? `<span>${esc(i.text)}</span>` : ''}${i.at ? `<small>${new Date(i.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })}</small>` : ''}${i.href ? `<small><a href="${i.href}">Open</a></small>` : ''}</div>`).join('')
      : '<div class="bell-item"><span>Nothing new right now.</span></div>');
  }
  btn.addEventListener('click', () => {
    const open = panel.hidden; panel.hidden = !open; btn.setAttribute('aria-expanded', String(open));
    if (open) { const seen = get(); items.forEach(i => { seen[i.key] = 1; }); set(seen); setTimeout(() => { items.forEach(i => { i.isNew = false; }); badge.hidden = true; }, 1500); }
  });
  document.addEventListener('click', e => { if (!panel.hidden && !mount.contains(e.target)) { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); draw(); } });
  load(); setInterval(load, 60000);
})();

/*
 * Put a message in every player's notification bell (home page and Events page).
 *
 *   node scripts/announce.js "Sunday Special" "Registration closes at 11:55. Be early!" [--kind event] [--days 7]
 *   node scripts/announce.js --list                 shows the current messages with their numbers
 *   node scripts/announce.js --delete 3             removes message number 3
 *
 * --kind  info (default) | event | update      --days  the message disappears after this many days (default: it stays)
 * Run it from the backend folder. On Render, use the Shell tab of the backend service, or run it on your computer
 * (your .env points to the same database).
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../src/config/db');
const args = process.argv.slice(2);
const flag = name => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : undefined; };

(async () => {
  if (args.includes('--list')) {
    const { rows } = await db.query('select id, kind, title, body, created_at, expires_at from announcements order by id desc limit 30');
    rows.forEach(r => console.log(`#${r.id} [${r.kind}] ${r.title} - ${r.body}${r.expires_at ? ' (until ' + r.expires_at.toISOString() + ')' : ''}`));
    if (!rows.length) console.log('No messages.');
  } else if (flag('delete')) {
    const r = await db.query('delete from announcements where id = $1', [Number(flag('delete'))]);
    console.log(r.rowCount ? 'Removed.' : 'No message with that number.');
  } else {
    const [title, body = ''] = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
    if (!title) { console.log('Usage: node scripts/announce.js "Title" "Message" [--kind info|event|update] [--days 7]'); process.exit(1); }
    const kind = ['info', 'event', 'update'].includes(flag('kind')) ? flag('kind') : 'info';
    const days = Number(flag('days'));
    const { rows: [r] } = await db.query(
      `insert into announcements (title, body, kind, expires_at) values ($1, $2, $3, case when $4::numeric > 0 then now() + ($4::numeric || ' days')::interval end) returning id`,
      [title.slice(0, 120), body.slice(0, 500), kind, Number.isFinite(days) ? days : 0]);
    console.log('Message sent to every player. Its number is #' + r.id);
  }
  await db.pool.end();
})().catch(err => { console.error(err.message); process.exit(1); });

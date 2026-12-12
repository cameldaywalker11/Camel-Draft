/*
 * Run the monthly promotion by hand:
 *   npm run promote            runs it for this month, only if it has not run yet
 *   npm run promote -- --force runs it NOW even if this month already ran (for testing)
 * The server also does this by itself at the start of every month.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const db = require('../src/config/db');
const { runPromotion, monthOf } = require('../src/services/promotion.service');

(async () => {
  const force = process.argv.includes('--force');
  const month = force ? `${monthOf(new Date())}-manual-${Date.now()}` : monthOf(new Date());
  const result = await runPromotion(month);
  console.log(result.ran ? 'Monthly result done:' : 'Already done for this month.', JSON.stringify(result, null, 2));
  await db.pool.end();
})().catch(err => { console.error(err); process.exit(1); });

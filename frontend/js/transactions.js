/*
 * transactions.js
 * Transactions page: the logged-in player's own transactions, with filters.
 *
 * Backend route this page expects (needs the login token):
 *   GET /transactions?type=&status=&page=&limit=
 *     -> { transactions: [...], page, hasMore }
 * The backend must read the phone number from the login token and run:
 *   select * from transactions where phone_number = <that number> order by created_at desc
 * It must never take the phone number from the request.
 */
(() => {
  if (!CamelAPI.requireLogin()) return;
  const { request, txRow } = CamelAPI;
  const $ = id => document.getElementById(id);
  const LIMIT = 20;
  let page = 1, loading = false;

  async function load(reset) {
    if (loading) return;
    loading = true;
    if (reset) { page = 1; $('list').innerHTML = ''; }
    $('loading').hidden = false; $('empty').hidden = true; $('err').textContent = ''; $('moreBtn').hidden = true;
    const q = new URLSearchParams({ page, limit: LIMIT });
    if ($('fType').value) q.set('type', $('fType').value);
    if ($('fStatus').value) q.set('status', $('fStatus').value);
    try {
      const r = await request('/transactions?' + q);
      $('list').insertAdjacentHTML('beforeend', r.transactions.map(txRow).join(''));
      $('empty').hidden = $('list').children.length > 0;
      $('moreBtn').hidden = !r.hasMore;
    } catch (e) { $('err').textContent = e.message; }
    $('loading').hidden = true; loading = false;
  }

  $('fType').addEventListener('change', () => load(true));
  $('fStatus').addEventListener('change', () => load(true));
  $('moreBtn').addEventListener('click', () => { page++; load(false); });
  $('logoutBtn').addEventListener('click', CamelAPI.logout);
  load(true);
})();

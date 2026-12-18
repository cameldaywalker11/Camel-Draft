/*
 * wallet.js
 * Wallet page: shows the balance, starts Paystack deposits, requests withdrawals
 * and lists the latest transactions. All data comes from the backend through api.js.
 *
 * Backend routes this page expects (all need the login token):
 *   GET  /wallet                          -> { balance, totalDeposited, totalWithdrawn }
 *   POST /wallet/deposit  { amount }      -> { authorizationUrl }   (Paystack payment page)
 *   GET  /wallet/deposit/:reference/status -> { status }            (pending | success | failed)
 *   POST /wallet/withdraw { amount, network, momoNumber }
 *   GET  /transactions?limit=5            -> { transactions: [...] }
 * The backend must check every amount again. Nothing here is trusted.
 */
(() => {
  if (!CamelAPI.requireLogin()) return;
  const { request, money, txRow } = CamelAPI;
  const $ = id => document.getElementById(id);
  const MIN_DEPOSIT = 1;
  let MIN_WITHDRAW = 3, WD_FEE = 1;       // the server sends the real values with the wallet
  let balance = 0;

  const amountOk = v => Number.isFinite(v) && v > 0 && Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
  function setMsg(el, text, kind) { el.textContent = text; el.className = 'msg ' + (kind || ''); }

  async function loadWallet() {
    const w = await request('/wallet');
    balance = w.balance;
    $('balance').textContent = money(w.balance);
    $('totalDeposited').textContent = money(w.totalDeposited);
    $('totalWithdrawn').textContent = money(w.totalWithdrawn);
    if (w.withdrawal) { MIN_WITHDRAW = w.withdrawal.min; WD_FEE = w.withdrawal.fee; $('wdAmount').min = MIN_WITHDRAW; $('wdMinTxt').textContent = money(MIN_WITHDRAW); $('wdFeeTxt').textContent = money(WD_FEE); }
    showPreview();
  }
  function showPreview() {
    const a = parseFloat($('wdAmount').value);
    $('wdPreview').textContent = amountOk(a) && a > WD_FEE ? `Fee ${money(WD_FEE)}. You receive ${money(Math.round((a - WD_FEE) * 100) / 100)} on your phone.` : '';
  }
  $('wdAmount').addEventListener('input', showPreview);
  async function loadRecent() {
    const r = await request('/transactions?limit=5');
    $('recent').innerHTML = r.transactions.map(txRow).join('');
    $('recentEmpty').hidden = r.transactions.length > 0;
  }
  async function refresh() {
    try { await Promise.all([loadWallet(), loadRecent()]); }
    catch (e) { showNotice(e.message); }
  }
  function showNotice(text) { const n = $('notice'); n.textContent = text; n.hidden = !text; }

  // ----- Deposit -----
  document.querySelectorAll('.quick [data-amt]').forEach(b =>
    b.addEventListener('click', () => { $('depAmount').value = b.dataset.amt; $('depAmount').focus(); }));

  $('depositForm').addEventListener('submit', async e => {
    e.preventDefault();
    const amount = parseFloat($('depAmount').value);
    if (!amountOk(amount)) return setMsg($('depMsg'), 'Enter an amount in cedis, with at most 2 decimal places.', 'err');
    if (amount < MIN_DEPOSIT) return setMsg($('depMsg'), 'The minimum deposit is ' + money(MIN_DEPOSIT) + '.', 'err');
    $('depBtn').disabled = true; setMsg($('depMsg'), 'Contacting Paystack…');
    try {
      const r = await request('/wallet/deposit', { method: 'POST', body: { amount } });
      if (r.authorizationUrl) { location.href = r.authorizationUrl; return; }   // go to the Paystack payment page
      setMsg($('depMsg'), 'Paystack did not give a payment page. Please try again.', 'err');
    } catch (err) { setMsg($('depMsg'), err.message, 'err'); }
    $('depBtn').disabled = false;
  });

  // ----- Withdraw -----
  function cleanNumber(v) {
    const d = v.replace(/[\s-]/g, '');
    if (/^0\d{9}$/.test(d)) return '+233' + d.slice(1);
    if (/^\+233\d{9}$/.test(d)) return d;
    return null;
  }
  $('withdrawForm').addEventListener('submit', async e => {
    e.preventDefault();
    const amount = parseFloat($('wdAmount').value), network = $('wdNetwork').value, momoNumber = cleanNumber($('wdNumber').value);
    const m = $('wdMsg');
    if (!amountOk(amount)) return setMsg(m, 'Enter an amount in cedis, with at most 2 decimal places.', 'err');
    if (amount < MIN_WITHDRAW) return setMsg(m, 'The minimum withdrawal is ' + money(MIN_WITHDRAW) + '.', 'err');
    if (amount > balance) return setMsg(m, 'You only have ' + money(balance) + ' available.', 'err');
    if (!network) return setMsg(m, 'Choose your mobile money network.', 'err');
    if (!momoNumber) return setMsg(m, 'Enter a valid Ghana number, like 0241234567.', 'err');
    $('wdBtn').disabled = true; setMsg(m, 'Sending your request…');
    try {
      const r = await request('/wallet/withdraw', { method: 'POST', body: { amount, network, momoNumber } });
      setMsg(m, 'Withdrawal requested: ' + money(amount) + ' taken from your wallet. You receive ' + money(r.receive !== undefined ? r.receive : amount - WD_FEE) + ' (fee ' + money(WD_FEE) + ') on ' + network + ' ' + momoNumber + '.', 'ok');
      $('wdAmount').value = ''; await refresh();
    } catch (err) { setMsg(m, err.message, 'err'); }
    $('wdBtn').disabled = false;
  });

  // ----- Coming back from Paystack (the address then ends with ?reference=...) -----
  async function checkReturnFromPaystack() {
    const ref = new URLSearchParams(location.search).get('reference');
    if (!ref) return;
    showNotice('Checking your payment…');
    for (let i = 0; i < 8; i++) {
      try {
        const r = await request('/wallet/deposit/' + encodeURIComponent(ref) + '/status');
        if (r.status === 'success') { showNotice('Payment received. Your balance has been updated.'); break; }
        if (r.status === 'failed' || r.status === 'cancelled') { showNotice('That payment did not go through. You were not charged by Camel Draft.'); break; }
      } catch (e) { showNotice(e.message); break; }
      if (i === 7) showNotice('Your payment is still being confirmed. Refresh in a minute.');
      await new Promise(r => setTimeout(r, 2500));
    }
    history.replaceState(null, '', location.pathname);   // remove ?reference= from the address bar
    refresh();
  }

  $('logoutBtn').addEventListener('click', CamelAPI.logout);
  refresh().then(checkReturnFromPaystack);
})();

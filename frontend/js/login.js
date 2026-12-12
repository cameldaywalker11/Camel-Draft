/*
 * login.js
 * Log in with a phone number and PIN.
 *   POST /auth/login { phone, pin } -> { token, player }
 * The token is saved in the browser and the other pages send it with every request.
 */
(() => {
  const $ = id => document.getElementById(id);
  const msg = (text, kind) => { $('loginMsg').textContent = text; $('loginMsg').className = 'msg ' + (kind || ''); };

  $('showPin').addEventListener('change', e => { $('pin').type = e.target.checked ? 'text' : 'password'; });

  // 0241234567 or +233241234567. Other countries: +<country code><number>.
  function cleanPhone(v) {
    const d = v.replace(/[\s-]/g, '');
    if (/^0\d{9}$/.test(d)) return '+233' + d.slice(1);
    if (/^\+[1-9]\d{7,14}$/.test(d)) return d;
    return null;
  }

  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const phone = cleanPhone($('phone').value), pin = $('pin').value;
    if (!phone) return msg('Enter a valid phone number, like 0241234567.', 'err');
    if (!/^\d{4,6}$/.test(pin)) return msg('Your PIN is 4 to 6 digits.', 'err');
    $('loginBtn').disabled = true; msg('Logging in…');
    try {
      const r = await CamelAPI.request('/auth/login', { method: 'POST', body: { phone, pin }, public: true });
      CamelAPI.setToken(r.token);
      location.href = SITE.afterLogin;
    } catch (err) {
      msg(err.message, 'err');
      $('loginBtn').disabled = false;
    }
  });
})();

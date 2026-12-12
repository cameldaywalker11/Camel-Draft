/*
 * signup.js
 * Sign up in two steps. NOTHING is saved on the server until the email is verified.
 *   Step 1  POST /auth/signup/start  { firstName, lastName, otherName, phone, email, pin, picture }
 *           (picture = profile photo, shrunk here to a small square JPEG data URL; it is required)
 *           -> the server emails a 6-digit code and keeps the details in memory for 10 minutes
 *   Step 2  POST /auth/signup/verify { phone, code }
 *           -> right code: the account is saved for the first time and we get { token, player }
 *   Resend  POST /auth/signup/resend { phone }
 */
(() => {
  const $ = id => document.getElementById(id);
  const msg = (id, text, kind) => { $(id).textContent = text; $(id).className = 'msg ' + (kind || ''); };
  let phone = null, countdown = null, picture = null;

  // ----- Profile photo: centre-crop to a square, shrink to 320x320 JPEG under ~140 KB -----
  function shrinkImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onload = () => {
        const side = Math.min(img.naturalWidth, img.naturalHeight), S = 320;
        const c = document.createElement('canvas'); c.width = c.height = S;
        const g = c.getContext('2d');
        g.fillStyle = '#fff'; g.fillRect(0, 0, S, S);
        g.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, S, S);
        URL.revokeObjectURL(url);
        let q = 0.85, out = c.toDataURL('image/jpeg', q);
        while (out.length > 140 * 1024 * 1.37 && q > 0.3) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
        resolve(out);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }
  $('photo').addEventListener('change', async e => {
    const f = e.target.files[0];
    if (!f) return;
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { picture = null; return msg('detailsMsg', 'Choose a JPG, PNG or WebP picture.', 'err'); }
    try {
      picture = await shrinkImage(f);
      $('avatarImg').src = picture; $('avatarImg').hidden = false; $('avatarHint').hidden = true;
      $('photoBtn').textContent = 'Change photo'; msg('detailsMsg', '');
    } catch (err) { picture = null; msg('detailsMsg', 'We could not read that picture. Try another one.', 'err'); }
  });
  $('photoBtn').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('photo').click(); } });

  $('showPin').addEventListener('change', e => { $('pin').type = $('pin2').type = e.target.checked ? 'text' : 'password'; });

  function cleanPhone(v) {
    const d = v.replace(/[\s-]/g, '');
    if (/^0\d{9}$/.test(d)) return '+233' + d.slice(1);
    if (/^\+[1-9]\d{7,14}$/.test(d)) return d;
    return null;
  }
  const maskEmail = e => { const [u, d] = e.split('@'); return u.slice(0, 2) + '***@' + d; };

  // "Send a new code" is locked for 60 seconds after each code.
  function startCountdown(seconds = 60) {
    clearInterval(countdown);
    let left = seconds;
    const tick = () => {
      $('resendBtn').disabled = left > 0;
      $('resendBtn').textContent = left > 0 ? `Send a new code (${left}s)` : 'Send a new code';
      if (left-- <= 0) clearInterval(countdown);
    };
    tick(); countdown = setInterval(tick, 1000);
  }
  function show(step) {
    $('stepDetails').hidden = step !== 'details';
    $('stepCode').hidden = step !== 'code';
    (step === 'code' ? $('code') : $('firstName')).focus();
  }

  // ----- Step 1 -----
  $('detailsForm').addEventListener('submit', async e => {
    e.preventDefault();
    const m = t => msg('detailsMsg', t, 'err');
    const firstName = $('firstName').value.trim(), lastName = $('lastName').value.trim(), otherName = $('otherName').value.trim();
    const email = $('email').value.trim(), pin = $('pin').value;
    phone = cleanPhone($('phone').value);
    if (!firstName || !lastName) return m('Enter your first name and last name.');
    if (!phone) return m('Enter a valid phone number, like 0241234567.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return m('Enter a valid email address.');
    if (!/^\d{4,6}$/.test(pin)) return m('Your PIN must be 4 to 6 digits.');
    if (pin !== $('pin2').value) return m('The two PINs do not match.');
    if (!picture) return m('Add your profile picture.');
    if (!$('age').checked) return m('You must be 18 or older to sign up.');

    $('sendBtn').disabled = true; msg('detailsMsg', 'Sending the code…');
    try {
      await CamelAPI.request('/auth/signup/start', { method: 'POST', public: true,
        body: { firstName, lastName, otherName: otherName || undefined, phone, email, pin, picture } });
      $('codeSub').textContent = `We sent a 6-digit code to ${maskEmail(email)}. Your account is created only after you enter it.`;
      msg('detailsMsg', ''); msg('codeMsg', '');
      show('code'); startCountdown(60);
    } catch (err) { m(err.message); }
    $('sendBtn').disabled = false;
  });

  // ----- Step 2 -----
  $('codeForm').addEventListener('submit', async e => {
    e.preventDefault();
    const code = $('code').value.trim();
    if (!/^\d{6}$/.test(code)) return msg('codeMsg', 'Enter the 6-digit code.', 'err');
    $('verifyBtn').disabled = true; msg('codeMsg', 'Checking…');
    try {
      const r = await CamelAPI.request('/auth/signup/verify', { method: 'POST', public: true, body: { phone, code } });
      CamelAPI.setToken(r.token);
      msg('codeMsg', 'Account created. Taking you in…', 'ok');
      setTimeout(() => { location.href = SITE.afterLogin; }, 700);
    } catch (err) {
      msg('codeMsg', err.message, 'err');
      $('verifyBtn').disabled = false;
    }
  });
  $('code').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6); });

  $('resendBtn').addEventListener('click', async () => {
    $('resendBtn').disabled = true;
    try {
      await CamelAPI.request('/auth/signup/resend', { method: 'POST', public: true, body: { phone } });
      msg('codeMsg', 'A new code is on its way.', 'ok'); startCountdown(60);
    } catch (err) { msg('codeMsg', err.message, 'err'); $('resendBtn').disabled = false; }
  });
  $('backBtn').addEventListener('click', () => { clearInterval(countdown); show('details'); });
})();

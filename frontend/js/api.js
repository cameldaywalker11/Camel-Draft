/*
 * api.js
 * Shared helper for talking to the Camel Draft backend.
 * Used by wallet.js and transactions.js.
 *
 * Everything comes from the real backend and database. There is no sample data.
 */
const CamelAPI = (() => {
  const API_BASE = 'https://camel-draft-api.onrender.com/api'; // the live backend on Render
  const WS_URL = API_BASE.replace(/^http/, 'ws').replace(/\/api$/, '') + '/ws';   // the live game server
  const TOKEN_KEY = 'camelToken';               // the login token is saved here after login
  const LOGIN_PAGE = 'login.html';

  // ---------- formatting ----------
  const money = n => 'GHS ' + Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatDate = iso => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const TYPE_LABELS = { deposit: 'Deposit', withdrawal: 'Withdrawal', stake: 'Game stake', payout: 'Game winnings', refund: 'Refund' };
  const MONEY_IN = ['deposit', 'payout', 'refund']; // these add to the balance, the others subtract

  // ---------- login ----------
  const getToken = () => { try { return localStorage.getItem(TOKEN_KEY); } catch (e) { return null; } };
  function requireLogin() {
    if (!getToken()) { location.href = LOGIN_PAGE; return false; }
    return true;
  }
  function setToken(token) { try { localStorage.setItem(TOKEN_KEY, token); } catch (e) {} }
  function logout() {
    try { localStorage.removeItem(TOKEN_KEY); } catch (e) {}
    location.href = LOGIN_PAGE;
  }

  // ---------- requests to the backend ----------
  // Pass { public: true } for pages that do not need a login (sign up, log in).
  async function request(path, { method = 'GET', body, public: isPublic = false } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (!isPublic) headers.Authorization = 'Bearer ' + getToken();
    let res;
    try {
      res = await fetch(API_BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    } catch (e) {
      throw new Error('Cannot reach the server. Check your internet connection and try again.');
    }
    if (res.status === 401 && !isPublic) { logout(); throw new Error('Please log in again.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message || 'Something went wrong. Please try again.');
    return data;
  }

  // One transaction as a list row (shared by the wallet page and the transactions page).
  function txRow(t) {
    const isIn = MONEY_IN.includes(t.type);
    const dim = t.status === 'failed' || t.status === 'cancelled';
    return `<li class="tx">
      <div class="what">${esc(TYPE_LABELS[t.type] || t.type)}<span class="pill ${esc(t.status)}">${esc(t.status)}</span></div>
      <div class="amt ${dim ? 'dim' : isIn ? 'in' : 'out'}">${isIn ? '+' : '\u2212'}${money(t.amount)}</div>
      <div class="when">${formatDate(t.created_at)}${t.description ? ' \u00b7 ' + esc(t.description) : ''}</div>
      <div class="after">${t.balance_after != null ? 'Balance ' + money(t.balance_after) : ''}</div>
      ${t.reference ? `<div class="meta">Ref: ${esc(t.reference)}</div>` : ''}
    </li>`;
  }

  return { request, money, formatDate, esc, txRow, requireLogin, logout, setToken, getToken, WS_URL, TYPE_LABELS, MONEY_IN };
})();

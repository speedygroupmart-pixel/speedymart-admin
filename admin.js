// Admin dashboard. Supabase Auth email + password. Every RPC below runs
// require_admin() on the server, so only active web_admins (or the app admin)
// see data. Invite and reset links come back to this page and land on the
// "set password" form.
const C = window.SPEEDY_CONFIG;
// The session lives in sessionStorage: it ends when the tab or browser is closed, so the
// dashboard asks for the password every time it is opened. Sessions saved by older versions
// in localStorage are removed so they can't sign anyone in.
try { Object.keys(localStorage).filter((k) => k.startsWith('sb-')).forEach((k) => localStorage.removeItem(k)); } catch {}
const sb = supabase.createClient(C.supabaseUrl, C.supabaseAnonKey, {
  auth: { storage: window.sessionStorage, persistSession: true },
});
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const when = (t) => (t ? new Date(t).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const ymd = (d) => d.toISOString().slice(0, 10);

// Guard rails (browser side; the server enforces access on every call).
const IDLE_LIMIT_MS = 30 * 60 * 1000;     // sign out after 30 minutes idle
const RECHECK_MS = 5 * 60 * 1000;         // re-confirm admin access every 5 minutes
const MAX_FAILED = 5;                     // failed sign-ins before a pause
const LOCK_MS = 5 * 60 * 1000;            // pause length
const MIN_PASSWORD = 10;
if (window.top !== window.self) window.top.location = window.self.location; // no framing

// Read before supabase-js clears the hash: invite and recovery links say their type.
const linkType = new URLSearchParams(location.hash.slice(1)).get('type');
let settingPassword = linkType === 'invite' || linkType === 'recovery';

// Eye button on every password field to show or hide what was typed.
const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.7 5.1A10 10 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2.2 3.2M6.6 6.6A17 17 0 0 0 2 12s3.5 7 10 7a9.7 9.7 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M2 2l20 20"/></svg>';
document.querySelectorAll('input[type=password]').forEach((input) => {
  const wrap = document.createElement('div');
  wrap.className = 'pw';
  input.replaceWith(wrap);
  wrap.appendChild(input);
  const btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'eye'; btn.innerHTML = EYE;
  btn.setAttribute('aria-label', 'Show password'); btn.setAttribute('aria-pressed', 'false');
  btn.onclick = () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.innerHTML = show ? EYE_OFF : EYE;
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    btn.setAttribute('aria-pressed', String(show));
    input.focus();
  };
  wrap.appendChild(btn);
});
// Hide again whenever a form is submitted, so the password is not left on screen.
document.addEventListener('submit', () => document.querySelectorAll('.pw input').forEach((i) => {
  i.type = 'password'; const b = i.nextElementSibling; b.innerHTML = EYE; b.setAttribute('aria-pressed', 'false'); b.setAttribute('aria-label', 'Show password');
}), true);

// Toasts replace browser popups and alert(): kind is 'err', 'ok' or 'info'.
const TOAST_ICON = {
  err: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>',
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
};
function toast(text, kind = 'info') {
  if (!text) return;
  const box = $('toasts');
  [...box.children].filter((t) => t.dataset.text === text).forEach((t) => t.remove()); // no duplicates
  const t = document.createElement('div');
  t.className = 'toast ' + kind; t.dataset.text = text;
  t.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  t.innerHTML = TOAST_ICON[kind] + '<span></span>';
  t.lastChild.textContent = text;
  box.appendChild(t);
  while (box.children.length > 3) box.firstChild.remove();
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 220); }, kind === 'err' ? 5000 : 3500);
}

// Friendly field checks instead of the browser's "Please include an '@'" bubbles.
// Runs before each form's own submit handler (capture phase) and stops it when a field is wrong.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const FIELD_NAMES = { email: 'your email', password: 'your password', forgotEmail: 'your email', inviteEmail: "the new admin's email", newPass: 'a new password', newPass2: 'the password again' };
function checkField(input) {
  const v = input.value.trim();
  const name = FIELD_NAMES[input.id] || 'this field';
  if (input.required && !v) return `Please enter ${name}.`;
  if (input.type === 'email' && v && !EMAIL_RE.test(v)) {
    return v.includes('@') ? `"${v}" doesn't look like a full email address. Check the part after the @.` : `"${v}" is missing the @. Enter a full email address, like name@gmail.com.`;
  }
  if (input.minLength > 0 && v && v.length < input.minLength) return `The password needs at least ${input.minLength} characters.`;
  return '';
}
document.addEventListener('submit', (e) => {
  const form = e.target;
  for (const input of form.querySelectorAll('input')) {
    const problem = checkField(input);
    if (problem) {
      e.preventDefault(); e.stopImmediatePropagation();
      input.classList.add('invalid'); input.focus();
      toast(problem, 'err');
      return;
    }
  }
}, true);
document.addEventListener('input', (e) => e.target.classList?.remove('invalid'));

function say(text, ok = false) {
  if (text) toast(text, ok ? 'ok' : 'err');
}
const AUTH_SUB = {
  signInForm: 'Welcome back. Sign in to manage Speedy Mart.',
  forgotForm: "We'll email you a link to choose a new password.",
  newPassForm: 'Almost there. Choose a password for your admin account.',
};
function showForm(id, title) {
  $('appView').classList.add('hidden'); $('authView').classList.remove('hidden');
  ['signInForm', 'forgotForm', 'newPassForm'].forEach((f) => $(f).classList.toggle('hidden', f !== id));
  $('authTitle').textContent = title;
  $('authSub').textContent = AUTH_SUB[id];
}
const showSignIn = (msg = '') => { showForm('signInForm', 'Admin sign in'); say(msg); };

let recheckTimer;
// Live view: numbers, health and issues refresh every minute while the dashboard is open.
setInterval(() => {
  if (!$('appView').classList.contains('hidden') && !document.hidden) {
    Promise.allSettled([loadStats(), loadHealth(), loadIssues(), orderPage === 0 ? loadOrders(true) : null]);
  }
}, 60 * 1000);
addEventListener('online', () => { netProblem(false); if (!$('appView').classList.contains('hidden')) loadAll(); });
addEventListener('offline', () => netProblem(true, 'You are offline. The dashboard will refresh when the connection is back.'));
// Full-screen spinner while access is checked and the dashboard loads, so it never looks stuck.
function loading(text) {
  $('loading').classList.toggle('hidden', !text);
  if (text) $('loadingText').textContent = text;
}
async function enterApp(freshSignIn = false) {
  loading('Checking admin access...');
  let error;
  try { ({ error } = await sb.rpc('get_dashboard_stats')); } catch (e) { error = e; }
  if (error) { loading(''); await sb.auth.signOut(); return showSignIn('This account does not have admin access.'); }
  if (freshSignIn) sb.rpc('record_admin_sign_in');
  clearInterval(recheckTimer);
  recheckTimer = setInterval(async () => {
    const { error: lost } = await sb.rpc('get_dashboard_stats');
    if (lost) { await sb.auth.signOut(); showSignIn('Your admin access has ended.'); }
  }, RECHECK_MS);
  touch();
  const { data } = await sb.auth.getUser();
  $('meEmail').textContent = data.user?.email ?? '';
  $('authView').classList.add('hidden'); $('appView').classList.remove('hidden');
  showTab(location.hash.slice(1));
  loading('Loading dashboard...');
  await loadAll();
  loading('');
}

function lockState() {
  try { return JSON.parse(localStorage.getItem('adminLock') || '{"n":0,"until":0}'); } catch { return { n: 0, until: 0 }; }
}
function saveLock(v) { try { localStorage.setItem('adminLock', JSON.stringify(v)); } catch {} }

$('signInForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const lock = lockState();
  if (lock.until > Date.now()) return say(`Too many failed attempts. Try again in ${Math.ceil((lock.until - Date.now()) / 60000)} min.`);
  const btn = $('signInBtn');
  btn.disabled = true;
  btn.innerHTML = '<span class="spin"></span>Signing in...';
  say('');
  let error;
  try {
    ({ error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('password').value }));
  } catch {
    error = { message: 'network' };
  }
  btn.disabled = false;
  btn.textContent = 'Sign in';
  $('password').value = '';
  if (error) {
    if (error.message === 'network') return say('Cannot reach the server. Check your internet and try again.');
    const n = lock.n + 1;
    saveLock(n >= MAX_FAILED ? { n: 0, until: Date.now() + LOCK_MS } : { n, until: 0 });
    return say(error.message === 'Invalid login credentials' ? 'Wrong email or password.' : /confirm/i.test(error.message) ? 'Open the invite email first to set up your account.' : 'Could not sign in. Try again in a moment.');
  }
  saveLock({ n: 0, until: 0 });
  say(''); enterApp(true);
});

if (C.googleSignIn) $('googleBox').classList.remove('hidden');
$('googleBtn').onclick = async () => {
  // Only emails already on the admin list get in; anyone else is signed out by enterApp().
  const { error } = await sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: C.adminSiteUrl } });
  if (error) say('Could not start Google sign in. Try again.');
};
const oauthReturn = /access_token|code=/.test(location.hash + location.search) && !linkType;

$('forgotLink').onclick = () => { showForm('forgotForm', 'Reset password'); $('forgotEmail').value = $('email').value; say(''); };
document.querySelectorAll('.backLink').forEach((b) => (b.onclick = () => showSignIn()));

$('forgotForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.resetPasswordForEmail($('forgotEmail').value.trim(), { redirectTo: C.adminSiteUrl });
  // Same reply either way, so the form does not reveal which emails are admins.
  if (error && /rate/i.test(error.message)) return say('Too many requests. Try again in a minute.');
  say('If that email is an admin, a reset link is on its way.', true);
});

$('newPassForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p = $('newPass').value;
  if (p.length < MIN_PASSWORD || !/[A-Za-z]/.test(p) || !/\d/.test(p)) {
    return say(`Use at least ${MIN_PASSWORD} characters with letters and numbers.`);
  }
  if (p !== $('newPass2').value) return say('The passwords do not match.');
  const { error } = await sb.auth.updateUser({ password: p });
  if (error) return say(/same|different/i.test(error.message) ? 'Choose a password you have not used before.' : /weak|short|characters/i.test(error.message) ? `Use at least ${MIN_PASSWORD} characters with letters and numbers.` : 'Could not save the password. Open the link from your email again.');
  settingPassword = false; say(''); enterApp(true);
});

async function logOut(msg = '') { clearInterval(recheckTimer); await sb.auth.signOut(); showSignIn(msg); }
$('logoutBtn').onclick = () => logOut();

let lastActive = Date.now();
const touch = () => { lastActive = Date.now(); };
['click', 'keydown', 'mousemove', 'scroll', 'touchstart'].forEach((ev) => addEventListener(ev, touch, { passive: true }));
setInterval(() => {
  if (!$('appView').classList.contains('hidden') && Date.now() - lastActive > IDLE_LIMIT_MS) {
    logOut('Signed out after 30 minutes of inactivity.');
  }
}, 60 * 1000);
$('refreshBtn').onclick = () => loadAll();
$('reportBtn').onclick = () => loadReport();
$('statusFilter').onchange = () => loadOrders(true);
$('orders').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-invoice]');
  if (b) openInvoice(b.dataset.invoice);
});

// Red bar at the top when the server cannot be reached; clears on the next success.
function netProblem(on, text) {
  const bar = $('netBar');
  if (!bar) return;
  bar.classList.toggle('hidden', !on);
  if (on) bar.textContent = text;
}

async function call(fn, args) {
  let data, error;
  try {
    ({ data, error } = await sb.rpc(fn, args));
  } catch (e) {
    netProblem(true, 'Cannot reach the server. Check your internet connection. Retrying automatically.');
    throw e;
  }
  if (error && /Failed to fetch|NetworkError|Load failed/i.test(error.message)) {
    netProblem(true, 'Cannot reach the server. Check your internet connection. Retrying automatically.');
    throw error;
  }
  netProblem(false);
  if (error) {
    // Only an expired or invalid token ends the session. A single failing
    // panel does not; lost admin access is caught by the 5 minute re-check.
    if (/JWT/i.test(error.message)) logOut('Session ended. Please sign in again.');
    else console.error(fn, error);
    throw error;
  }
  return data;
}

// Client-side paging: 10 rows per page, keeps the current page across refreshes.
const PAGE_SIZE = 10;
const pagers = {};
function pagedTable(id, rows, empty) {
  const p = (pagers[id] ??= { page: 0 });
  p.rows = rows;
  p.empty = empty;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  p.page = Math.min(p.page, pages - 1);
  $(id).innerHTML = rows.slice(p.page * PAGE_SIZE, (p.page + 1) * PAGE_SIZE).join('') || empty || '';
  const pager = $(id + 'Pager');
  if (!pager) return;
  pager.innerHTML = rows.length > PAGE_SIZE
    ? `<span>${p.page * PAGE_SIZE + 1}-${Math.min(rows.length, (p.page + 1) * PAGE_SIZE)} of ${rows.length}</span>` +
      `<button data-pg="-1" ${p.page === 0 ? 'disabled' : ''}>Previous</button>` +
      `<button data-pg="1" ${p.page >= pages - 1 ? 'disabled' : ''}>Next</button>`
    : '';
  pager.onclick = (e) => {
    const b = e.target.closest('button[data-pg]');
    if (!b || b.disabled) return;
    p.page += Number(b.dataset.pg);
    pagedTable(id, p.rows, p.empty);
  };
}

// Tabs: one section at a time; the choice is kept in the address (#orders,
// #riders/<id> for one rider's delivery history). Each switch is a history
// entry, so the browser's Back and Forward move between sections.
const TABS = ['overview', 'orders', 'daily', 'messages', 'riders', 'services', 'storage', 'admins'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let currentRoute = '';
function showTab(hash) {
  let [name, sub] = String(hash || '').split('/');
  if (!TABS.includes(name)) { name = 'overview'; sub = undefined; }
  const riderId = name === 'riders' && UUID_RE.test(sub || '') ? sub : null;
  const route = riderId ? `riders/${riderId}` : name;
  // Fix up a bad or empty address without adding a history entry.
  if (location.hash.slice(1) !== route) history.replaceState(null, '', '#' + route);
  document.querySelectorAll('#appView [data-tab]').forEach((el) => el.classList.toggle('off', el.dataset.tab !== name));
  document.querySelectorAll('#tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.go === name)));
  $('kycPanel').classList.toggle('hidden', !!riderId);
  $('riderHistory').classList.toggle('hidden', !riderId);
  if (route !== currentRoute) {
    currentRoute = route;
    scrollTo({ top: 0 });
    if (riderId) loadRiderHistory(riderId);
  }
}
function go(route) {
  if (location.hash.slice(1) === route) return showTab(route);
  location.hash = route; // adds a history entry; hashchange calls showTab
}
addEventListener('hashchange', () => {
  if (!$('appView').classList.contains('hidden')) showTab(location.hash.slice(1));
});
$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-go]');
  if (b) go(b.dataset.go);
});

// Red count on the Messages tab for contact messages not yet marked done.
function updateMsgBadge(rows) {
  const open = rows.filter((m) => !m.handled).length;
  $('msgBadge').textContent = open;
  $('msgBadge').classList.toggle('hidden', open === 0);
}

const kpi = (l, v, cls = '') => `<div class="kpi ${cls}"><div class="l">${esc(l)}</div><div class="v">${esc(v)}</div></div>`;
const flag = (n) => (Number(n) > 0 ? 'bad' : 'ok');

async function loadStats() {
  const s = await call('get_dashboard_stats');
  $('kpis').innerHTML = [
    kpi('Total sales', inr(s.totalSales)), kpi("Today's sales", inr(s.todaysSales)),
    kpi('Customers', s.totalCustomers), kpi("Today's orders", s.todaysOrders),
    kpi('Pending orders', s.pendingOrders), kpi('In progress', s.inFlightOrders),
    kpi('Delivered today', s.completedOrders), kpi('Low stock items', s.lowStockCount),
  ].join('');
}

async function loadReport() {
  const from = $('fromDate').value;
  const to = $('toDate').value;
  const out = $('reportMsg');
  out.textContent = '';
  if (from && to && from > to) {
    out.textContent = 'The "From" date must be on or before the "To" date.';
    return;
  }
  if (from && to && (new Date(to) - new Date(from)) / 864e5 > 365) {
    out.textContent = 'Pick a range of one year or less.';
    return;
  }
  let r;
  try {
    r = await call('get_sales_report', { from_date: from || null, to_date: to || null });
  } catch {
    out.textContent = 'Could not load the report for these dates. Try again.';
    return;
  }
  const label = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  $('reportKpis').innerHTML = [
    kpi('Orders placed', r.totalOrders),
    kpi('Delivered', r.completedOrders),
    kpi('Cancelled / rejected', Number(r.cancelledOrders) + Number(r.rejectedOrders)),
    kpi('Cash collected', inr(r.codCollection)),
  ].join('');
  $('fixedSales').textContent =
    `Showing ${label(r.periodStart)} to ${label(r.periodEnd)}. ` +
    `Delivered sales, not affected by the dates: today ${inr(r.dailySales)}, last 7 days ${inr(r.weeklySales)}, last 30 days ${inr(r.monthlySales)}.`;
  $('topProducts').innerHTML = (r.topProducts || []).map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.quantitySold)}</td></tr>`).join('')
    || '<tr><td colspan="2" class="small">No delivered orders in this range.</td></tr>';
}
// Keep the date pickers sensible: no future dates, and "To" never before "From".
const todayStr = new Date().toISOString().slice(0, 10);
$('fromDate').max = todayStr;
$('toDate').max = todayStr;
$('fromDate').addEventListener('change', () => { $('toDate').min = $('fromDate').value; });
$('toDate').addEventListener('change', () => { $('fromDate').max = $('toDate').value || todayStr; });

// Orders page through the server 10 at a time; orderCursors remembers how to get back.
let orderCursors = [null];
let orderPage = 0;
async function loadOrders(reset = true) {
  if (reset) { orderCursors = [null]; orderPage = 0; }
  const f = { scope: 'all', limit: 10 };
  if ($('statusFilter').value) f.statuses = [$('statusFilter').value];
  if (orderCursors[orderPage]) f.before = orderCursors[orderPage];
  const r = await call('get_orders_page', { filter: f });
  orderCursors[orderPage + 1] = r.nextBefore ?? null;
  const pages = Math.max(1, Math.ceil(r.totalCount / 10));
  $('orderCount').textContent = `(${r.totalCount} total)`;
  $('orders').innerHTML = (r.orders || []).map((o) => `<tr>
      <td>${esc(o.order_number ?? '#' + String(o.id).slice(0, 8))}</td>
      <td>${esc(when(o.placed_at))}</td>
      <td>${esc(o.customer_name)}${o.customer_mobile ? '<br><span class="small">' + esc(o.customer_mobile) + '</span>' : ''}</td>
      <td>${esc(inr(o.total))}</td>
      <td>${esc(o.payment_method)}</td>
      <td><span class="pill">${esc(o.status)}</span></td>
      <td>${o.status === 'Delivered' ? `<button class="linkbtn" data-invoice="${esc(o.id)}">Invoice</button>` : ''}</td></tr>`).join('')
    || '<tr><td colspan="7" class="small">No orders.</td></tr>';
  $('ordersPager').innerHTML = r.totalCount > 10
    ? `<span>Page ${orderPage + 1} of ${pages}</span>` +
      `<button data-op="-1" ${orderPage === 0 ? 'disabled' : ''}>Previous</button>` +
      `<button data-op="1" ${r.nextBefore ? '' : 'disabled'}>Next</button>`
    : '';
}
$('ordersPager').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-op]');
  if (!b || b.disabled) return;
  orderPage = Math.max(0, orderPage + Number(b.dataset.op));
  loadOrders(false);
});

async function loadMessages() {
  let rows;
  try { rows = await call('list_contact_messages', { max_rows: 500 }); }
  catch { $('messages').innerHTML = '<tr><td colspan="5" class="small">Contact messages are not set up on the server yet.</td></tr>'; return; }
  updateMsgBadge(rows);
  pagedTable('messages', rows.map((m) => `<tr>
      <td>${esc(when(m.created_at))}</td>
      <td>${esc(m.name)}</td>
      <td>${m.email ? `<a href="mailto:${esc(m.email)}">${esc(m.email)}</a>` : ''}${m.phone ? '<br>' + esc(m.phone) : ''}</td>
      <td class="wrap-text">${esc(m.message)}</td>
      <td><button class="linkbtn" data-msg="${esc(m.id)}" data-h="${m.handled ? '0' : '1'}">${m.handled ? 'Done (undo)' : 'Mark done'}</button></td></tr>`), '<tr><td colspan="5" class="small">No messages yet.</td></tr>');
}

async function loadAdmins() {
  let rows;
  try { rows = await call('list_web_admins'); }
  catch { $('admins').innerHTML = '<tr><td colspan="5" class="small">Admin accounts are not set up on the server yet.</td></tr>'; return; }
  const iAmOwner = rows.some((a) => a.isMe && a.isOwner);
  $('inviteForm').classList.toggle('hidden', !iAmOwner);
  pagedTable('admins', rows.map((a) => `<tr>
      <td>${esc(a.email)}${a.isMe ? ' <span class="small">(you)</span>' : ''}${a.isOwner ? ' <span class="pill owner">Main admin</span>' : ''}</td>
      <td>${esc(when(a.createdAt))}</td>
      <td>${a.pending ? '<span class="small">Not signed in yet</span>' : esc(when(a.lastSignInAt))}</td>
      <td><span class="pill${a.active && a.pending ? ' pending' : ''}">${!a.active ? 'Removed' : a.pending ? 'Invite pending' : 'Active'}</span></td>
      <td>${a.isMe || a.isOwner || !iAmOwner ? (a.active && a.pending && !a.isMe ? `<button class="linkbtn" data-resend="${esc(a.email)}">Resend invite</button>` : '') : `${a.active && a.pending ? `<button class="linkbtn" data-resend="${esc(a.email)}">Resend invite</button> &nbsp; ` : ''}<button class="linkbtn" data-admin="${esc(a.userId)}" data-on="${a.active ? '0' : '1'}">${a.active ? (a.pending ? 'Cancel invite' : 'Remove') : 'Restore'}</button>`}</td></tr>`), null);
}

$('messages').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-msg]');
  if (!b) return;
  await call('set_contact_message_handled', { message_id: b.dataset.msg, handled: b.dataset.h === '1' });
  loadMessages();
});

$('admins').addEventListener('click', async (e) => {
  // Resend: a password-setup email to the same address (the original invite link may have expired).
  const r = e.target.closest('button[data-resend]');
  if (r) {
    r.disabled = true; r.innerHTML = '<span class="spin"></span>Sending...';
    const { error } = await sb.auth.resetPasswordForEmail(r.dataset.resend, { redirectTo: C.adminSiteUrl }).catch(() => ({ error: true }));
    r.disabled = false; r.textContent = 'Resend invite';
    toast(error
      ? (/rate|seconds/i.test(error.message ?? '') ? 'An email was just sent. Wait a minute before resending.' : 'Could not resend the invite. Try again.')
      : `Sent a new link to ${r.dataset.resend}. Ask them to check spam too.`, error ? 'err' : 'ok');
    return;
  }
  const b = e.target.closest('button[data-admin]');
  if (!b) return;
  if (b.dataset.on === '0' && !confirm('Remove this admin? They will lose access right away.')) return;
  try {
    await call('set_web_admin_active', { target_user_id: b.dataset.admin, active: b.dataset.on === '1' });
  } catch (err) {
    const why = JSON.stringify(err);
    toast(/not_owner/.test(why) ? 'Only the main admin can remove or restore admins.' : /owner/.test(why) ? 'The main admin cannot be removed.' : /last_admin/.test(why) ? 'You cannot remove the last admin.' : 'Could not update this admin. Try again.', 'err');
  }
  loadAdmins(); loadAudit();
});

$('inviteForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('button');
  btn.disabled = true; btn.innerHTML = '<span class="spin"></span>Sending...';
  toast('Sending the invite email. This can take a few seconds.', 'info');
  let data, error;
  try {
    ({ data, error } = await sb.functions.invoke('invite-admin', {
      body: { email: $('inviteEmail').value.trim(), redirectTo: C.adminSiteUrl },
    }));
  } catch { error = { network: true }; }
  btn.disabled = false; btn.textContent = 'Invite admin';
  if (error) {
    let msg = error.network ? 'Cannot reach the server. Check your internet and try again.' : 'Could not send the invite. Try again.';
    try {
      const body = await error.context.json();
      const m = body?.error?.message ?? body?.message;
      if (m && !/[A-Z]{2,}_[A-Z]|non-2xx|error/i.test(m)) msg = m;
    } catch {}
    return toast(msg, 'err');
  }
  toast(`Invite sent to ${data.email}. They'll get an email to set their password.`, 'ok');
  e.target.reset(); loadAdmins(); loadAudit();
});

const AREAS = { billing: 'Paid services', otp: 'OTP / SMS', push: 'Notifications', storage: 'File storage', riders: 'Riders', cron: 'Scheduled jobs', website: 'Website' };

async function loadHealth() {
  let h;
  try { h = await call('get_system_health'); }
  catch { $('healthKpis').innerHTML = '<p class="small">Health checks are not set up on the server yet.</p>'; return; }
  $('healthTime').textContent = 'updated ' + new Date(h.checkedAt).toLocaleTimeString('en-IN', { timeStyle: 'short' });
  $('healthKpis').innerHTML = [
    kpi('Open issues', h.openIssues, flag(h.openIssues)),
    kpi('OTP failed (24h)', `${h.otpFailed24h} of ${Number(h.otpSent24h) + Number(h.otpFailed24h)}`, flag(h.otpFailed24h)),
    kpi('Push failed (24h)', h.pushFailed24h, flag(h.pushFailed24h)),
    kpi('Job failures (24h)', h.jobFailures24h, flag(h.jobFailures24h)),
  ].join('');
}

async function loadIssues() {
  let rows;
  try { rows = await call('list_system_issues', { include_resolved: $('showResolved').checked, max_rows: 500 }); }
  catch { $('issues').innerHTML = '<tr><td colspan="6" class="small">Issue list is not set up on the server yet.</td></tr>'; return; }
  pagedTable('issues', rows.map((i) => `<tr>
      <td><span class="sev ${esc(i.severity)}">${esc(i.severity)}</span></td>
      <td>${esc(AREAS[i.source] ?? i.source)}</td>
      <td class="wrap-text">${esc(i.title)}</td>
      <td>${esc(i.occurrences)}</td>
      <td>${esc(when(i.last_seen_at))}</td>
      <td>${i.resolved_at ? `<span class="small">Resolved by ${esc(i.resolved_by ?? 'admin')}</span>` : `<button class="linkbtn" data-issue="${esc(i.id)}">Mark resolved</button>`}</td></tr>`), '<tr><td colspan="6" class="small">No open issues. All good.</td></tr>');
}

async function loadDaily() {
  let rows;
  try { rows = await call('get_daily_stats', { days: 90 }); } catch { return; }
  pagedTable('daily', rows.map((d) => `<tr>
      <td>${esc(new Date(d.day + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }))}</td>
      <td>${esc(d.orders)}</td><td>${esc(d.delivered)}</td><td>${esc(d.cancelled)}</td>
      <td>${esc(inr(d.sales))}</td><td>${esc(d.new_customers)}</td><td>${esc(d.otp_sent)}</td>
      <td>${Number(d.otp_failed) > 0 ? `<span class="sev warning">${esc(d.otp_failed)}</span>` : '0'}</td></tr>`), '<tr><td colspan="8" class="small">The first snapshot is saved tonight after midnight IST.</td></tr>');
}

async function loadCookies() {
  let c;
  try { c = await call('get_cookie_stats'); } catch { return; }
  const total = Number(c.accepted) + Number(c.declined);
  $('cookieKpis').innerHTML = [
    kpi('Accepted', c.accepted), kpi('Declined', c.declined),
    kpi('Accept rate', total ? Math.round((100 * c.accepted) / total) + '%' : 'n/a'),
    kpi('Answers (30 days)', Number(c.last30Accepted) + Number(c.last30Declined)),
  ].join('');
}

$('issues').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-issue]');
  if (!b) return;
  await call('resolve_system_issue', { issue_id: Number(b.dataset.issue) });
  loadIssues(); loadHealth(); loadAudit();
});
$('showResolved').onchange = () => loadIssues();

// ---- Paid services: credit, usage, payment reminders ----
const SVC_LABEL = { ok: 'OK', low: 'Running low', due: 'Payment due', out: 'Used up', overdue: 'Overdue', over: 'Over budget', unknown: 'Not checked', off: 'Not in use' };
const SVC_BAD = ['out', 'overdue', 'over'];
const SVC_WARN = ['low', 'due'];
let services = [];
const money = (n, cur) => (n == null ? '' : (cur === 'INR' ? inr(n) : Number(n).toLocaleString('en-IN', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: 2 })));
const fmtDay = (d) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const num = (n) => Number(n || 0).toLocaleString('en-IN');

async function loadServices() {
  const rank = (st) => (SVC_BAD.includes(st) ? 0 : SVC_WARN.includes(st) ? 1 : st === 'unknown' ? 2 : st === 'off' ? 4 : 3);
  try { services = (await call('get_service_overview')).sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name)); }
  catch { $('svcCards').innerHTML = '<p class="small">Service tracking is not set up on the server yet.</p>'; return; }
  $('svcTime').textContent = 'updated ' + new Date().toLocaleTimeString('en-IN', { timeStyle: 'short' });
  if (services[0] && document.activeElement !== $('svcRate')) $('svcRate').value = services[0].usd_inr;
  $('svcCards').innerHTML = services.map(svcCard).join('');
  const bad = services.filter((s) => SVC_BAD.includes(s.status));
  const warn = services.filter((s) => SVC_WARN.includes(s.status));
  const n = bad.length + warn.length;
  $('svcBadge').textContent = n; $('svcBadge').classList.toggle('hidden', !n);
  const box = $('svcAlert');
  box.classList.toggle('hidden', !n);
  box.classList.toggle('warn', !bad.length);
  if (n) box.innerHTML = `<b>${bad.length ? 'Action needed: a paid service has a problem' : 'Heads up: a paid service needs attention soon'}</b>
    <ul>${[...bad, ...warn].map((s) => `<li><b style="display:inline">${esc(s.name)}</b>: ${esc(s.status_note)} <span class="small">${esc(s.if_stopped)}</span></li>`).join('')}</ul>
    <button class="btn btn-gold" style="padding:6px 12px" data-go-svc>Open Services</button>`;
}

function svcCard(s) {
  const per = s.free_period === 'day' ? 'today' : 'this month';
  const used = s.free_period === 'day' ? s.used_today : s.used_month;
  const unit = s.unit_label ? ' ' + s.unit_label : '';
  let main;
  let sub = '';
  if (s.billing === 'prepaid') {
    main = s.units_left != null ? `About ${num(s.units_left)} logins left` : 'Balance unknown';
    if (s.balance_inr != null) sub = `${inr(s.balance_inr)} credit. Each login code costs about ${inr(s.cost_per_unit_inr)}.`;
  }
  else if (s.billing === 'one_time') main = 'Paid once';
  else if (s.service === 'supabase') main = `${num(s.used_month)} of ${num(s.free_units)} MB`;
  else if (s.estimate_inr != null) main = `${inr(s.estimate_inr)} ${s.estimate_inr > 0 ? 'est. this month' : 'this month'}`;
  else if (s.free_units) main = `${num(used)} of ${num(s.free_units)} free`;
  if (s.free_units && s.unit_price_inr != null && used < s.free_units) sub = `${num(s.free_units - used)} more${unit} free ${per}, then ${inr(s.unit_price_inr)} per 1,000.`;
  else main = 'Free';
  const rows = [];
  if (s.service === 'supabase') rows.push(['Plan', 'Free'], ['Database', `${num(s.used_month)} MB of ${num(s.free_units)} MB`]);
  else if (s.billing !== 'one_time') rows.push(['Today', num(s.used_today) + unit], ['This month', num(s.used_month) + unit], ['Last month', num(s.used_last_month) + unit]);
  if (s.spent_month_inr != null) rows.push(['Spent this month', inr(s.spent_month_inr)]);
  if (s.spent_last_month_inr != null) rows.push(['Spent last month', inr(s.spent_last_month_inr)]);
  if (s.free_units && s.service !== 'supabase') rows.push([`Free ${s.free_period === 'day' ? 'per day' : 'per month'}`, num(s.free_units) + unit]);
  if (s.unit_price_inr != null) rows.push(['Price after free', `${inr(s.unit_price_inr)} per 1,000`]);
  if (s.monthly_budget != null) rows.push(['Monthly budget', inr(s.monthly_budget)]);
  if (s.billing === 'prepaid' && s.low_balance != null) rows.push(['Warn when below', `${inr(s.low_balance)}${s.warn_units != null ? ` (about ${num(s.warn_units)} logins)` : ''}`]);
  if (s.balance_checked_at && s.billing === 'prepaid') rows.push(['Balance checked', when(s.balance_checked_at)]);
  rows.push(['Next payment', s.next_payment_on ? fmtDay(s.next_payment_on) + (s.billing === 'postpaid' ? ' (automatic)' : '')
    : s.billing === 'prepaid' ? 'Prepaid: top up when low' : s.billing === 'one_time' ? 'None (one-time fee)' : 'None (free)']);
  if (s.last_paid_on) rows.push(['Last marked paid', fmtDay(s.last_paid_on)]);
  if (s.account_note) rows.push(['Note', s.account_note]);
  const freePct = s.free_units ? Math.min(100, Math.round(100 * used / s.free_units)) : null;
  return `<div class="svc ${esc(s.status)}">
    <h3>${esc(s.name)} <span class="pill ${esc(s.status)}">${esc(SVC_LABEL[s.status] ?? s.status)}</span></h3>
    <div class="big">${esc(main)}</div>
    ${sub ? `<div class="small" style="color:#e6e2d8">${esc(sub)}</div>` : ''}
    ${freePct != null ? `<div class="meter ${freePct >= 80 ? 'bad' : ''}" title="${freePct}% of the free allowance ${per}"><div style="width:${freePct}%"></div></div>` : ''}
    <div class="small">${esc(s.status_note)}</div>
    ${s.balance_error ? `<div class="small" style="color:#ff8a80">${esc(s.balance_error)}</div>` : ''}
    <div class="small">${esc(s.purpose)} <b>If it stops:</b> ${esc(s.if_stopped)}</div>
    ${s.billing === 'prepaid' && s.pay_url ? '<div class="small">To top up: click Top up credit, sign in to Twilio, then click <b>Add funds</b>.</div>' : ''}
    <div class="rows">${rows.map(([k, v]) => `<span>${esc(k)}</span><span>${esc(v)}</span>`).join('')}</div>
    <div class="acts">
      ${s.pay_url ? `<a class="btn btn-gold" href="${esc(s.pay_url)}" target="_blank" rel="noopener">${s.billing === 'prepaid' ? 'Top up credit' : s.billing === 'postpaid' ? 'Payment settings' : 'Open account'}</a>` : ''}
      ${s.billing === 'postpaid' && s.next_payment_on && s.estimate_inr > 0 ? `<button class="btn btn-ghost" data-svc-paid="${esc(s.service)}">Mark paid</button>` : ''}
      <button class="btn btn-ghost" data-svc-edit="${esc(s.service)}">Edit</button>
    </div>
  </div>`;
}

$('svcAlert').addEventListener('click', (e) => { if (e.target.closest('[data-go-svc]')) go('services'); });
$('svcRefresh').onclick = async () => {
  $('svcRefresh').disabled = true;
  try {
    await call('refresh_service_balances');
    toast('Checking balances. This takes a few seconds.', 'info');
    setTimeout(() => { loadServices(); $('svcRefresh').disabled = false; }, 5000);
  } catch { $('svcRefresh').disabled = false; toast('Could not start the balance check. Try again.', 'err'); }
};

let svcEditing = null;
$('svcCards').addEventListener('click', async (e) => {
  const paid = e.target.closest('[data-svc-paid]');
  if (paid) {
    paid.disabled = true;
    try {
      await call('mark_service_paid', { svc: paid.dataset.svcPaid });
      toast('Marked paid. The next due date moved on a month.', 'ok');
      loadServices(); loadIssues(); loadHealth();
    } catch { toast('Could not mark as paid. Try again.', 'err'); }
    finally { paid.disabled = false; }
    return;
  }
  const ed = e.target.closest('[data-svc-edit]');
  if (!ed) return;
  const s = services.find((x) => x.service === ed.dataset.svcEdit);
  if (!s) return;
  svcEditing = s;
  const f = $('svcEditForm');
  $('svcEditTitle').textContent = s.name;
  document.querySelectorAll('#svcEdit .svcCur').forEach((el) => { el.textContent = s.currency; });
  f.next_payment_on.value = s.next_payment_on ?? '';
  f.monthly_budget.value = s.monthly_budget ?? '';
  f.low_balance.value = s.low_balance ?? '';
  f.pay_url.value = s.pay_url ?? '';
  f.account_note.value = s.account_note ?? '';
  f.enabled.checked = !!s.enabled;
  f.querySelector('.svc-prepaid').classList.toggle('hidden', s.billing !== 'prepaid');
  $('svcEdit').showModal();
});
$('svcRateBtn').onclick = async () => {
  try { await call('set_service_usd_inr', { rate: Number($('svcRate').value) }); toast('Exchange rate saved.', 'ok'); loadServices(); }
  catch { toast('Enter a rate between 50 and 200 rupees per dollar.', 'err'); }
};
$('svcEditCancel').onclick = () => $('svcEdit').close();
$('svcEditForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target, s = svcEditing;
  if (!s) return;
  const changes = {
    next_payment_on: f.next_payment_on.value, monthly_budget: f.monthly_budget.value,
    pay_url: f.pay_url.value.trim(), account_note: f.account_note.value.trim(), enabled: f.enabled.checked,
  };
  if (s.billing === 'prepaid') {
    changes.low_balance = f.low_balance.value;
  }
  try {
    await call('update_service_account', { svc: s.service, changes });
    $('svcEdit').close();
    toast('Saved.', 'ok');
    loadServices();
  } catch (err) { toast('Could not save: ' + (err?.message || 'try again'), 'err'); }
});

const ACTIONS = { issue_resolved: 'Resolved issue', sign_in: 'Signed in', admin_invited: 'Invited admin', admin_removed: 'Removed admin', admin_restored: 'Restored admin' };
async function loadAudit() {
  let rows;
  try { rows = await call('list_admin_audit', { max_rows: 200 }); } catch { return; }
  pagedTable('audit', rows.map((a) => `<tr><td>${esc(when(a.created_at))}</td><td>${esc(a.actor_email || 'System')}</td>
      <td>${esc(ACTIONS[a.action] ?? a.action)}</td><td>${esc(a.target_email ?? a.detail?.issue ?? '')}</td></tr>`), '<tr><td colspan="4" class="small">No activity yet.</td></tr>');
}

// Riders: KYC document review. Approve, or reject with a reason the rider sees in the app.
const DOCS = [
  ['driving_licence', 'Driving licence'],
  ['aadhaar_masked', 'Masked Aadhaar'],
  ['police_clearance', 'Police clearance'],
];
let riders = [];
let kycFilter = 'pending';
const needsReview = (r) => DOCS.some(([k]) => r[k + '_path'] && r[k + '_status'] === 'pending');
const docUrls = {}; // path -> signed URL, valid for an hour

async function signedUrl(path, bucket = 'partner-documents') {
  const key = bucket + ':' + path;
  if (!docUrls[key]) {
    const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, 3600);
    if (error) throw error;
    docUrls[key] = data.signedUrl;
  }
  return docUrls[key];
}

async function loadRiders() {
  try { riders = await call('list_partners_for_review'); }
  catch { $('kyc').innerHTML = '<p class="small">Rider review is not set up on the server yet.</p>'; return; }
  const waiting = riders.filter(needsReview).length;
  $('kycBadge').textContent = waiting;
  $('kycBadge').classList.toggle('hidden', waiting === 0);
  renderRiders();
  if (historyFor && !$('riderHistory').classList.contains('hidden')) rhHeader();
}

function renderRiders() {
  const rows = kycFilter === 'pending' ? riders.filter(needsReview) : riders;
  $('kycCount').textContent = `(${riders.filter(needsReview).length} waiting, ${riders.length} riders)`;
  $('kyc').innerHTML = rows.map((r) => `<div class="rider" data-rider="${esc(r.id)}">
      <div class="top"><b>${esc(r.name)}</b><span class="small">${esc(r.partner_code ?? '')}</span>
        <span class="pill ${r.active ? '' : 'rejected'}">${r.active ? 'Active' : 'Inactive'}</span>
        <button type="button" class="hist" data-history="${esc(r.id)}">Delivery history</button></div>
      <div class="facts">+91 ${esc(r.mobile_number)}${r.vehicle_type ? ' · ' + esc(r.vehicle_type) : ''}${r.vehicle_plate ? ' · ' + esc(r.vehicle_plate) : ''}${r.driving_licence_number ? ' · DL ' + esc(r.driving_licence_number) : ''}${r.aadhaar_last4 ? ' · Aadhaar XXXX-XXXX-' + esc(r.aadhaar_last4) : ''}</div>
      ${DOCS.map(([k, label]) => {
        const path = r[k + '_path'];
        const st = r[k + '_status'];
        if (!path) return `<div class="doc"><div class="thumb">Not uploaded</div><div><div class="name">${label}</div><div class="small">Not uploaded yet</div></div><div></div></div>`;
        const isPdf = /\.pdf$/i.test(path);
        return `<div class="doc" data-kind="${k}">
          <div class="thumb" data-thumb="${esc(path)}" data-pdf="${isPdf ? 1 : 0}">${isPdf ? 'PDF' : '...'}</div>
          <div><div class="name">${label} <span class="pill ${esc(st)}">${st === 'verified' ? 'Approved' : st === 'rejected' ? 'Rejected' : 'Needs review'}</span></div>
            <div class="small">Uploaded ${esc(when(r[k + '_uploaded_at']))}</div>
            ${st === 'rejected' && r[k + '_note'] ? `<div class="note">Reason: ${esc(r[k + '_note'])}</div>` : ''}</div>
          <div class="acts">
            <button data-act="view" data-path="${esc(path)}">View</button>
            ${st !== 'verified' ? '<button class="ok" data-act="approve">Approve</button>' : ''}
            ${st !== 'rejected' ? '<button class="no" data-act="reject">Reject</button>' : ''}
          </div></div>`;
      }).join('')}</div>`).join('')
    || `<p class="small" style="margin-top:12px">${kycFilter === 'pending' ? 'Nothing to review. All uploaded documents are checked.' : 'No riders yet.'}</p>`;
  // Thumbnails for photos (PDFs open with View).
  $('kyc').querySelectorAll('[data-thumb][data-pdf="0"]').forEach(async (el) => {
    try { const url = await signedUrl(el.dataset.thumb); el.innerHTML = `<img src="${esc(url)}" alt="" style="width:64px;height:64px;object-fit:cover">`;
      // A stored file that is not a real image (a failed upload) shows a note,
      // not a broken image, so the admin knows to reject it.
      el.querySelector('img').addEventListener('error', () => { el.textContent = 'Unreadable file'; }, { once: true }); }
    catch { el.textContent = 'No preview'; }
  });
}

$('kycFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  kycFilter = b.dataset.f;
  $('kycFilter').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  renderRiders();
});

async function setDocStatus(btn, riderId, kind, status, note) {
  btn.disabled = true;
  try {
    await call('set_partner_document_status', { partner_id: riderId, kind, status, note: note ?? null });
    toast(status === 'verified' ? 'Document approved.' : 'Document rejected. The rider will see your reason.', 'ok');
    await loadRiders();
  } catch {
    btn.disabled = false;
    toast('Could not save this. Try again.', 'err');
  }
}

// Shows a stored photo or PDF in the on-page viewer.
async function openViewer(path, name, bucket = 'partner-documents') {
  $('docViewerTitle').textContent = name;
  $('docViewerBody').textContent = 'Loading...';
  if (!$('docViewer').open) $('docViewer').showModal();
  try {
    const url = await signedUrl(path, bucket);
    const body = $('docViewerBody');
    if (/\.pdf$/i.test(path)) {
      body.innerHTML = `<iframe src="${esc(url)}" title="${esc(name)}"></iframe>`;
    } else {
      body.innerHTML = `<img src="${esc(url)}" alt="${esc(name)}">`;
      body.querySelector('img').addEventListener('error', () => {
        body.textContent = 'This file could not be shown. It may not have uploaded correctly; reject it and ask for a new one.';
      }, { once: true });
    }
  } catch {
    $('docViewerBody').textContent = 'Could not load this file. Try again.';
  }
}

$('kyc').addEventListener('click', async (e) => {
  const h = e.target.closest('button[data-history]');
  if (h) return go('riders/' + h.dataset.history);
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const rider = b.closest('[data-rider]').dataset.rider;
  const doc = b.closest('.doc');
  const kind = doc?.dataset.kind;
  if (b.dataset.act === 'view') {
    openViewer(b.dataset.path, doc?.querySelector('.name')?.textContent || 'Document');
  } else if (b.dataset.act === 'approve') {
    setDocStatus(b, rider, kind, 'verified');
  } else if (b.dataset.act === 'reject') {
    if (doc.querySelector('.reject')) return doc.querySelector('.reject input').focus();
    doc.insertAdjacentHTML('beforeend', `<form class="reject" novalidate>
      <input maxlength="200" placeholder="Reason, e.g. photo is blurry, licence expired" aria-label="Reason for rejecting">
      <button class="no" data-act="confirm-reject" type="submit" style="border:1px solid var(--navy-700);background:none;color:#ff8a80;font:600 13px var(--font);padding:7px 12px;border-radius:10px;cursor:pointer">Reject</button></form>`);
    doc.querySelector('.reject input').focus();
  }
});
$('kyc').addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const input = form.querySelector('input');
  const reason = input.value.trim();
  if (!reason) { input.classList.add('invalid'); return toast('Say why the document is rejected. The rider will see it.', 'err'); }
  setDocStatus(form.querySelector('button'), form.closest('[data-rider]').dataset.rider, form.closest('.doc').dataset.kind, 'rejected', reason);
});

// Storage: usage per bucket against the plan, and the catalog photos with delete.
const STORAGE_LIMIT_BYTES = 5 * 1024 ** 3; // Supabase plan storage (5 GB)
const BUCKETS = { 'product-images': 'Product photos', avatars: 'Profile photos', 'delivery-proofs': 'Delivery photos', 'partner-documents': 'Rider KYC documents' };
const bytes = (n) => {
  n = Number(n || 0);
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB';
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return n === 0 ? '0 KB' : Math.max(1, Math.round(n / 1024)) + ' KB';
};
let allImages = [];
let imgPage = 0;
const IMG_PAGE = 24;

async function loadStorage() {
  let usage;
  try { usage = await call('get_storage_usage'); }
  catch { $('storageSummary').textContent = 'Storage details are not set up on the server yet.'; return; }
  const total = usage.reduce((s, b) => s + Number(b.size_bytes), 0);
  const pct = Math.min(100, (100 * total) / STORAGE_LIMIT_BYTES);
  $('storageMeter').className = 'meter' + (pct > 80 ? ' bad' : '');
  $('storageMeter').firstElementChild.style.width = pct.toFixed(1) + '%';
  $('storageSummary').textContent = `${bytes(total)} of ${bytes(STORAGE_LIMIT_BYTES)} used (${pct.toFixed(1)}%).`;
  $('storageKpis').innerHTML = usage.map((b) => kpi(`${BUCKETS[b.bucket] ?? b.bucket} (${b.files} files)`, bytes(b.size_bytes))).join('')
    || '<p class="small">No files stored yet.</p>';
}

async function loadImages() {
  try { allImages = await call('list_catalog_images'); }
  catch { $('images').innerHTML = '<p class="small">Photo list is not set up on the server yet.</p>'; return; }
  imgPage = 0;
  renderImages();
}

function renderImages() {
  const f = imgFilter;
  const rows = allImages.filter((i) => !f || (f === 'unused' ? !i.used_by.length : i.used_by.length));
  const unusedBytes = allImages.filter((i) => !i.used_by.length).reduce((s, i) => s + Number(i.size_bytes), 0);
  $('imgCount').textContent = allImages.length ? `(${allImages.length} photos${unusedBytes ? `, ${bytes(unusedBytes)} not in use` : ''})` : '';
  const pages = Math.max(1, Math.ceil(rows.length / IMG_PAGE));
  imgPage = Math.min(imgPage, pages - 1);
  const slice = rows.slice(imgPage * IMG_PAGE, (imgPage + 1) * IMG_PAGE);
  const src = (i) => (String(i.url).startsWith('http') ? i.url : C.supabaseUrl + i.url);
  $('images').innerHTML = slice.map((i) => `<div class="img">
      <img src="${esc(src(i))}" alt="" loading="lazy">
      <div class="meta">${i.used_by.length
        ? `<b title="${esc(i.used_by.join(', '))}">${esc(i.used_by[0])}</b>${i.used_by.length > 1 ? `+${i.used_by.length - 1} more` : ''}`
        : `<b class="unused">Not in use</b>${i.delete_after ? `<span style="color:#ff8a80">Auto-deletes ${esc(new Date(i.delete_after).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }))}</span><br>` : ''}`}
        ${esc(bytes(i.size_bytes))} · ${esc(new Date(i.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }))}</div>
      <button data-img="${esc(i.path)}" data-used="${i.used_by.length}">Delete</button></div>`).join('')
    || `<p class="small">${f === 'unused' ? 'Every photo is in use. Nothing to clean up.' : 'No photos yet.'}</p>`;
  $('imagesPager').innerHTML = rows.length > IMG_PAGE
    ? `<span>Page ${imgPage + 1} of ${pages}</span><button data-ip="-1" ${imgPage === 0 ? 'disabled' : ''}>Previous</button><button data-ip="1" ${imgPage >= pages - 1 ? 'disabled' : ''}>Next</button>`
    : '';
}
let imgFilter = '';
$('imgFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  imgFilter = b.dataset.f;
  $('imgFilter').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  imgPage = 0; renderImages();
});
$('imagesPager').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ip]');
  if (!b || b.disabled) return;
  imgPage += Number(b.dataset.ip); renderImages(); scrollTo({ top: 0 });
});
$('images').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-img]');
  if (!b) return;
  const img = allImages.find((i) => i.path === b.dataset.img);
  const used = img?.used_by ?? [];
  const ask = used.length
    ? `This photo is shown on: ${used.join(', ')}.\n\nDelete it anyway? Those items will show their icon until a new photo is added.`
    : 'Delete this photo? This cannot be undone.';
  if (!confirm(ask)) return;
  b.disabled = true; b.textContent = 'Deleting...';
  try {
    if (used.length) await call('clear_catalog_image_refs', { path: b.dataset.img });
    const { error } = await sb.storage.from('product-images').remove([b.dataset.img]);
    if (error) throw error;
  } catch {
    toast('Could not delete this photo. Try again.', 'err');
  }
  await Promise.allSettled([loadImages(), loadStorage()]);
});

// Phone layout: copy each column header onto its cells as data-label.
function labelCells() {
  document.querySelectorAll('table').forEach((t) => {
    const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent);
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => td.setAttribute('data-label', heads[i] || '')));
  });
}
new MutationObserver(labelCells).observe(document.getElementById('appView'), { childList: true, subtree: true });

async function loadAll() {
  await Promise.allSettled([loadStats(), loadHealth(), loadIssues(), loadReport(), loadOrders(), loadDaily(), loadMessages(), loadCookies(), loadAdmins(), loadAudit(), loadInvoiceSettings(), loadStorage(), loadImages(), loadRiders(), loadServices()]);
}

const today = new Date();
$('toDate').value = ymd(today);
$('fromDate').value = ymd(new Date(today.getTime() - 29 * 864e5));

sb.auth.onAuthStateChange((event) => {
  if (event === 'PASSWORD_RECOVERY') settingPassword = true;
});

sb.auth.getSession().then(({ data }) => {
  if (data.session && settingPassword) {
    history.replaceState(null, '', location.pathname);
    showForm('newPassForm', linkType === 'invite' ? 'Welcome! Set your password' : 'Set a new password');
  } else if (data.session) {
    if (oauthReturn) history.replaceState(null, '', location.pathname);
    enterApp(oauthReturn);
  }
  else showSignIn(linkType ? 'That link has expired. Ask for a new one.' : '');
});

$('docViewerClose').addEventListener('click', () => $('docViewer').close());
$('docViewer').addEventListener('click', (e) => { if (e.target === $('docViewer')) $('docViewer').close(); });
$('docViewer').addEventListener('close', () => {
  if (typeof routeMap !== 'undefined' && routeMap) { routeMap.remove(); routeMap = undefined; }
  $('docViewerBody').textContent = '';
});

// ---- One rider's delivery history (#riders/<id>) ----
const DONE = 'Delivered';
const FAILED = ['Delivery Failed', 'Returned'];
const STOPPED = ['Cancelled', 'Rejected'];
let historyFor = null;
let historyRows = [];
let historyFilter = '';

const mins = (a, b) => (a && b ? Math.round((new Date(b) - new Date(a)) / 60000) : null);
const dur = (m) => (m == null || m < 0 ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);
const isCash = (o) => /cash|cod/i.test(o.payment_method || '');
const area = (o) => [o.address?.area, o.address?.city].filter(Boolean).join(', ');

// Name and details at the top; filled again once the rider list arrives
// (opening a #riders/<id> link loads the history before the list).
function rhHeader() {
  const r = riders.find((x) => x.id === historyFor);
  $('rhName').textContent = r ? r.name : historyRows[0]?.delivery_partner_name || 'Rider';
  $('rhFacts').textContent = r ? [r.partner_code, '+91 ' + r.mobile_number, r.vehicle_type, r.vehicle_plate].filter(Boolean).join(' · ') : '';
  return r;
}

async function loadRiderHistory(id) {
  historyFor = id;
  historyRows = [];
  const r = rhHeader();
  $('rhKpis').innerHTML = '';
  $('rhRows').innerHTML = '<tr><td colspan="8" class="small">Loading deliveries...</td></tr>';
  try {
    let before = null;
    for (let i = 0; i < 50; i++) { // up to 5,000 orders
      const f = { scope: 'all', partnerId: id, limit: 100 };
      if (before) f.before = before;
      const page = await call('get_orders_page', { filter: f });
      if (historyFor !== id) return; // the admin moved on
      historyRows.push(...(page.orders || []));
      before = page.nextBefore;
      if (!before) break;
    }
  } catch {
    if (historyFor === id) $('rhRows').innerHTML = '<tr><td colspan="8" class="small">Could not load this rider\'s deliveries. Try again.</td></tr>';
    return;
  }
  if (!r) rhHeader();
  renderRiderHistory();
}

function renderRiderHistory() {
  const all = historyRows;
  const done = all.filter((o) => o.status === DONE);
  const failed = all.filter((o) => FAILED.includes(o.status));
  const times = done.map((o) => mins(o.assigned_at || o.partner_accepted_at, o.delivered_at)).filter((m) => m != null && m >= 0);
  const km = done.reduce((t, o) => t + Number(o.distance_km || 0), 0);
  const cod = done.filter(isCash);
  const codDue = cod.reduce((t, o) => t + Number(o.total || 0), 0);
  const codGot = cod.reduce((t, o) => t + Number(o.cod_amount_received ?? (o.cod_collected ? o.total : 0) ?? 0), 0);
  const kpi = (l, v, cls = '') => `<div class="kpi ${cls}"><div class="l">${l}</div><div class="v">${esc(String(v))}</div></div>`;
  $('rhKpis').innerHTML =
    kpi('Delivered', done.length, 'ok') +
    kpi('Failed or returned', failed.length, failed.length ? 'bad' : '') +
    kpi('Distance delivered', km.toLocaleString('en-IN', { maximumFractionDigits: 1 }) + ' km') +
    kpi('Average delivery time', times.length ? dur(Math.round(times.reduce((a, b) => a + b, 0) / times.length)) : '-') +
    kpi('On the road now', all.filter((o) => o.status === 'Out for Delivery').length) +
    kpi('Cash orders delivered', cod.length) +
    kpi('Cash collected', inr(codGot)) +
    kpi('Cash due on those', inr(codDue), codGot + 0.005 < codDue ? 'bad' : '');

  const rows = historyFilter === 'done' ? done
    : historyFilter === 'failed' ? all.filter((o) => FAILED.includes(o.status) || STOPPED.includes(o.status))
    : historyFilter === 'active' ? all.filter((o) => ![DONE, ...FAILED, ...STOPPED].includes(o.status))
    : all;
  $('rhCount').textContent = `(${all.length} orders assigned)`;
  $('rhRows').innerHTML = rows.map((o) => {
    const ended = o.delivered_at || o.failed_at || o.returned_at || o.cancelled_at;
    const reason = o.failure_reason || o.cancel_reason || '';
    const cash = isCash(o)
      ? `COD ${inr(o.total)}${o.cod_amount_received != null ? '<br><span class="small">got ' + esc(inr(o.cod_amount_received)) + '</span>' : ''}`
      : esc(o.payment_method || '');
    return `<tr>
      <td>${esc(o.order_number ?? '#' + String(o.id).slice(0, 8))}<br><span class="small">${esc(when(o.placed_at))}</span></td>
      <td>${esc(area(o))}</td>
      <td><span class="pill">${esc(o.status)}</span>${reason ? `<div class="small">${esc(reason)}</div>` : ''}</td>
      <td>${esc(when(o.assigned_at))}</td>
      <td>${esc(when(ended))}</td>
      <td>${esc(dur(mins(o.assigned_at || o.partner_accepted_at, ended)))}</td>
      <td>${o.distance_km != null ? esc(Number(o.distance_km).toFixed(1)) + ' km' : ''}</td>
      <td>${cash}${o.proof_photo_path ? `<br><button type="button" data-proof="${esc(o.proof_photo_path)}" data-order="${esc(o.order_number ?? '')}">Proof photo</button>` : ''}${hasRoute(o) ? `<br><button type="button" data-route="${esc(o.id)}">Route</button>` : ''}</td>
    </tr>`;
  }).join('') || '<tr><td colspan="8" class="small">No orders here.</td></tr>';
}

$('rhBack').addEventListener('click', () => go('riders'));
$('rhFilter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-f]');
  if (!b) return;
  historyFilter = b.dataset.f;
  $('rhFilter').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
  renderRiderHistory();
});
$('rhRows').addEventListener('click', (e) => {
  const r = e.target.closest('button[data-route]');
  if (r) return openRoute(historyRows.find((o) => o.id === r.dataset.route));
  const b = e.target.closest('button[data-proof]');
  if (b) openViewer(b.dataset.proof, `Delivery proof ${b.dataset.order}`.trim(), 'delivery-proofs');
});

// ---- Saved routes (rider_route_points, kept 30 days) ----
const ROUTE_DAYS = 30;
const routeStart = (o) => o.assigned_at || o.partner_accepted_at;
const routeEnd = (o) => o.delivered_at || o.failed_at || o.returned_at || o.cancelled_at;
// Only orders that went on the road in the last 30 days can have a route.
const hasRoute = (o) => {
  if (!routeStart(o) || ['Order Placed', 'Order Accepted', 'Preparing/Packing', 'Cancelled', 'Rejected'].includes(o.status)) return false;
  return Date.now() - new Date(routeEnd(o) || Date.now()) < ROUTE_DAYS * 86400000;
};

let leafletReady;
function loadLeaflet() {
  leafletReady ??= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css';
    document.head.appendChild(css);
    const js = document.createElement('script');
    js.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletReady = undefined; reject(new Error('map did not load')); };
    document.head.appendChild(js);
  });
  return leafletReady;
}

let googleReady;
function loadGoogleMaps(key) {
  googleReady ??= new Promise((resolve, reject) => {
    window.__speedyMapsLoaded = () => { sb.rpc('count_admin_map_load').then(() => {}, () => {}); resolve(window.google.maps); };
    const js = document.createElement('script');
    js.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&loading=async&callback=__speedyMapsLoaded`;
    js.async = true;
    js.onerror = () => { googleReady = undefined; reject(new Error('map did not load')); };
    document.head.appendChild(js);
  });
  return googleReady;
}

/** Draws the route on Google Maps, or on Leaflet + OpenStreetMap when no key is configured. */
async function drawRoute(el, data) {
  const key = window.SPEEDY_CONFIG.googleMapsKey;
  const start = data[0], last = data[data.length - 1];
  if (key) {
    const g = await loadGoogleMaps(key);
    const path = data.map((p) => ({ lat: p.latitude, lng: p.longitude }));
    const map = new g.Map(el, { mapTypeControl: false, streetViewControl: false, fullscreenControl: false });
    new g.Polyline({ path, strokeColor: '#e0a526', strokeWeight: 5, map });
    const dot = (at, fill, title) => new g.Marker({
      position: at, map, title,
      icon: { path: g.SymbolPath.CIRCLE, scale: 7, fillColor: fill, fillOpacity: 1, strokeColor: '#fff', strokeWeight: 2 },
    });
    dot(path[0], '#2e7d32', 'Start ' + when(start.recorded_at));
    dot(path[path.length - 1], '#c62828', 'Last point ' + when(last.recorded_at));
    const bounds = new g.LatLngBounds();
    path.forEach((p) => bounds.extend(p));
    map.fitBounds(bounds, 30);
    g.event.addListenerOnce(map, 'idle', () => { if (map.getZoom() > 17) map.setZoom(17); });
    return;
  }
  const L = await loadLeaflet();
  routeMap?.remove();
  routeMap = L.map(el);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  }).addTo(routeMap);
  const line = data.map((p) => [p.latitude, p.longitude]);
  const path = L.polyline(line, { color: '#e0a526', weight: 5 }).addTo(routeMap);
  L.circleMarker(line[0], { radius: 7, color: '#fff', fillColor: '#2e7d32', fillOpacity: 1 }).addTo(routeMap).bindTooltip('Start ' + when(start.recorded_at));
  L.circleMarker(line[line.length - 1], { radius: 7, color: '#fff', fillColor: '#c62828', fillOpacity: 1 }).addTo(routeMap).bindTooltip('Last point ' + when(last.recorded_at));
  routeMap.fitBounds(path.getBounds(), { padding: [30, 30], maxZoom: 17 });
}

function routeKm(pts) {
  let m = 0;
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]];
    const rad = Math.PI / 180, dLat = (b.latitude - a.latitude) * rad, dLng = (b.longitude - a.longitude) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLng / 2) ** 2;
    m += 2 * 6371000 * Math.asin(Math.sqrt(h));
  }
  return m / 1000;
}

let routeMap;
async function openRoute(o) {
  if (!o) return;
  const name = `Route ${o.order_number ?? ''}`.trim();
  $('docViewerTitle').textContent = name;
  $('docViewerBody').textContent = 'Loading route...';
  if (!$('docViewer').open) $('docViewer').showModal();
  try {
    const end = routeEnd(o) || new Date().toISOString();
    const { data, error } = await sb.from('rider_route_points')
        .select('latitude,longitude,recorded_at')
        .eq('partner_id', o.delivery_partner_id)
        .gte('recorded_at', routeStart(o))
        .lte('recorded_at', end)
        .order('recorded_at')
        .limit(5000);
    if (error) throw error;
    const body = $('docViewerBody');
    if (!data.length) {
      body.textContent = 'No route was saved for this delivery. Routes are saved while the rider has the order out for delivery on the latest app, and kept for 30 days.';
      return;
    }
    body.innerHTML = '<div class="route"><div class="map" id="routeMap"></div><div class="sum" id="routeSum"></div></div>';
    await drawRoute($('routeMap'), data);
    $('routeSum').textContent = `${routeKm(data).toFixed(1)} km travelled · ${when(data[0].recorded_at)} to ${when(data[data.length - 1].recorded_at)} · ${data.length} points${data.length === 5000 ? ' (first 5,000 shown)' : ''}`;
  } catch {
    $('docViewerBody').textContent = 'Could not load this route. Try again.';
  }
}

// Invoices: same layout as the app (assets/invoice.js is generated from it).
async function openInvoice(orderId) {
  $('docViewerTitle').textContent = 'Invoice';
  $('docViewerBody').textContent = 'Loading invoice...';
  if (!$('docViewer').open) $('docViewer').showModal();
  try {
    const inv = await call('get_order_invoice', { order_id: orderId });
    $('docViewerTitle').textContent = 'Invoice ' + inv.invoiceNumber;
    const frame = document.createElement('iframe');
    frame.title = 'Invoice ' + inv.invoiceNumber;
    frame.srcdoc = window.SpeedyInvoice.invoiceHtml(inv);
    $('docViewerBody').replaceChildren(frame);
    $('docViewerPrint').classList.remove('hidden');
    $('docViewerPrint').onclick = () => frame.contentWindow.print();
  } catch (err) {
    $('docViewerBody').textContent = /INVOICE_NOT_READY/.test(JSON.stringify(err))
      ? 'No invoice yet: it is issued once the rider confirms the cash for this order.'
      : 'Could not load this invoice. Try again.';
  }
}
$('docViewer').addEventListener('close', () => $('docViewerPrint').classList.add('hidden'));

async function loadInvoiceSettings() {
  try {
    const s = await call('get_invoice_settings');
    const f = $('invoiceForm');
    for (const k of ['companyName', 'legalName', 'address', 'gstin', 'fssai', 'phone', 'email', 'footer']) f.elements[k].value = s[k] ?? '';
    f.elements.pricesIncludeGst.checked = !!s.pricesIncludeGst;
  } catch {
    $('invoiceMsg').textContent = 'Invoice settings are not set up on the server yet.';
  }
}
$('invoiceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const data = {};
  for (const k of ['companyName', 'legalName', 'address', 'gstin', 'fssai', 'phone', 'email', 'footer']) data[k] = f.elements[k].value.trim();
  data.pricesIncludeGst = f.elements.pricesIncludeGst.checked;
  const btn = f.querySelector('button');
  btn.disabled = true;
  try {
    await call('set_invoice_settings', { settings: data });
    $('invoiceMsg').textContent = 'Saved.';
    toast('Invoice details saved.', 'ok');
  } catch (err) {
    const m = /gstin/.test(JSON.stringify(err)) ? 'GSTIN should be 15 characters, like 29ABCDE1234F1Z5.'
      : /fssai/.test(JSON.stringify(err)) ? 'FSSAI licence number should be 14 digits.'
      : /phone/.test(JSON.stringify(err)) ? 'Phone should be 10 digits.'
      : 'Could not save. Try again.';
    $('invoiceMsg').textContent = m;
    toast(m, 'err');
  } finally {
    btn.disabled = false;
  }
});

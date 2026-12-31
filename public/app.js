// The page's own elements (all in index.html).
const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
const form = /** @type {HTMLFormElement} */ (document.getElementById('form'));
const sendBtn = /** @type {HTMLButtonElement} */ (form.querySelector('button'));
const input = /** @type {HTMLInputElement} */ (document.getElementById('input'));
const statusEl = /** @type {HTMLElement} */ (document.getElementById('status'));
let busy = false;

/**
 * A value kept in localStorage, made with fallback() the first time.
 * @param {string} key
 * @param {() => string} fallback
 * @returns {string}
 */
function storage(key, fallback) {
  try {
    let v = localStorage.getItem(key);
    if (!v) {
      v = fallback();
      localStorage.setItem(key, v);
    }
    return v;
  } catch {
    return fallback();
  }
}
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);
let sessionId = storage('cb-session', newId);
const phone = storage('cb-phone', () => `+1 876 555 ${String(Math.floor(1000 + Math.random() * 8999))}`);

/** @param {unknown} s */
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      /** @type {Record<string, string>} */ ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  );
// WhatsApp-style formatting: *bold* _italic_ ~strike~
/** @param {string} s */
const waFormat = (s) =>
  esc(s)
    .replace(/\*([^*\n]+)\*/g, '<strong>$1</strong>')
    .replace(/(^|\W)_([^_\n]+)_(?=\W|$)/g, '$1<em>$2</em>')
    .replace(/~([^~\n]+)~/g, '<s>$1</s>');
const clock = () => new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function scrollDown() {
  chat.scrollTop = chat.scrollHeight;
}
/** @param {string} text @param {'in' | 'out'} dir */
function addMsg(text, dir) {
  const el = document.createElement('div');
  el.className = `msg ${dir}`;
  el.innerHTML = `${waFormat(text)}<span class="meta">${clock()}</span>`;
  chat.appendChild(el);
  scrollDown();
}
/** @param {ChatEvent} ev */
function addEvent(ev) {
  const el = document.createElement('div');
  el.className = `event ${ev.type}`;
  /** @type {Record<string, string>} */
  const icons = { booking: '📅', lead: '🧲', handoff: '🙋', cancel: '✖️', error: '⚠️' };
  const icon = icons[ev.type] || 'ℹ️';
  el.textContent = `${icon} ${ev.text}`;
  chat.appendChild(el);
  scrollDown();
}
/** @param {boolean} on */
function typing(on) {
  document.getElementById('typing')?.remove();
  statusEl.textContent = on ? 'typing...' : 'online';
  if (!on) return;
  const el = document.createElement('div');
  el.className = 'typing';
  el.id = 'typing';
  el.innerHTML = '<i></i><i></i><i></i>';
  chat.appendChild(el);
  scrollDown();
}

/** @param {string} text */
async function send(text) {
  if (busy || !text.trim()) return;
  busy = true;
  sendBtn.disabled = true;
  addMsg(text, 'out');
  input.value = '';
  typing(true);
  try {
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId, phone, message: text }),
    });
    /** @type {{ reply?: string, events?: ChatEvent[], error?: string }} */
    const data = await res.json();
    typing(false);
    if (!res.ok) throw new Error(data.error || 'Request failed');
    (data.events || []).forEach(addEvent);
    if (data.reply) addMsg(data.reply, 'in');
    if (data.events?.length) loadOwner();
  } catch (e) {
    typing(false);
    addEvent({ type: 'error', text: /** @type {Error} */ (e).message });
  } finally {
    busy = false;
    sendBtn.disabled = false;
    input.focus();
  }
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  send(input.value);
});
/** @type {HTMLElement} */ (document.getElementById('chips')).addEventListener('click', (e) => {
  const target = /** @type {HTMLElement} */ (e.target);
  if (target.tagName === 'BUTTON') send(/** @type {string} */ (target.textContent));
});
/** @type {HTMLElement} */ (document.getElementById('resetBtn')).addEventListener('click', async () => {
  await fetch('/api/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId }),
  });
  sessionId = newId();
  try {
    localStorage.setItem('cb-session', sessionId);
  } catch {}
  chat.innerHTML = '<div class="sys-note">New chat started.</div>';
  greet();
});

// ----- Owner view -----
/** @type {Set<string>} */
let seen = new Set();
/**
 * @template {{ id: string }} T
 * @param {HTMLElement} listEl
 * @param {T[]} items
 * @param {(item: T) => string} tpl
 * @param {string} emptyText
 */
function render(listEl, items, tpl, emptyText) {
  if (!items.length) {
    listEl.innerHTML = `<div class="empty">${emptyText}</div>`;
    return;
  }
  listEl.innerHTML = items
    .map((it) => {
      const isNew = seen.size && !seen.has(it.id);
      return `<div class="item${isNew ? ' new' : ''}">${tpl(it)}</div>`;
    })
    .join('');
}
/** @param {string} d  YYYY-MM-DD */
const fmtDate = (d) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString([], {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
/** @param {string} iso */
const ago = (iso) => {
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
};

async function loadOwner() {
  try {
    // The owner view needs a sign-in (public/account.js adds it to every call), or the owner key
    // in a header if the owner set ADMIN_KEY (public/owner-key.js keeps it for this tab only).
    const res = await fetch('/api/owner', { headers: ownerKey.headers() });
    /** @param {string} id */
    const panel = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
    if (res.status === 401) {
      ['leads', 'handoffs'].forEach((id) => {
        panel(id).innerHTML = '<div class="empty">Locked.</div>';
      });
      ownerKey.showForm(panel('bookings'), Boolean(ownerKey.get()), loadOwner);
      return;
    }
    if (!res.ok) {
      ownerUnavailable();
      return;
    }
    /** @type {ReceptionistData & { access?: string }} */
    const d = await res.json();
    ownerKey.note(/** @type {HTMLElement} */ (document.querySelector('.owner-grid')?.parentElement || null), d.access);
    render(
      panel('bookings'),
      d.bookings,
      (b) => `
      <div class="row"><strong>${esc(b.customer)}</strong><span class="pill ok">${esc(b.id)}</span></div>
      <div>${esc(b.service)} · JMD ${Number(b.price).toLocaleString()}</div>
      <div class="muted">${fmtDate(b.date)} at ${esc(b.time)} · ${esc(b.barber)} · ${esc(b.phone)}</div>`,
      'No bookings yet. Try booking a cut.',
    );
    render(
      panel('leads'),
      d.leads,
      (l) => `
      <div class="row"><strong>${esc(l.name || 'Unknown')}</strong><span class="muted">${ago(l.createdAt)}</span></div>
      <div>${esc(l.interest)}</div><div class="muted">${esc(l.details)}</div>`,
      'No leads yet.',
    );
    render(
      panel('handoffs'),
      d.handoffs,
      (h) => `
      <div class="row"><strong>${esc(h.reason)}</strong><span class="pill ${h.urgency === 'high' ? 'bad' : 'warn'}">${esc(h.urgency)}</span></div>
      <div>${esc(h.summary)}</div><div class="muted">${esc(h.phone)} · ${ago(h.createdAt)}</div>`,
      'Nothing needs a human right now.',
    );
    seen = new Set([...d.bookings, ...d.leads, ...d.handoffs].map((x) => x.id));
  } catch {
    ownerUnavailable();
  }
}
/** While the lanes still show their first loading state, say the owner view will try again. */
function ownerUnavailable() {
  document.querySelectorAll('.owner .lane-loading .muted').forEach((el) => {
    el.textContent = "Couldn't load the owner view just now. Trying again…";
  });
}
loadOwner();
setInterval(loadOwner, 8000);

function greet() {
  addMsg(
    'Hi! 👋 Welcome to *Crown & Blade Barbershop*. I can share prices, check times and book you in. How can I help?',
    'in',
  );
}
greet();

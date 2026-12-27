// Small helpers for the WhatsApp receptionist's sample mode (demo.js): days, dates and times in the
// shop's hours, prices in JMD, and reading message text.
const business = require('../business.json');

// ---------- small helpers ----------
/** @type {(keyof typeof business.hours)[]} */
const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

const DAY_RX = [
  /\bsun(day)?\b/,
  /\bmon(day)?\b/,
  /\btue(s|sday)?\b/,
  /\bwed(nesday)?\b/,
  /\bthu(r|rs|rsday)?\b/,
  /\bfri(day)?\b/,
  /\bsat(urday)?\b/,
];

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "HH:MM" -> minutes after midnight. @param {string} t */
const toMin = (t) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};

/** Minutes after midnight -> "HH:MM". @param {number} m */
const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** "HH:MM" -> "3:30 PM". @param {string} t */
const time12 = (t) => {
  const m = toMin(t);
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** @param {unknown} n */
const jmd = (n) => `JMD ${Number(n).toLocaleString('en-US')}`;

/** @param {string} date  YYYY-MM-DD @param {number} n */
const addDays = (date, n) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Day of the week, 0 = Sunday. @param {string} date */
const dow = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** @param {string} date */
const prettyDate = (date) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-JM', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

/** @param {unknown} s */
const cap = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());

/**
 * A JSON string (or an object) parsed; {} when it isn't valid.
 * @param {unknown} s
 * @returns {unknown}
 */
const safeJson = (s) => {
  try {
    return (typeof s === 'string' ? JSON.parse(s) : s) || {};
  } catch {
    return {};
  }
};

/**
 * @template T
 * @param {T[]} arr
 * @param {number} seed
 */
const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];

/** @param {unknown} s */
const hash = (s) => {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h;
};

/**
 * Today in the shop (from the date on the newest message's stamp, else the clock).
 * @param {unknown} system  the text to look in
 */
function shopToday(system) {
  const m = /\((\d{4}-\d{2}-\d{2})\)/.exec(String(system || ''));
  if (m) return m[1];
  return new Intl.DateTimeFormat('en-CA', { timeZone: business.timezone }).format(new Date());
}

/** The opening hours on a date, or null when closed. @param {string} date */
const openOn = (date) => business.hours[DAY_KEYS[dow(date)]];

/** @param {string} date */
function nextOpenDay(date) {
  for (let i = 1; i <= 7; i += 1) {
    const d = addDays(date, i);
    if (openOn(d)) return d;
  }
  return addDays(date, 1);
}

/**
 * The text of a message's content (a string or a list of blocks).
 * @param {ClaudeMessageParam['content'] | undefined} c
 */
function textOfContent(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
  return '';
}

module.exports = {
  DAY_KEYS,
  DAY_NAMES,
  DAY_RX,
  MONTHS,
  toMin,
  toTime,
  time12,
  jmd,
  addDays,
  dow,
  prettyDate,
  cap,
  safeJson,
  pick,
  hash,
  shopToday,
  openOn,
  nextOpenDay,
  textOfContent,
};

// Small helpers for the WhatsApp receptionist's sample mode (demo.js): days, dates and times in the
// shop's hours, prices in JMD, and reading message text.
const business = require('../business.json');

// ---------- small helpers ----------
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

const toMin = (t) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};

const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

const time12 = (t) => {
  const m = toMin(t);
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

const jmd = (n) => `JMD ${Number(n).toLocaleString('en-US')}`;

const addDays = (date, n) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

const dow = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

const prettyDate = (date) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-JM', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

const cap = (s) => String(s).replace(/\b[a-z]/g, (c) => c.toUpperCase());

const safeJson = (s) => {
  try {
    return (typeof s === 'string' ? JSON.parse(s) : s) || {};
  } catch {
    return {};
  }
};

const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];

const hash = (s) => {
  let h = 0;
  for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0;
  return h;
};

function shopToday(system) {
  const m = /\((\d{4}-\d{2}-\d{2})\)/.exec(system || '');
  if (m) return m[1];
  return new Intl.DateTimeFormat('en-CA', { timeZone: business.timezone }).format(new Date());
}

const openOn = (date) => business.hours[DAY_KEYS[dow(date)]];

function nextOpenDay(date) {
  for (let i = 1; i <= 7; i += 1) {
    const d = addDays(date, i);
    if (openOn(d)) return d;
  }
  return addDays(date, 1);
}

function textOfContent(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c))
    return c
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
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

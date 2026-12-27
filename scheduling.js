// Opening hours, dates and free appointment slots for the barbershop, all in the shop's timezone
// (business.json).
const business = require('./business.json');
const { db } = require('./state');

// ---------- Time helpers (all in the shop's timezone) ----------
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const toMin = (t) => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};

const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function nowInShop() {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: business.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

const weekdayOf = (date) => DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];

const prettyDate = (date) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-JM', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });

function findService(idOrName = '') {
  const q = String(idOrName).toLowerCase().trim();
  if (!q) return undefined;
  return (
    business.services.find((s) => s.id === q || s.name.toLowerCase() === q) ||
    business.services.find((s) => s.name.toLowerCase().includes(q) || q.includes(s.id))
  );
}

function barberBusy(barber, date, start, minutes) {
  return db.data.bookings.some(
    (b) =>
      b.status === 'confirmed' &&
      b.barber === barber &&
      b.date === date &&
      start < b.startMin + b.minutes &&
      b.startMin < start + minutes,
  );
}

function freeSlots(date, service, barberName) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return { error: 'Date must be YYYY-MM-DD.' };
  const now = nowInShop();
  if (date < now.date) return { error: 'That date is in the past.' };
  const hours = business.hours[weekdayOf(date)];
  if (!hours) return { date, closed: true, note: `Closed on ${prettyDate(date)}.` };
  const barbers = barberName
    ? business.barbers.filter((b) => b.name.toLowerCase() === String(barberName).toLowerCase()).map((b) => b.name)
    : business.barbers.map((b) => b.name);
  if (!barbers.length)
    return { error: `No barber named ${barberName}. Barbers: ${business.barbers.map((b) => b.name).join(', ')}` };
  const slots = [];
  for (let t = toMin(hours[0]); t + service.minutes <= toMin(hours[1]); t += business.slotMinutes) {
    if (date === now.date && t <= now.minutes + 30) continue; // need 30 min notice
    const free = barbers.filter((b) => !barberBusy(b, date, t, service.minutes));
    if (free.length) slots.push({ time: toTime(t), barbers: free });
  }
  return { date, day: prettyDate(date), service: service.name, open: hours.join('-'), slots };
}

// Upcoming = starts later than now in the shop's own time zone (a cut at 10 AM is gone by 10:01 AM Kingston time).
function isUpcoming(b, now = nowInShop()) {
  if (b.status !== 'confirmed') return false;
  const start = Number.isFinite(b.startMin) ? b.startMin : toMin(b.time || '00:00');
  return b.date > now.date || (b.date === now.date && start > now.minutes);
}

module.exports = {
  DAYS,
  toMin,
  toTime,
  nowInShop,
  weekdayOf,
  prettyDate,
  findService,
  barberBusy,
  freeSlots,
  isUpcoming,
};

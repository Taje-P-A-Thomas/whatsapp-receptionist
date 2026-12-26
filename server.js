// App 1: AI WhatsApp Receptionist (simulated WhatsApp chat)
// Claude answers questions from business.json, checks real availability, books appointments,
// captures leads and hands off to a human, all through tool use.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const business = require('./business.json');
const { MODEL, getClient, textOf, errorHandler, useDemo, aiStatus, createTurn } = require('./lib/claude');
useDemo(require('./demo'));
const { createStore, createSessions, dataMiddleware } = require('./lib/store');
const { rateLimit } = require('./lib/ratelimit');
const { report } = require('./lib/dashboard');

const APP_ID = 'whatsapp-receptionist';
const PORT = process.env.PORT || 3001;
// Visitors' test bookings, leads and hand-offs clear at midnight (Jamaica time); the samples stay.
const db = createStore(
  'receptionist',
  { bookings: [], leads: [], handoffs: [] },
  { daily: ['bookings', 'leads', 'handoffs'] },
);
const sessions = createSessions(APP_ID); // sessionId -> { messages, phone, lastSeen }, saved in Postgres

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

// ---------- Tools Claude can call ----------
const tools = [
  {
    name: 'check_availability',
    description: 'Get open appointment times for a date. ALWAYS call this before offering or confirming a time.',
    input_schema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'YYYY-MM-DD in the shop timezone' },
        service_id: { type: 'string', description: 'Service id from the price list' },
        barber: { type: 'string', description: 'Optional preferred barber name' },
      },
      required: ['date', 'service_id'],
    },
  },
  {
    name: 'book_appointment',
    description:
      'Book a confirmed appointment. Only call after the customer has agreed to the exact service, date and time and given their name.',
    input_schema: {
      type: 'object',
      properties: {
        customer_name: { type: 'string' },
        service_id: { type: 'string' },
        date: { type: 'string', description: 'YYYY-MM-DD' },
        time: { type: 'string', description: 'HH:MM 24-hour' },
        barber: { type: 'string', description: 'Optional; leave empty for any available barber' },
        notes: { type: 'string' },
      },
      required: ['customer_name', 'service_id', 'date', 'time'],
    },
  },
  {
    name: 'cancel_appointment',
    description: "Cancel one of this customer's upcoming bookings by booking id.",
    input_schema: { type: 'object', properties: { booking_id: { type: 'string' } }, required: ['booking_id'] },
  },
  {
    name: 'list_my_bookings',
    description: 'List upcoming bookings for the customer in this chat (matched by their WhatsApp number).',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'capture_lead',
    description:
      'Save an enquiry the shop should follow up on (e.g. house call, event, group booking, product order) when it cannot be completed in chat.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        interest: { type: 'string', description: 'What they want' },
        details: { type: 'string' },
      },
      required: ['interest'],
    },
  },
  {
    name: 'handoff_to_human',
    description:
      'Flag the chat for a staff member: complaints, refunds, angry customers, anything you cannot answer from the business info, or when the customer asks for a person.',
    input_schema: {
      type: 'object',
      properties: {
        reason: { type: 'string' },
        summary: { type: 'string', description: 'One or two sentences so staff can pick it up fast' },
        urgency: { type: 'string', enum: ['low', 'normal', 'high'] },
      },
      required: ['reason', 'summary'],
    },
  },
];

function runTool(name, input, session, events) {
  switch (name) {
    case 'check_availability': {
      const service = findService(input.service_id);
      if (!service) return { error: `Unknown service. Valid ids: ${business.services.map((s) => s.id).join(', ')}` };
      return freeSlots(input.date, service, input.barber);
    }
    case 'book_appointment': {
      const service = findService(input.service_id);
      if (!service) return { error: `Unknown service. Valid ids: ${business.services.map((s) => s.id).join(', ')}` };
      const avail = freeSlots(input.date, service, input.barber);
      if (avail.error || avail.closed) return { error: avail.error || avail.note };
      const slot = avail.slots.find((s) => s.time === input.time);
      if (!slot)
        return {
          error: `${input.time} is not available. Open times: ${
            avail.slots
              .slice(0, 12)
              .map((s) => s.time)
              .join(', ') || 'none'
          }`,
        };
      const booking = {
        id: `CB-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        status: 'confirmed',
        customer: String(input.customer_name).slice(0, 80),
        phone: session.phone,
        service: service.name,
        price: service.price,
        minutes: service.minutes,
        date: input.date,
        time: input.time,
        startMin: toMin(input.time),
        barber: slot.barbers[0],
        notes: String(input.notes || '').slice(0, 300),
        createdAt: new Date().toISOString(),
      };
      db.push('bookings', booking, 300);
      events.push({
        type: 'booking',
        text: `Booked ${booking.service}, ${prettyDate(booking.date)} ${booking.time} with ${booking.barber} (${booking.id})`,
      });
      report(APP_ID, 'booking', { service: booking.service, value: booking.price });
      return { ok: true, booking: { ...booking, day: prettyDate(booking.date) } };
    }
    case 'cancel_appointment': {
      const b = db.data.bookings.find(
        (x) => x.id === input.booking_id && x.phone === session.phone && x.status === 'confirmed',
      );
      if (!b) return { error: 'No matching upcoming booking for this customer.' };
      b.status = 'cancelled';
      db.save();
      events.push({ type: 'cancel', text: `Cancelled ${b.id}` });
      report(APP_ID, 'cancellation', { id: b.id });
      return { ok: true, cancelled: b.id };
    }
    case 'list_my_bookings': {
      const mine = db.data.bookings.filter((b) => b.phone === session.phone && isUpcoming(b));
      return {
        bookings: mine.map((b) => ({
          id: b.id,
          service: b.service,
          day: prettyDate(b.date),
          time: b.time,
          barber: b.barber,
        })),
      };
    }
    case 'capture_lead': {
      const lead = {
        id: crypto.randomUUID(),
        name: String(input.name || ''),
        phone: session.phone,
        interest: String(input.interest),
        details: String(input.details || ''),
        createdAt: new Date().toISOString(),
      };
      db.push('leads', lead);
      events.push({ type: 'lead', text: `Lead saved: ${lead.interest}` });
      report(APP_ID, 'lead', { interest: lead.interest });
      return { ok: true };
    }
    case 'handoff_to_human': {
      const h = {
        id: crypto.randomUUID(),
        phone: session.phone,
        reason: String(input.reason),
        summary: String(input.summary),
        urgency: input.urgency || 'normal',
        createdAt: new Date().toISOString(),
      };
      db.push('handoffs', h);
      events.push({ type: 'handoff', text: 'Chat flagged for a team member' });
      report(APP_ID, 'handoff', { urgency: h.urgency });
      return { ok: true, message: 'Staff notified. Tell the customer a team member will reply shortly.' };
    }
    default:
      return { error: `Unknown tool ${name}` };
  }
}

function stampedMessage(text) {
  const now = nowInShop();
  return `[${prettyDate(now.date)} (${now.date}), shop time ${toTime(now.minutes)}]\n${text}`;
}

function systemPrompt(session) {
  // Keep this text the same for the whole chat (no clock in it): Claude's earlier
  // reasoning is only valid while the system prompt is unchanged. The time goes on
  // each customer message instead (see stampedMessage).
  return `You are the WhatsApp assistant for ${business.name}, a barbershop in Kingston, Jamaica.

Each customer message starts with the shop's date and time when it was sent, in square brackets. The customer's WhatsApp number is ${session.phone}.

HOW TO WRITE
- This is WhatsApp: short, warm, natural messages (1-4 short lines). Friendly Jamaican warmth is welcome, but keep it clear and professional. Light emoji use is fine.
- WhatsApp formatting only: *bold*, _italic_, simple line breaks. No markdown headings, tables or links.
- Prices are in JMD, written like "JMD 2,500".
- Ask one question at a time.

RULES
- Only state facts found in the BUSINESS INFO below. If you don't know, say you'll check and use handoff_to_human.
- Never invent availability. Call check_availability, then offer 2-4 specific times.
- Before book_appointment, make sure you have the customer's name, the service, the date and the exact time, and that they said yes.
- After booking, confirm: service, day, time, barber, price and the booking ID, plus one useful policy (arrive 5 minutes early).
- Event, house-call or group requests: collect details and use capture_lead.
- Complaints, refunds, angry customers or requests for a person: be kind, use handoff_to_human.
- Resolve relative dates ("Saturday", "tomorrow") yourself using the date on the latest customer message.

BUSINESS INFO
${JSON.stringify(business, null, 2)}`;
}

function trimHistory(messages, max = 40) {
  if (messages.length <= max) return;
  messages.splice(0, messages.length - max);
  // Never start on an assistant turn or an orphaned tool_result.
  while (messages.length && !(messages[0].role === 'user' && typeof messages[0].content === 'string')) messages.shift();
  // Turns kept after a trim lose their thinking blocks: Claude ties each one to the
  // full history it was written with, so replaying it after the cut is rejected.
  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.content)) {
      m.content = m.content.filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
    }
  }
}

async function runAgent(session) {
  const events = [];
  for (let step = 0; step < 6; step += 1) {
    const resp = await createTurn({
      model: MODEL,
      max_tokens: 1024,
      system: systemPrompt(session),
      tools,
      messages: session.messages,
    });
    session.messages.push({ role: 'assistant', content: resp.content });
    if (resp.stop_reason !== 'tool_use') return { reply: textOf(resp), events };
    const results = resp.content
      .filter((b) => b.type === 'tool_use')
      .map((b) => ({
        type: 'tool_result',
        tool_use_id: b.id,
        content: JSON.stringify(runTool(b.name, b.input || {}, session, events)),
      }));
    session.messages.push({ role: 'user', content: results });
  }
  return { reply: 'Give me one moment, a team member will follow up with you shortly. 🙏', events };
}

// ---------- HTTP ----------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));
app.use(express.static(path.join(__dirname, 'public'))); // local only: on Vercel, public/ is served by the CDN
app.get('/api/ai-status', (req, res) => res.json(aiStatus()));
app.use(dataMiddleware());

app.get('/api/business', (req, res) => {
  res.json({ name: business.name, tagline: business.tagline, phone: business.phone, model: MODEL });
});

app.post('/api/chat', rateLimit(), async (req, res, next) => {
  try {
    const { sessionId, phone, message } = req.body || {};
    const text = String(message || '').trim();
    if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 64 || !text) {
      return res.status(400).json({ error: 'sessionId and message are required.' });
    }
    if (text.length > 1000) return res.status(400).json({ error: 'Message too long (max 1000 characters).' });

    let session = await sessions.get(sessionId);
    if (!session) {
      session = { messages: [], phone: /^\+?[\d\s-]{7,20}$/.test(phone || '') ? phone : '+1 876 555 0199' };
      sessions.set(sessionId, session);
    }
    // A conversation counts as new on its first answered message. A turn that fails is rolled
    // back below, so it is never reported to the Automation Dashboard.
    const firstTurn = !session.messages.some((m) => m.role === 'user' && typeof m.content === 'string');
    session.lastSeen = Date.now();
    session.messages.push({ role: 'user', content: stampedMessage(text) });
    trimHistory(session.messages);

    const before = session.messages.length;
    try {
      const out = await runAgent(session);
      if (firstTurn) report(APP_ID, 'chat', {});
      res.json(out);
    } catch (err) {
      session.messages.splice(before - 1); // roll back the failed turn so the chat stays valid
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

app.post('/api/reset', (req, res) => {
  if (typeof req.body?.sessionId === 'string') sessions.delete(req.body.sessionId);
  res.json({ ok: true });
});

// ---------- Sample owner data ----------
// The owner view always holds a few realistic sample records (marked sample: true), so a first visit
// never lands on empty lanes. Fixed ids keep it idempotent across instances. Whenever a sample booking
// has gone by, the three are moved to the next open days, so the Upcoming lane never goes stale.
function nextOpenDays(count) {
  const out = [];
  let d = nowInShop().date;
  for (let i = 0; i < 14 && out.length < count; i += 1) {
    d = new Date(Date.parse(`${d}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
    if (business.hours[weekdayOf(d)]) out.push(d);
  }
  return out;
}
// Upcoming = starts later than now in the shop's own time zone (a cut at 10 AM is gone by 10:01 AM Kingston time).
function isUpcoming(b, now = nowInShop()) {
  if (b.status !== 'confirmed') return false;
  const start = Number.isFinite(b.startMin) ? b.startMin : toMin(b.time || '00:00');
  return b.date > now.date || (b.date === now.date && start > now.minutes);
}
const SAMPLE_BOOKINGS = [
  {
    id: 'CB-5EED02',
    customer: 'Andre Morgan',
    phone: '+1 876 555 7714',
    service: 'cut_beard',
    day: 1,
    time: '15:00',
    barber: 'Dwayne',
    notes: 'Keep the beard full, just shape the cheeks',
  },
  {
    id: 'CB-5EED01',
    customer: 'Tanisha Brown',
    phone: '+1 876 555 6082',
    service: 'kids',
    day: 0,
    time: '13:30',
    barber: 'Shanice',
    notes: 'For her son Josiah (7). First cut at the shop',
  },
  {
    id: 'CB-5EED00',
    customer: 'Jermaine Clarke',
    phone: '+1 876 555 2318',
    service: 'fade',
    day: 0,
    time: '10:00',
    barber: 'Marlon',
    notes: 'Low skin fade, number 2 on top',
  },
];
function ensureSampleData() {
  if (process.env.SAMPLE_DATA === '0') return;
  const data = db.data;
  const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const now = nowInShop();
  const current = SAMPLE_BOOKINGS.map((s) => data.bookings.find((b) => b.id === s.id));
  if (current.some((b) => !b || !isUpcoming(b, now))) {
    const days = nextOpenDays(2);
    for (const s of SAMPLE_BOOKINGS) {
      const svc = business.services.find((x) => x.id === s.service);
      const date = days[s.day] || days[0];
      const fields = {
        status: 'confirmed',
        customer: s.customer,
        phone: s.phone,
        service: svc.name,
        price: svc.price,
        minutes: svc.minutes,
        date,
        time: s.time,
        startMin: toMin(s.time),
        barber: s.barber,
        notes: s.notes,
        sample: true,
      };
      const existing = data.bookings.find((b) => b.id === s.id);
      if (existing) Object.assign(existing, fields);
      else db.push('bookings', { id: s.id, ...fields, createdAt: hoursAgo(20) }, 300);
    }
  }
  const ensure = (list, item) => {
    if (!data[list].some((x) => x.id === item.id)) {
      data[list].push(item);
    }
  };
  ensure('leads', {
    id: 'sample-lead-1',
    name: 'Kerry-Ann Lewis',
    phone: '+1 876 555 5129',
    interest: 'Product order',
    details:
      "Quantity: 10. Wants 10 tins of wave pomade and 6 bottles of beard oil for her brothers' football team, pickup Friday after 4 PM.",
    createdAt: hoursAgo(26),
    sample: true,
  });
  ensure('leads', {
    id: 'sample-lead-2',
    name: 'Romario Grant',
    phone: '+1 876 555 4471',
    interest: 'House call for a wedding',
    details:
      'Date: Saturday in mid-January. Group size: 6 (groom + 5 groomsmen). Venue near Hope Gardens, everyone ready by 1 PM. Asked for a quote.',
    createdAt: hoursAgo(3),
    sample: true,
  });
  ensure('handoffs', {
    id: 'sample-handoff-1',
    phone: '+1 876 555 8840',
    reason: 'Customer asked for a person',
    summary:
      'Wants to know if Dwayne can stay past 8 PM on Friday for three friends after work. Needs a staff decision.',
    urgency: 'normal',
    createdAt: hoursAgo(5),
    sample: true,
  });
  ensure('handoffs', {
    id: 'sample-handoff-2',
    phone: '+1 876 555 3902',
    reason: 'Complaint',
    summary:
      'Says his line-up on Sunday came out uneven and asks for a free touch-up this week. Polite but disappointed; please reply personally.',
    urgency: 'high',
    createdAt: hoursAgo(1.5),
    sample: true,
  });
}

// Owner view. Public in the demo (fictional data). Set ADMIN_KEY to lock it: then call /api/owner?key=...
app.get('/api/owner', (req, res) => {
  if (process.env.ADMIN_KEY && req.query.key !== process.env.ADMIN_KEY)
    return res.status(401).json({ error: 'Admin key required.' });
  ensureSampleData();
  const now = nowInShop();
  const newest = (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  res.json({
    bookings: db.data.bookings
      .filter((b) => isUpcoming(b, now))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.startMin || 0) - (b.startMin || 0))
      .slice(0, 50),
    leads: [...db.data.leads].sort(newest).slice(0, 30),
    handoffs: [...db.data.handoffs].sort(newest).slice(0, 30),
  });
});

app.get('/health', (req, res) => res.json({ ok: true, app: APP_ID }));
app.use(require('./lib/pages').notFound);
app.use(errorHandler);

// Idle chats (2 hours) are cleaned up by the session store.

// On Vercel the exported app is the function. Locally, `npm start` listens on PORT.
module.exports = app;
if (!process.env.VERCEL)
  app.listen(PORT, () => console.log(`WhatsApp receptionist running on http://localhost:${PORT}`));

// App 1: AI WhatsApp Receptionist (simulated WhatsApp chat)
// Claude answers questions from business.json, checks real availability, books appointments,
// captures leads and hands off to a human, all through tool use.
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const business = require('./business.json');
const { MODEL, textOf, errorHandler, useDemo, aiStatus, createTurn } = require('./lib/claude');
useDemo(require('./demo'));
const { dataMiddleware } = require('./lib/store');
const { rateLimit } = require('./lib/ratelimit');
const { accountMiddleware, accountRoutes } = require('./lib/account-routes');
const { requireOwner } = require('./lib/owner-access');
const { report } = require('./lib/dashboard');
const { db, APP_ID, sessions } = require('./state');
const { findService, freeSlots, toMin, prettyDate, isUpcoming, nowInShop, toTime } = require('./scheduling');
const { ensureSampleData } = require('./sample-data');

const PORT = process.env.PORT || 3001;

// ---------- Tools Claude can call ----------
/**
 * What Claude sends to each tool (the fields of its input_schema below; required ones are always there).
 * @typedef {{ date: string, service_id: string, barber?: string }} CheckAvailabilityInput
 * @typedef {{ customer_name: string, service_id: string, date: string, time: string, barber?: string,
 *   notes?: string }} BookAppointmentInput
 * @typedef {{ booking_id: string }} CancelAppointmentInput
 * @typedef {{ name?: string, interest: string, details?: string }} CaptureLeadInput
 * @typedef {{ reason: string, summary: string, urgency?: string }} HandoffInput
 */
/** @type {ClaudeTool[]} */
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

/**
 * Run one tool call and return its result for Claude.
 * @param {string} name
 * @param {unknown} toolInput  the tool's input, as Claude sent it
 * @param {ChatSession} session
 * @param {ChatEvent[]} events  what happened, shown under the reply
 * @returns {object}
 */
function runTool(name, toolInput, session, events) {
  switch (name) {
    case 'check_availability': {
      const input = /** @type {CheckAvailabilityInput} */ (toolInput);
      const service = findService(input.service_id);
      if (!service) return { error: `Unknown service. Valid ids: ${business.services.map((s) => s.id).join(', ')}` };
      return freeSlots(input.date, service, input.barber);
    }
    case 'book_appointment': {
      const input = /** @type {BookAppointmentInput} */ (toolInput);
      const service = findService(input.service_id);
      if (!service) return { error: `Unknown service. Valid ids: ${business.services.map((s) => s.id).join(', ')}` };
      const avail = freeSlots(input.date, service, input.barber);
      if (avail.error || avail.closed || !('slots' in avail)) return { error: avail.error || avail.note };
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
      /** @type {Booking} */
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
      const input = /** @type {CancelAppointmentInput} */ (toolInput);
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
      const input = /** @type {CaptureLeadInput} */ (toolInput);
      /** @type {Lead} */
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
      const input = /** @type {HandoffInput} */ (toolInput);
      /** @type {Handoff} */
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

/** @param {string} text */
function stampedMessage(text) {
  const now = nowInShop();
  return `[${prettyDate(now.date)} (${now.date}), shop time ${toTime(now.minutes)}]\n${text}`;
}

/** @param {ChatSession} session */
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

/**
 * Keep the chat to its last `max` messages, starting on a customer message.
 * @param {ClaudeMessageParam[]} messages
 * @param {number} [max]
 */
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

/**
 * Let Claude answer the newest message, running its tool calls (up to six steps).
 * @param {ChatSession} session
 * @returns {Promise<{ reply: string, events: ChatEvent[] }>}
 */
async function runAgent(session) {
  /** @type {ChatEvent[]} */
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
    /** @type {ClaudeContentBlockParam[]} */
    const results = resp.content
      .flatMap((b) => (b.type === 'tool_use' ? [b] : []))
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
// Accounts: who is signed in (before the data, so a member's request loads their own workspace).
app.use(accountMiddleware(APP_ID));
app.use('/api/account', accountRoutes(APP_ID));
app.use(dataMiddleware());

app.get('/api/business', (req, res) => {
  res.json({ name: business.name, tagline: business.tagline, phone: business.phone, model: MODEL });
});

app.post('/api/chat', rateLimit(), async (req, res, next) => {
  try {
    /** @type {{ sessionId?: string, phone?: string, message?: string }} the chat page's request */
    const { sessionId, phone, message } = req.body || {};
    const text = String(message || '').trim();
    if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 64 || !text) {
      return res.status(400).json({ error: 'sessionId and message are required.' });
    }
    if (text.length > 1000) return res.status(400).json({ error: 'Message too long (max 1000 characters).' });

    let session = await sessions.get(sessionId);
    if (!session) {
      session = { messages: [], phone: /^\+?[\d\s-]{7,20}$/.test(phone || '') ? phone || '' : '+1 876 555 0199' };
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

// Owner view: needs a sign-in (lib/owner-access.js). The owner and the demo account see the live
// demo's bookings (the demo can't change anything here anyway); a member sees their own workspace's.
// An ADMIN_KEY in the X-Owner-Key header still works too.
app.get('/api/owner', requireOwner, (req, res) => {
  ensureSampleData();
  const now = nowInShop();
  /** @param {{ createdAt?: string }} a @param {{ createdAt?: string }} b */
  const newest = (a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  res.json({
    access: req.ownerAccess,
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

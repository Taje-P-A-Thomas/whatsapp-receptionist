// Sample mode for the WhatsApp receptionist: answers in place of the Claude API when no API key
// is set. respond(body) gets the exact request runAgent() sends (system, tools, messages) and
// scripts the same tool use Claude would do: check_availability -> book_appointment -> confirm,
// capture_lead for events, handoff_to_human for complaints or "a real person", list/cancel
// bookings. The app runs the real tools, so bookings, leads and handoffs land in the owner view.
// Each call looks at the conversation so far (including tool results) and picks the next step.
const business = require('./business.json');
const {
  addDays,
  DAY_NAMES,
  toTime,
  toMin,
  safeJson,
  textOfContent,
  jmd,
  time12,
  prettyDate,
  nextOpenDay,
  shopToday,
  hash,
  pick,
} = require('./sample-mode/helpers');
const {
  NOT_NAMES,
  parseName,
  parseService,
  serviceById,
  inPeriod,
  parseDate,
  parseBarber,
  parsePeriod,
  parseTime,
  AFFIRM,
  NEGATE,
} = require('./sample-mode/understanding');
const { infoReply } = require('./sample-mode/quick-replies');

DAY_NAMES.forEach((d) => NOT_NAMES.add(d));
'jan january feb february march april may june july august sept september october november december dec nov oct'
  .split(' ')
  .forEach((m) => NOT_NAMES.add(m));
business.barbers.forEach((b) => NOT_NAMES.add(b.name.toLowerCase()));

// ---------- conversation state ----------
/**
 * A tool's input, as sample mode writes it and reads it back from the chat (the fields of all six
 * tools in server.js).
 * @typedef {{ date?: string, service_id?: string, barber?: string, customer_name?: string, time?: string,
 *   notes?: string, booking_id?: string, name?: string, interest?: string, details?: string,
 *   reason?: string, summary?: string, urgency?: string }} SampleToolInput
 */
/**
 * A tool's result, as runTool() in server.js returns it (only the fields sample mode reads).
 * @typedef {{ ok?: boolean, error?: string, closed?: boolean, date?: string, day?: string,
 *   slots?: { time: string, barbers: string[] }[], booking?: Booking & { day: string }, cancelled?: string,
 *   bookings?: { id: string, service: string, day: string, time: string, barber: string }[] }} SampleToolResult
 */
/**
 * One tool call found in the chat, with its result. `index` is the message it is in.
 * @typedef {{ id: string, name: string, input: SampleToolInput, index: number, result: SampleToolResult }} SampleCall
 */
/**
 * What sample mode knows about the chat so far.
 * @typedef {{ userText: string, turnCalls: SampleCall[], prevCalls: SampleCall[], prevAssistant: string,
 *   thread: string[], allUser: string[], boundary: number, askedNames: string[] }} ChatState
 */

/**
 * @param {ClaudeMessageParam[]} messages
 * @returns {ChatState}
 */
function analyse(messages) {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1)
    if (messages[i].role === 'user' && typeof messages[i].content === 'string') {
      lastUser = i;
      break;
    }
  /** @type {Map<string, SampleToolResult>} */
  const results = new Map();
  /** @type {SampleCall[]} */
  const all = [];
  messages.forEach((m, i) => {
    if (!Array.isArray(m.content)) return;
    for (const b of m.content) {
      if (b.type === 'tool_use')
        all.push({
          id: b.id,
          name: b.name,
          input: /** @type {SampleToolInput} */ (b.input || {}),
          index: i,
          result: {},
        });
      if (b.type === 'tool_result')
        results.set(
          b.tool_use_id,
          /** @type {SampleToolResult} */ (
            safeJson(
              typeof b.content === 'string'
                ? b.content
                : textOfContent(/** @type {ClaudeContentBlockParam[] | undefined} */ (b.content)),
            )
          ),
        );
    }
  });
  all.forEach((c) => {
    c.result = results.get(c.id) || {};
  });
  const turnCalls = all.filter((c) => c.index > lastUser);
  const prevCalls = all.filter((c) => c.index < lastUser);
  let prevAssistant = '';
  for (let i = lastUser - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'assistant') {
      const t = textOfContent(messages[i].content);
      if (t) {
        prevAssistant = t;
        break;
      }
    }
  }
  // Customer messages since the last finished booking, so a new booking starts fresh.
  let boundary = -1;
  for (const c of prevCalls) if (c.name === 'book_appointment' && c.result.ok) boundary = c.index;
  /** @type {string[]} */
  const thread = [];
  /** @type {string[]} */
  const allUser = [];
  messages.forEach((m, i) => {
    if (m.role !== 'user' || typeof m.content !== 'string' || i === lastUser) return;
    allUser.push(m.content);
    if (i > boundary) thread.push(m.content);
  });
  // Names given in answer to "what name should I put the booking under?".
  /** @type {string[]} */
  const askedNames = [];
  let before = '';
  messages.forEach((m, i) => {
    if (m.role === 'assistant') {
      const t = textOfContent(m.content);
      if (t) before = t;
    }
    if (
      m.role === 'user' &&
      typeof m.content === 'string' &&
      i !== lastUser &&
      /what name|name should i|your name|under what name/i.test(before)
    ) {
      const n = parseName(m.content, true);
      if (n) askedNames.push(n);
    }
  });
  return {
    // messages[lastUser] is a customer message with plain text (found above).
    userText: lastUser >= 0 ? /** @type {string} */ (messages[lastUser].content) : '',
    turnCalls,
    prevCalls,
    prevAssistant,
    thread,
    allUser,
    boundary,
    askedNames,
  };
}

/** The newest call of a tool. @param {SampleCall[]} calls @param {string} name */
const lastOf = (calls, name) => [...calls].reverse().find((c) => c.name === name);

// ---------- booking ----------
/** @typedef {{ time: string, barbers: string[] }} Slot */

/** n slots spread evenly over the list. @param {Slot[]} slots @param {number} n */
function spread(slots, n) {
  if (slots.length <= n) return slots;
  return Array.from({ length: n }, (_, i) => slots[Math.round((i * (slots.length - 1)) / (n - 1))]);
}
/**
 * The times to offer: the 3 nearest `near`, or 4 spread over the period asked for.
 * @param {Slot[]} slots
 * @param {string} period
 * @param {string} near  HH:MM, or ""
 */
function chooseSlots(slots, period, near) {
  let pool = slots.filter((s) => inPeriod(s.time, period));
  if (!pool.length) pool = slots;
  if (near) {
    return [...pool]
      .sort((a, b) => Math.abs(toMin(a.time) - toMin(near)) - Math.abs(toMin(b.time) - toMin(near)))
      .slice(0, 3)
      .sort((a, b) => toMin(a.time) - toMin(b.time));
  }
  return spread(pool, 4);
}
/** @param {Slot} s @param {string} barber */
const slotLine = (s, barber) => `• *${time12(s.time)}*${barber ? '' : ` (${s.barbers.join(', ')})`}`;

/**
 * What the customer has told us so far for a booking: service id, date, barber, period, time and name.
 * @param {ChatState} a
 * @param {string} today
 */
function bookingState(a, today) {
  const current = a.userText;
  const history = [...a.thread].reverse(); // newest first
  /** The first answer fn finds, in this message and then the earlier ones. @param {(text: string) => string | null} fn */
  const findIn = (fn) => {
    const v = fn(current);
    if (v) return v;
    for (const t of history) {
      const x = fn(t);
      if (x) return x;
    }
    return '';
  };
  const lastCheck = lastOf(
    a.prevCalls.filter((c) => c.index > a.boundary),
    'check_availability',
  );
  let service = parseService(current) || (lastCheck && lastCheck.input.service_id) || findIn(parseService);
  if (service && !serviceById(service)) service = '';
  const saidDate = parseDate(current, today);
  let date = saidDate || (lastCheck && lastCheck.result && lastCheck.result.date) || findIn((x) => parseDate(x, today));
  const barber = parseBarber(current) || (lastCheck && lastCheck.input.barber) || findIn(parseBarber);
  const period = parsePeriod(current) || findIn(parsePeriod);
  // A time: said now, or "the first one"/"yes" after we offered times, or said earlier for this same day.
  let time = parseTime(current);
  const offered = lastCheck && Array.isArray(lastCheck.result.slots) ? lastCheck.result.slots : [];
  if (!time && offered.length) {
    const shown = [...a.prevAssistant.matchAll(/\*(\d{1,2}:\d{2} [AP]M)\*/g)].map((x) => x[1]);
    const shownSlots = offered.filter((s) => shown.includes(time12(s.time)));
    const list = shownSlots.length ? shownSlots : offered;
    const c = current.toLowerCase();
    if (/\b(first|earliest|1st)\b/.test(c)) time = list[0].time;
    else if (/\b(last|latest)\b/.test(c)) time = list[list.length - 1].time;
    else if (/\bsecond\b|\b2nd\b/.test(c) && list[1]) time = list[1].time;
    else if (/\bthird\b|\b3rd\b/.test(c) && list[2]) time = list[2].time;
    else if (shownSlots.length === 1 && AFFIRM.test(current.trim())) time = shownSlots[0].time;
  }
  const sameDay = !saidDate || (lastCheck && lastCheck.result && saidDate === lastCheck.result.date);
  if (!time && sameDay) {
    // We just said "*2:30 PM* on Saturday is free" and asked for a name: that's the chosen time.
    const held = /\*(\d{1,2}):(\d{2}) ([AP]M)\* on [^\n]* is free/.exec(a.prevAssistant);
    if (held) time = toTime(((Number(held[1]) % 12) + (held[3] === 'PM' ? 12 : 0)) * 60 + Number(held[2]));
  }
  if (!time && sameDay)
    for (const t of history) {
      const x = parseTime(t);
      if (x) {
        time = x;
        break;
      }
    }
  if (date && date < today) date = '';
  const askedForName = /what name|name should i|your name|under what name/i.test(a.prevAssistant);
  let name = parseName(current, askedForName);
  if (!name)
    for (const t of [...a.allUser].reverse()) {
      const n = parseName(t, false);
      if (n) {
        name = n;
        break;
      }
    }
  if (!name && a.askedNames.length) name = a.askedNames[a.askedNames.length - 1];
  if (!name) {
    const b = lastOf(a.prevCalls, 'book_appointment');
    if (b && b.input.customer_name) name = b.input.customer_name;
  }
  return { service, date, barber, period, time, name };
}

/**
 * The next booking step: a tool call or a reply.
 * @param {ChatState} a
 * @param {string} today
 * @returns {SampleOutput}
 */
function bookingStep(a, today) {
  const st = bookingState(a, today);
  const calls = a.turnCalls;
  const lastBook = lastOf(calls, 'book_appointment');
  if (lastBook && lastBook.result.ok && lastBook.result.booking) {
    const b = lastBook.result.booking;
    return {
      text: `You're booked, ${String(b.customer).split(' ')[0]}! ✅\n\n*${b.service}* – ${jmd(b.price)}\n📅 ${b.day} at *${time12(b.time)}*\n💈 with ${b.barber}\n🆔 Booking ID: *${b.id}*\n\nPlease arrive 5 minutes early. Need to cancel? Just message us at least 2 hours before. See you then! 🙌`,
    };
  }
  if (!st.service) {
    const when = st.date ? ` for ${prettyDate(st.date)}` : '';
    return {
      text: `Sure thing! Which service would you like${when}? 💈\n• Skin fade – ${jmd(2500)}\n• Regular haircut – ${jmd(2000)}\n• Haircut + beard combo – ${jmd(3200)}\n• Beard trim and line-up – ${jmd(1200)}\n(Kids cuts, shaves and locs retwists too.)`,
    };
  }
  // bookingState only keeps a service id that is in business.json.
  const svc = /** @type {Service} */ (serviceById(st.service));
  if (!st.date)
    return {
      text: `Nice, a *${svc.name}* (${jmd(svc.price)}) 👌 What day works for you? We're open Tuesday to Sunday.`,
    };

  const checks = calls.filter((c) => c.name === 'check_availability');
  const bookFailed = lastBook && !lastBook.result.ok;
  if (!checks.length || (bookFailed && !checks.some((c) => c.index > lastBook.index))) {
    /** @type {SampleToolInput} */
    const input = { date: bookFailed ? lastBook.input.date : st.date, service_id: st.service };
    if (st.barber) input.barber = st.barber;
    return { tool: { name: 'check_availability', input } };
  }
  const last = checks[checks.length - 1];
  const r = last.result || {};
  if (r.error) {
    if (/barber/i.test(r.error))
      return {
        text: `We don't have a barber by that name 🤔 Our team is ${business.barbers.map((b) => b.name).join(', ')}. Who would you like?`,
      };
    return { text: 'Hmm, I couldn\'t check that day 🤔 Which date would you like? (e.g. "Saturday" or "27 December")' };
  }
  if (r.closed || !Array.isArray(r.slots) || !r.slots.length) {
    if (checks.length < 3)
      return {
        // A check_availability call always has a date (it is required).
        tool: {
          name: 'check_availability',
          input: { ...last.input, date: nextOpenDay(/** @type {string} */ (last.input.date)) },
        },
      };
    return {
      text: "We're fully booked over the next few days 😔 Want me to ask the team to fit you in, or try another day?",
    };
  }
  const first = checks[0];
  const moved = first.input.date !== r.date;
  const movedNote = moved
    ? first.result && first.result.closed
      ? `We're closed on ${prettyDate(/** @type {string} */ (first.input.date))} 😅 `
      : `${prettyDate(/** @type {string} */ (first.input.date))} is fully booked 😅 `
    : '';
  const withBarber = st.barber ? ` with ${st.barber}` : '';
  const slot = st.time && !moved && !bookFailed && r.slots.find((s) => s.time === st.time);
  if (slot) {
    if (st.name) {
      /** @type {SampleToolInput} */
      const input = { customer_name: st.name, service_id: st.service, date: r.date, time: slot.time };
      if (st.barber) input.barber = st.barber;
      return { tool: { name: 'book_appointment', input } };
    }
    return {
      text: `*${time12(slot.time)}* on ${r.day} is free with ${st.barber || slot.barbers[0]} 🙌 What name should I put the booking under?`,
    };
  }
  const options = chooseSlots(r.slots, st.period, st.time || '');
  let lead = `${movedNote}For a *${svc.name}* on *${r.day}*${withBarber}, I have:`;
  if (bookFailed) lead = `Ah, that time just got taken 😅 Closest times on ${r.day}:`;
  else if (st.time && !moved) lead = `${time12(st.time)} is taken on ${r.day}${withBarber} 😕 Closest times I have:`;
  const askedForName = /what name|name should i|your name|under what name/i.test(a.prevAssistant);
  const justNamed = askedForName && st.name && parseName(a.userText, true) === st.name && !st.time;
  if (justNamed && !bookFailed && !moved)
    lead = `Thanks, ${st.name.split(' ')[0]}! 🙌 For a *${svc.name}* on *${r.day}*${withBarber}, I have:`;
  const ask = st.name
    ? 'Which one works for you? 😊'
    : 'Which one works for you? And what name should I put the booking under? 😊';
  return { text: `${lead}\n${options.map((s) => slotLine(s, st.barber)).join('\n')}\n\n${ask}` };
}

// ---------- the responder ----------
/** @param {ClaudeMessageParam} m @returns {ClaudeMessageParam} */
const unstamp = (m) =>
  m.role === 'user' && typeof m.content === 'string' ? { ...m, content: m.content.replace(/^\[[^\]\n]*\]\n/, '') } : m; // drop the date/time line the server adds
/**
 * @param {ClaudeRequest} body
 * @returns {SampleOutput}
 */
function respond(body) {
  const messages = (Array.isArray(body && body.messages) ? body.messages : []).map(unstamp);
  const a = analyse(messages);
  const today = shopToday(body && body.system);
  const text = String(a.userText || '').trim();
  const t = text.toLowerCase();
  const seed = hash(text);

  // Anything already done this turn decides the next step.
  const done = a.turnCalls;
  const handoff = lastOf(done, 'handoff_to_human');
  if (handoff) {
    if (handoff.input.urgency === 'high')
      return {
        text: "I'm really sorry about that 😔 I've flagged this chat for a team member as a priority, and someone will reply right here shortly. Thank you for your patience 🙏",
      };
    if (/not (in|covered)/i.test(handoff.input.reason || ''))
      return {
        text: "Good question! I don't have that info on hand, so I've asked the team and someone will reply right here shortly 🙏 Anything else I can help with, like prices or a booking?",
      };
    return {
      text: "No problem 🙏 I've flagged this chat for a team member and someone will reply right here shortly. Anything I can help with in the meantime?",
    };
  }
  const lead = lastOf(done, 'capture_lead');
  if (lead) {
    const first = lead.input.name ? `, ${String(lead.input.name).split(' ')[0]}` : '';
    const product = /product/i.test(String(lead.input.interest));
    return {
      text: `Got it${first}! 🙌 I've sent your details to the team (${String(lead.input.interest).toLowerCase()}). Someone will message you here ${product ? 'to confirm your order' : 'with a quote'} soon. Anything else I can help with?`,
    };
  }
  const cancelled = lastOf(done, 'cancel_appointment');
  if (cancelled) {
    return {
      text: cancelled.result.ok
        ? `Done ✅ Booking *${cancelled.result.cancelled}* is cancelled. Want me to find you a new time?`
        : "Hmm, I couldn't find that booking on this number 🤔 Could you send me the booking ID? (It looks like CB-XXXXXX.)",
    };
  }
  const listed = lastOf(done, 'list_my_bookings');
  if (listed) {
    const list = listed.result.bookings || [];
    const wantsCancel = /cancel|can't make|cant make|won't make|reschedul|move my/.test(t);
    if (!list.length) return { text: "I don't see any upcoming bookings on this number 🤔 Want me to book you in?" };
    if (wantsCancel && list.length === 1)
      return { tool: { name: 'cancel_appointment', input: { booking_id: list[0].id } } };
    const lines = list
      .map((b) => `• *${b.id}* – ${b.service}, ${b.day} at ${time12(b.time)} with ${b.barber}`)
      .join('\n');
    return {
      text: wantsCancel
        ? `You have these bookings:\n${lines}\n\nWhich one should I cancel? Send me the ID.`
        : `Here's what you have coming up 📅\n${lines}\n\nNeed to change anything?`,
    };
  }
  if (done.length && done.every((c) => c.name === 'check_availability' || c.name === 'book_appointment'))
    return bookingStep(a, today);

  // A new customer message: work out what they want.
  const angryRx =
    /complain|refund|rude|terrible|worst|bad (cut|service|experience)|messed up|unhappy|disappointed|not happy|angry|ruined|vex/;
  if (
    /real person|\bhuman\b|speak (to|with)|talk (to|with)|manager|owner|staff member|someone real|call me back/.test(
      t,
    ) ||
    angryRx.test(t)
  ) {
    const angry = angryRx.test(t);
    const reason = angry ? (/refund/.test(t) ? 'Refund request' : 'Complaint') : 'Customer asked for a person';
    return {
      tool: {
        name: 'handoff_to_human',
        input: {
          reason,
          summary: `Customer wrote: "${text.slice(0, 160)}"${angry ? ' Please reply personally and put it right.' : ' Please pick up the chat.'}`,
          urgency: angry ? 'high' : 'normal',
        },
      },
    };
  }

  const eventRx =
    /house ?call|home visit|wedding|\bevent\b|party|bridal|groom|graduation|\bprom\b|photo ?shoot|corporate|group (booking|of)|come to (my|our|the)|on location|bulk order|\border\b.{0,30}\b(beard oil|pomade|edge control|products?)/;
  const inLeadThread = /how many people|\*how many\*|what you need, how many/i.test(a.prevAssistant);
  if (eventRx.test(t) || (inLeadThread && !NEGATE.test(t))) {
    const ctx = [...a.thread.slice(-3), text].join(' ');
    const lc = ctx.toLowerCase();
    const interest = /wedding|bridal|groom/.test(lc)
      ? 'House call for a wedding'
      : /\bprom\b|graduation/.test(lc)
        ? 'House call for a prom or graduation'
        : /photo ?shoot/.test(lc)
          ? 'On-location grooming for a photoshoot'
          : /corporate|office/.test(lc)
            ? 'Corporate grooming event'
            : /order|oil|pomade|edge control|product/.test(lc)
              ? 'Product order'
              : /party|event/.test(lc)
                ? 'House call for an event'
                : 'House call';
    const peopleRx = /\b(\d+)\s*(people|guys|men|groomsmen|persons|heads|of us|pieces|bottles|tins|jars)\b/;
    const hasDetails = inLeadThread || parseDate(text, today) || peopleRx.test(t);
    if (hasDetails) {
      let name = parseName(text, inLeadThread);
      if (!name)
        for (const u of [...a.allUser].reverse()) {
          const n = parseName(u, false);
          if (n) {
            name = n;
            break;
          }
        }
      const date = parseDate(ctx, today);
      const people = (peopleRx.exec(lc) || [])[1];
      const details = [
        date ? `Date: ${prettyDate(date)}${date < addDays(today, 3) ? ' (short notice: under 3 days)' : ''}` : '',
        people ? `${interest === 'Product order' ? 'Quantity' : 'Group size'}: ${people}` : '',
        `Customer said: "${text.slice(0, 220)}"`,
      ]
        .filter(Boolean)
        .join('. ');
      /** @type {SampleToolInput} */
      const input = { interest, details };
      if (name) input.name = name;
      return { tool: { name: 'capture_lead', input } };
    }
    if (interest === 'Product order')
      return {
        text: "We sell *beard oil*, *wave pomade* and *edge control* from *JMD 900* 🧴 For a bigger order, tell me what you need, how many, and your name, and I'll pass it to the team.",
      };
    return {
      text: 'Yes! We do house calls for *events and weddings* 💍 They need to be booked at least 3 days ahead, and a team member will quote the price.\n\nCould you send me the *date*, *location*, *how many people* need cuts, and your *name*?',
    };
  }

  if (
    /cancel|can't make it|cant make it|won't make it|reschedul|move my (booking|appointment)/.test(t) ||
    (/\bCB-[0-9A-F]{6}\b/i.test(text) && /cancel/i.test(a.prevAssistant))
  ) {
    const id = (/\bCB-[0-9A-F]{6}\b/i.exec(text) || [])[0];
    if (id) return { tool: { name: 'cancel_appointment', input: { booking_id: id.toUpperCase() } } };
    return { tool: { name: 'list_my_bookings', input: {} } };
  }
  if (/my (booking|appointment)s?|what (did|have) i book|when is my|do i have (a|an|any) (booking|appointment)/.test(t))
    return { tool: { name: 'list_my_bookings', input: {} } };

  // Booking: explicit intent, or a follow-up to a booking question we just asked.
  const bookingFollowUp =
    /what name|which one works|what day works|which service would you like|closest times|which of those|is free with/i.test(
      a.prevAssistant,
    );
  const wantsBooking =
    /\bbook|appointment|\bappt|\bslot|available|availability|free (on|at|this|tomorrow|today)|any (time|space|openings?)|can (i|you|marlon|shanice|dwayne) (come|do|get|fit|take)|squeeze me|come in|reserve|schedule|check a time/.test(
      t,
    );
  const info = infoReply(text);
  const serviceAndWhen = parseService(t) && (parseDate(t, today) || parseTime(t));
  if (wantsBooking || serviceAndWhen || (bookingFollowUp && !info && !NEGATE.test(t) && !/thank/.test(t)))
    return bookingStep(a, today);
  if (info) return { text: info };

  if (/^(hi|hello|hey|good (morning|afternoon|evening)|wah gwaan|wha gwaan|yo|greetings|sup)\b/.test(t)) {
    return {
      text: pick(
        [
          'Hey! 👋 Welcome to *Crown & Blade*. Want to see prices, or should I check a time for you?',
          'Wah gwaan! 👋 How can I help today? I can share prices, check times or book you in.',
        ],
        seed,
      ),
    };
  }
  if (/thank|thanks|\bthx\b|\bty\b|appreciate|bless/.test(t))
    return {
      text: pick(
        [
          "You're welcome! 🙌 See you at the shop.",
          'Anytime! 💈 Message us if you need anything else.',
          'No problem at all! Have a great day 😊',
        ],
        seed,
      ),
    };
  if (NEGATE.test(t)) return { text: 'All good! 👍 Message us anytime you need a cut. Have a great day!' };
  if (parseService(t)) {
    const svc = /** @type {Service} */ (serviceById(parseService(t)));
    return {
      text: `A *${svc.name}* is *${jmd(svc.price)}* (about ${svc.minutes} min) ✂️ Want me to book you in? What day works for you?`,
    };
  }
  if (/\?$/.test(text) || /^(do|does|can|could|will|is|are|what|how|why|when|where|who)\b/.test(t)) {
    return {
      tool: {
        name: 'handoff_to_human',
        input: {
          reason: 'Question not covered by the shop info',
          summary: `Customer asked: "${text.slice(0, 160)}". Not in the business info, please answer.`,
          urgency: 'low',
        },
      },
    };
  }
  return {
    text: 'I can help with prices, opening hours and bookings 💈 For example: "Book a skin fade Saturday afternoon" or "What are your prices?" What would you like to do?',
  };
}

module.exports = { respond };

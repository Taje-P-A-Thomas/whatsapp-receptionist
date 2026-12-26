// Sample mode for the WhatsApp receptionist: answers in place of the Claude API when no API key
// is set. respond(body) gets the exact request runAgent() sends (system, tools, messages) and
// scripts the same tool use Claude would do: check_availability -> book_appointment -> confirm,
// capture_lead for events, handoff_to_human for complaints or "a real person", list/cancel
// bookings. The app runs the real tools, so bookings, leads and handoffs land in the owner view.
// Each call looks at the conversation so far (including tool results) and picks the next step.
const business = require('./business.json');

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

// ---------- reading what the customer said ----------
function parseDate(text, today) {
  const t = ` ${String(text).toLowerCase()} `;
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/day after tomorrow/.test(t)) return addDays(today, 2);
  if (/\b(tomorrow|tmrw|tmr|tomoz)\b/.test(t)) return addDays(today, 1);
  if (/\b(today|tonight|this (morning|afternoon|evening)|later today|right now)\b/.test(t)) return today;
  const year = Number(today.slice(0, 4));
  const fromParts = (day, mon) => {
    if (!(day >= 1 && day <= 31 && mon >= 0 && mon <= 11)) return null;
    let d = `${year}-${String(mon + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (d < today) d = `${year + 1}${d.slice(4)}`;
    return d;
  };
  m = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/.exec(t);
  if (m) return fromParts(Number(m[1]), MONTHS.indexOf(m[2]));
  m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(t);
  if (m) return fromParts(Number(m[2]), MONTHS.indexOf(m[1]));
  m = /\b(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?\b/.exec(t);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return b > 12 ? fromParts(b, a - 1) : fromParts(a, b - 1);
  }
  for (let i = 0; i < 7; i += 1) {
    if (DAY_RX[i].test(t)) {
      let diff = (i - dow(today) + 7) % 7;
      if (diff === 0 && !/\b(this|today)\b/.test(t)) diff = 7;
      if (new RegExp(`next\\s+${DAY_NAMES[i].slice(0, 3)}`).test(t) && diff < 3) diff += 7;
      return addDays(today, diff);
    }
  }
  m =
    /\bthe\s+(\d{1,2})(?:st|nd|rd|th)?\b(?!\s*(?:[:.]\d|a\.?m\b|p\.?m\b|o'?clock|one\b|slot|people|of us|guys|ladies))|\b(\d{1,2})(?:st|nd|rd|th)\b/.exec(
      t,
    );
  if (m) {
    const day = Number(m[1] || m[2]);
    const mon = Number(today.slice(5, 7)) - 1;
    if (day >= Number(today.slice(8, 10))) return fromParts(day, mon);
    return mon === 11 ? `${year + 1}-01-${String(day).padStart(2, '0')}` : fromParts(day, mon + 1);
  }
  return null;
}

function parseTime(text) {
  const t = String(text).toLowerCase();
  if (/\b(noon|midday|12 ?o'?clock)\b/.test(t)) return '12:00';
  let h;
  let mins = 0;
  let ap = '';
  let m = /\b(\d{1,2})[:.](\d{2})\s*(a\.?m\.?|p\.?m\.?)?/.exec(t);
  if (m) {
    h = Number(m[1]);
    mins = Number(m[2]);
    ap = m[3] || '';
  }
  if (h === undefined) {
    m = /\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/.exec(t);
    if (m) {
      h = Number(m[1]);
      ap = m[2];
    }
  }
  if (h === undefined) {
    m = /\b(\d{1,2})\s*o'?clock\b/.exec(t);
    if (m) h = Number(m[1]);
  }
  if (h === undefined) {
    m =
      /\b(?:at|by|around|about|bout|after|before|from)\s+(\d{1,2})(?!\s*(?:st|nd|rd|th|\/|-|\d|people|persons|person|guests|guys|men|kids|years|yrs|year|min|mins|minutes|hours|hrs|k\b|,\d|jmd|\$))\b/.exec(
        t,
      );
    if (m) h = Number(m[1]);
  }
  if (h === undefined || h > 23 || mins > 59) return null;
  if (/p/.test(ap) && h < 12) h += 12;
  else if (/a/.test(ap) && h === 12) h = 0;
  else if (!ap && h >= 1 && h <= 7) h += 12;
  return toTime(h * 60 + mins);
}

function parsePeriod(text) {
  const t = String(text).toLowerCase();
  if (/\bmorning\b|\bearly\b/.test(t)) return 'morning';
  if (/\blunch\b/.test(t)) return 'lunch';
  if (/\bafternoon\b/.test(t)) return 'afternoon';
  if (/\bevening\b|\bafter work\b|\btonight\b/.test(t)) return 'evening';
  return '';
}
const inPeriod = (time, p) => {
  const m = toMin(time);
  if (p === 'morning') return m < 12 * 60;
  if (p === 'lunch') return m >= 11 * 60 + 30 && m < 14 * 60;
  if (p === 'afternoon') return m >= 12 * 60 && m < 17 * 60;
  if (p === 'evening') return m >= 16 * 60 + 30;
  return true;
};

function parseService(text) {
  const t = String(text).toLowerCase();
  if (
    /(cut|haircut|trim)\s*(\+|and|&|n|with|plus)\s*(a\s+)?beard|beard\s*(\+|and|&|with|plus)\s*(a\s+)?(hair)?cut|combo/.test(
      t,
    )
  )
    return 'cut_beard';
  if (/\blocs?\b|retwist|dread|re-twist/.test(t)) return 'locs';
  if (/\bkids?\b|child|\bson\b|daughter|\bboy\b|little one|under 12|toddler/.test(t)) return 'kids';
  if (/skin ?fade|\bfade\b|taper|bald fade/.test(t)) return 'fade';
  if (/hot towel|\bshave\b/.test(t)) return 'shave';
  if (/beard|line[- ]?up|edge up|shape up/.test(t)) return 'beard';
  if (/\bdesign\b|\bpart\b|parting/.test(t)) return 'design';
  if (/hair ?cut|\bcut\b|\btrim\b|\blow cut\b|\bclean up\b/.test(t)) return 'cut';
  return '';
}
const serviceById = (id) => business.services.find((s) => s.id === id);

function parseBarber(text) {
  const t = String(text).toLowerCase();
  const b = business.barbers.find((x) => new RegExp(`\\b${x.name.toLowerCase()}\\b`).test(t));
  return b ? b.name : '';
}

const NOT_NAMES = new Set(
  'looking wondering free available tomorrow today a an the my me interested trying going booked not sure good fine ok okay ready here calling coming kids kid son daughter wedding event yes yeah yep no nope please thanks thank just still also so very really in on at it that this one two him her them us all sorry happy glad done cool great perfect fade cut haircut beard shave locs morning afternoon evening tonight noon later now hoping after before about around asking new back out unhappy upset angry over under booking appointment what when how who why where work works pm am cash card house call person human real staff someone somebody nobody wanting want need gonna able late early first last earliest latest next same customer regular local there and or but to of for with be is was cancel book chat hi hello hey would like can could will i you we they he she bout from fine'.split(
    ' ',
  ),
);
DAY_NAMES.forEach((d) => NOT_NAMES.add(d));
'jan january feb february march april may june july august sept september october november december dec nov oct'
  .split(' ')
  .forEach((m) => NOT_NAMES.add(m));
business.barbers.forEach((b) => NOT_NAMES.add(b.name.toLowerCase()));

function cleanName(raw) {
  const words = String(raw)
    .replace(/[^A-Za-z' -]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = [];
  for (const w of words) {
    if (NOT_NAMES.has(w.toLowerCase())) break;
    out.push(w);
    if (out.length === 2) break;
  }
  return out.length ? cap(out.join(' ').toLowerCase()) : '';
}

function parseName(text, askedForName) {
  let m = /\b(?:my name is|my name's|name is|name's|call me|the name is)\s+([A-Za-z][A-Za-z' -]{1,40})/i.exec(text);
  if (m) {
    const n = cleanName(m[1]);
    if (n) return n;
  }
  m = /\b(?:i am|i'm|im|this is|it's|its)\s+([A-Za-z][A-Za-z' -]{1,40})/i.exec(text);
  if (m) {
    const first = m[1].split(/\s+/)[0];
    if (askedForName || /^[A-Z]/.test(first)) {
      const n = cleanName(m[1]);
      if (n) return n;
    }
  }
  m = /\b(?:under|for)\s+([A-Z][a-z' -]{1,30})/.exec(text);
  if (m) {
    const n = cleanName(m[1]);
    if (n) return n;
  }
  if (askedForName) {
    const rest = String(text)
      .replace(/\b\d{1,2}([:.]\d{2})?\s*(am|pm|a\.m\.|p\.m\.)?/gi, ' ')
      .replace(/[^A-Za-z' -]/g, ' ')
      .replace(/(^|\s)-+|-+(\s|$)/g, ' ')
      .split(/\s+/)
      .filter((w) => w && !NOT_NAMES.has(w.toLowerCase()));
    if (rest.length >= 1 && rest.length <= 3) return cap(rest.slice(0, 2).join(' ').toLowerCase());
  }
  return '';
}

const AFFIRM =
  /^(yes|yeah|yea|ya|yep|yup|sure|ok|okay|k|cool|perfect|great|sounds good|that works|works for me|do it|go ahead|please|book it|confirm|alright|aight|bet|nice)\b/i;
const NEGATE = /^(no|nope|nah|not really|no thanks|no thank you|that's all|thats all|i'm good|im good|all good)\b/i;

// ---------- conversation state ----------
function textOfContent(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c))
    return c
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n');
  return '';
}

function analyse(messages) {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1)
    if (messages[i].role === 'user' && typeof messages[i].content === 'string') {
      lastUser = i;
      break;
    }
  const results = new Map();
  const all = [];
  messages.forEach((m, i) => {
    if (!Array.isArray(m.content)) return;
    for (const b of m.content) {
      if (b.type === 'tool_use') all.push({ id: b.id, name: b.name, input: b.input || {}, index: i });
      if (b.type === 'tool_result')
        results.set(b.tool_use_id, safeJson(typeof b.content === 'string' ? b.content : textOfContent(b.content)));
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
  const thread = [];
  const allUser = [];
  messages.forEach((m, i) => {
    if (m.role !== 'user' || typeof m.content !== 'string' || i === lastUser) return;
    allUser.push(m.content);
    if (i > boundary) thread.push(m.content);
  });
  // Names given in answer to "what name should I put the booking under?".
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
    userText: lastUser >= 0 ? messages[lastUser].content : '',
    turnCalls,
    prevCalls,
    prevAssistant,
    thread,
    allUser,
    boundary,
    askedNames,
  };
}

const lastOf = (calls, name) => [...calls].reverse().find((c) => c.name === name);

// ---------- replies that need no tools ----------
function priceList() {
  const lines = business.services.map((s) => `• ${s.name} – *${jmd(s.price)}*`);
  return `Here's our price list 💈\n${lines.join('\n')}\n\nWant me to check a time for you?`;
}
function hoursText() {
  const fmt = (h) => `${time12(h[0]).replace(':00', '')}–${time12(h[1]).replace(':00', '')}`;
  return `We're open *Tue–Thu* ${fmt(business.hours.tue)}, *Fri* ${fmt(business.hours.fri)}, *Sat* ${fmt(business.hours.sat)} and *Sun* ${fmt(business.hours.sun)}. Closed Mondays.`;
}

function infoReply(t) {
  const q = t.toLowerCase();
  if (/price|cost|how much|\brates?\b|menu|services|charge/.test(q)) {
    const s = parseService(q);
    if (s && !/price list|all|menu|services/.test(q)) {
      const svc = serviceById(s);
      return `A *${svc.name}* is *${jmd(svc.price)}* and takes about ${svc.minutes} minutes. Want me to check a time for you? ✂️`;
    }
    return priceList();
  }
  if (/hours|open|clos(e|ing)|what time do you|when are you/.test(q))
    return `${hoursText()}\n\nWalk-ins welcome, but booked clients get priority 👌`;
  if (/where|location|address|located|direction|find you/.test(q))
    return `We're at *${business.location.replace(' (demo address)', '')}*. Free parking at the back of the plaza 🚗`;
  if (/park/.test(q)) return 'Yes! Free parking at the back of the plaza 🚗';
  if (/\bpay|cash|card|lynk|visa|mastercard|debit/.test(q))
    return 'We accept *cash*, *debit/credit cards* and *Lynk* 💳';
  if (/walk[- ]?in/.test(q))
    return 'Walk-ins are welcome 🙌 Booked clients get priority though, so booking is the safest way to skip the wait. Want me to find you a time?';
  if (/gift ?card|voucher/.test(q)) return 'Yes, we do gift cards 🎁 Any amount from *JMD 2,000*, available in-store.';
  if (/product|pomade|beard oil|edge control|\bsell\b/.test(q))
    return "Yes, we sell *beard oil*, *wave pomade* and *edge control*, from *JMD 900* 🧴 Pick them up any time we're open.";
  if (/running late|be late|cancel(lation)? policy|policy|policies|no[- ]show/.test(q))
    return 'Please arrive *5 minutes early* 🙏 After 15 minutes late the slot may be given away. To cancel or reschedule, just let us know at least *2 hours* before.';
  if (/barbers|who (cuts|works)|\bstaff\b|your team/.test(q))
    return `Our barbers 💈\n${business.barbers.map((b) => `• *${b.name}* – ${b.specialty}`).join('\n')}\n\nWant to book with one of them?`;
  if (/phone number|your number|call (you|the shop)/.test(q))
    return `You can call the shop on *${business.phone}*, or just book right here in the chat 📲`;
  return '';
}

// ---------- booking ----------
function spread(slots, n) {
  if (slots.length <= n) return slots;
  return Array.from({ length: n }, (_, i) => slots[Math.round((i * (slots.length - 1)) / (n - 1))]);
}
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
const slotLine = (s, barber) => `• *${time12(s.time)}*${barber ? '' : ` (${s.barbers.join(', ')})`}`;

function bookingState(a, today) {
  const current = a.userText;
  const history = [...a.thread].reverse(); // newest first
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
  const svc = serviceById(st.service);
  if (!st.date)
    return {
      text: `Nice, a *${svc.name}* (${jmd(svc.price)}) 👌 What day works for you? We're open Tuesday to Sunday.`,
    };

  const checks = calls.filter((c) => c.name === 'check_availability');
  const bookFailed = lastBook && !lastBook.result.ok;
  if (!checks.length || (bookFailed && !checks.some((c) => c.index > lastBook.index))) {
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
      return { tool: { name: 'check_availability', input: { ...last.input, date: nextOpenDay(last.input.date) } } };
    return {
      text: "We're fully booked over the next few days 😔 Want me to ask the team to fit you in, or try another day?",
    };
  }
  const first = checks[0];
  const moved = first.input.date !== r.date;
  const movedNote = moved
    ? first.result && first.result.closed
      ? `We're closed on ${prettyDate(first.input.date)} 😅 `
      : `${prettyDate(first.input.date)} is fully booked 😅 `
    : '';
  const withBarber = st.barber ? ` with ${st.barber}` : '';
  const slot = st.time && !moved && !bookFailed && r.slots.find((s) => s.time === st.time);
  if (slot) {
    if (st.name) {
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
const unstamp = (m) =>
  m.role === 'user' && typeof m.content === 'string' ? { ...m, content: m.content.replace(/^\[[^\]\n]*\]\n/, '') } : m; // drop the date/time line the server adds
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
    const product = /product/i.test(lead.input.interest);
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
    const svc = serviceById(parseService(t));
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

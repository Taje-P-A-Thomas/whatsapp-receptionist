// Reading what a customer typed in sample mode: dates, times, services, barbers, names and
// yes / no answers.
const business = require('../business.json');
const { addDays, MONTHS, DAY_RX, dow, DAY_NAMES, toTime, toMin, cap } = require('./helpers');

// ---------- reading what the customer said ----------
/**
 * A date the customer named ("Saturday", "27 Dec", "tomorrow"...), as YYYY-MM-DD, or null.
 * @param {unknown} text
 * @param {string} today  YYYY-MM-DD in the shop
 * @returns {string | null}
 */
function parseDate(text, today) {
  const t = ` ${String(text).toLowerCase()} `;
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/day after tomorrow/.test(t)) return addDays(today, 2);
  if (/\b(tomorrow|tmrw|tmr|tomoz)\b/.test(t)) return addDays(today, 1);
  if (/\b(today|tonight|this (morning|afternoon|evening)|later today|right now)\b/.test(t)) return today;
  const year = Number(today.slice(0, 4));
  /** @param {number} day @param {number} mon  0 = January */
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

/**
 * A time the customer named, as HH:MM (24-hour), or null.
 * @param {unknown} text
 * @returns {string | null}
 */
function parseTime(text) {
  const t = String(text).toLowerCase();
  if (/\b(noon|midday|12 ?o'?clock)\b/.test(t)) return '12:00';
  /** @type {number | undefined} */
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

/** "morning", "lunch", "afternoon", "evening" or "". @param {unknown} text */
function parsePeriod(text) {
  const t = String(text).toLowerCase();
  if (/\bmorning\b|\bearly\b/.test(t)) return 'morning';
  if (/\blunch\b/.test(t)) return 'lunch';
  if (/\bafternoon\b/.test(t)) return 'afternoon';
  if (/\bevening\b|\bafter work\b|\btonight\b/.test(t)) return 'evening';
  return '';
}

/** @param {string} time  HH:MM @param {string} p  a period from parsePeriod */
const inPeriod = (time, p) => {
  const m = toMin(time);
  if (p === 'morning') return m < 12 * 60;
  if (p === 'lunch') return m >= 11 * 60 + 30 && m < 14 * 60;
  if (p === 'afternoon') return m >= 12 * 60 && m < 17 * 60;
  if (p === 'evening') return m >= 16 * 60 + 30;
  return true;
};

/** The id of the service the customer named, or "". @param {unknown} text */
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

/** @param {unknown} id */
const serviceById = (id) => business.services.find((s) => s.id === id);

/** The barber the customer named, or "". @param {unknown} text */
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

/** Up to two words of a name, stopping at a word that is not a name. @param {unknown} raw */
function cleanName(raw) {
  const words = String(raw)
    .replace(/[^A-Za-z' -]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  /** @type {string[]} */
  const out = [];
  for (const w of words) {
    if (NOT_NAMES.has(w.toLowerCase())) break;
    out.push(w);
    if (out.length === 2) break;
  }
  return out.length ? cap(out.join(' ').toLowerCase()) : '';
}

/**
 * The customer's name, if the message gives one ("my name is...", or the whole answer after we asked).
 * @param {string} text
 * @param {boolean} askedForName
 */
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

module.exports = {
  parseDate,
  parseTime,
  parsePeriod,
  inPeriod,
  parseService,
  serviceById,
  parseBarber,
  NOT_NAMES,
  cleanName,
  parseName,
  AFFIRM,
  NEGATE,
};

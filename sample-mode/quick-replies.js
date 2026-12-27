// Replies that need no tools in the WhatsApp receptionist's sample mode: prices, opening hours,
// location and other questions answered from business.json.
const business = require('../business.json');
const { jmd, time12 } = require('./helpers');
const { parseService, serviceById } = require('./understanding');

// ---------- replies that need no tools ----------
function priceList() {
  const lines = business.services.map((s) => `• ${s.name} – *${jmd(s.price)}*`);
  return `Here's our price list 💈\n${lines.join('\n')}\n\nWant me to check a time for you?`;
}

function hoursText() {
  /** @param {string[]} h  [opens, closes] */
  const fmt = (h) => `${time12(h[0]).replace(':00', '')}–${time12(h[1]).replace(':00', '')}`;
  return `We're open *Tue–Thu* ${fmt(business.hours.tue)}, *Fri* ${fmt(business.hours.fri)}, *Sat* ${fmt(business.hours.sat)} and *Sun* ${fmt(business.hours.sun)}. Closed Mondays.`;
}

/** An answer from the shop info (prices, hours, location...), or "" when the message is about something else. @param {string} t */
function infoReply(t) {
  const q = t.toLowerCase();
  if (/price|cost|how much|\brates?\b|menu|services|charge/.test(q)) {
    const s = parseService(q);
    if (s && !/price list|all|menu|services/.test(q)) {
      // parseService only returns ids from business.json.
      const svc = /** @type {Service} */ (serviceById(s));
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

module.exports = { priceList, hoursText, infoReply };

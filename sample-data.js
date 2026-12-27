// Built-in sample bookings, leads and hand-offs for the owner view, so it shows something on a
// first visit (SAMPLE_DATA=0 turns them off).
const business = require('./business.json');
const { db } = require('./state');
const { toMin, isUpcoming, nowInShop, weekdayOf } = require('./scheduling');

// ---------- Sample owner data ----------
// The owner view always holds a few realistic sample records (marked sample: true), so a first visit
// never lands on empty lanes. Fixed ids keep it idempotent across instances. Whenever a sample booking
// has gone by, the three are moved to the next open days, so the Upcoming lane never goes stale.
/**
 * The next `count` days the shop is open, after today (YYYY-MM-DD).
 * @param {number} count
 */
function nextOpenDays(count) {
  /** @type {string[]} */
  const out = [];
  let d = nowInShop().date;
  for (let i = 0; i < 14 && out.length < count; i += 1) {
    d = new Date(Date.parse(`${d}T12:00:00Z`) + 864e5).toISOString().slice(0, 10);
    if (business.hours[weekdayOf(d)]) out.push(d);
  }
  return out;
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
  /** @param {number} h */
  const hoursAgo = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const now = nowInShop();
  const current = SAMPLE_BOOKINGS.map((s) => data.bookings.find((b) => b.id === s.id));
  if (current.some((b) => !b || !isUpcoming(b, now))) {
    const days = nextOpenDays(2);
    for (const s of SAMPLE_BOOKINGS) {
      // Every sample uses a service id from business.json.
      const svc = /** @type {Service} */ (business.services.find((x) => x.id === s.service));
      const date = days[s.day] || days[0];
      /** @type {Omit<Booking, 'id' | 'createdAt'>} */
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
  /**
   * Add a sample lead or hand-off unless it is already there.
   * @template {'leads' | 'handoffs'} K
   * @param {K} list
   * @param {ReceptionistData[K][number]} item
   */
  const ensure = (list, item) => {
    /** @type {{ id: string }[]} */
    const items = data[list];
    if (!items.some((x) => x.id === item.id)) {
      items.push(item);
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

module.exports = { nextOpenDays, SAMPLE_BOOKINGS, ensureSampleData };

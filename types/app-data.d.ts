// The WhatsApp receptionist's saved data and chat sessions (state.js). Global names for the JSDoc
// comments; only used by the type check (npm run typecheck).

/** One appointment (db.data.bookings). */
interface Booking {
  id: string;
  status: 'confirmed' | 'cancelled';
  customer: string;
  phone: string;
  /** The service's name, e.g. "Skin fade". */
  service: string;
  /** JMD. */
  price: number;
  minutes: number;
  /** YYYY-MM-DD in the shop's timezone. */
  date: string;
  /** HH:MM, 24-hour. */
  time: string;
  /** The start time in minutes after midnight. */
  startMin: number;
  barber: string;
  notes: string;
  createdAt: string;
  /** Built-in sample (kept by the daily reset). */
  sample?: boolean;
}

/** An enquiry for the shop to follow up (db.data.leads). */
interface Lead {
  id: string;
  name: string;
  phone: string;
  interest: string;
  details: string;
  createdAt: string;
  sample?: boolean;
}

/** A chat flagged for a team member (db.data.handoffs). */
interface Handoff {
  id: string;
  phone: string;
  reason: string;
  summary: string;
  urgency: string;
  createdAt: string;
  sample?: boolean;
}

/** Everything the receptionist saves. */
interface ReceptionistData {
  bookings: Booking[];
  leads: Lead[];
  handoffs: Handoff[];
}

/** One WhatsApp chat between messages. */
interface ChatSession {
  /** The conversation as sent to Claude. */
  messages: ClaudeMessageParam[];
  /** The customer's WhatsApp number. */
  phone: string;
  lastSeen?: number;
}

/** Something that happened in a chat turn, shown under the reply (a booking, a lead, a hand-off). */
interface ChatEvent {
  type: string;
  text: string;
}

/** A service from business.json. */
type Service = (typeof import('../business.json'))['services'][number];

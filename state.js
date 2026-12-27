// The WhatsApp receptionist's saved data: bookings, leads and hand-offs, and each chat between
// messages (Postgres via lib/store.js).
const { createStore, createSessions } = require('./lib/store');

const APP_ID = 'whatsapp-receptionist';

// Visitors' test bookings, leads and hand-offs clear at midnight (Jamaica time); the samples stay.
const db = createStore(
  'receptionist',
  { bookings: [], leads: [], handoffs: [] },
  { daily: ['bookings', 'leads', 'handoffs'] },
);

const sessions = createSessions(APP_ID); // sessionId -> { messages, phone, lastSeen }, saved in Postgres

module.exports = { APP_ID, db, sessions };

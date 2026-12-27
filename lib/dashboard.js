// Reports activity to App 6 (Automation Dashboard).
// - If DASHBOARD_URL is set, the event is sent there over HTTP (with DASHBOARD_KEY).
// - Otherwise, when the app shares the dashboard's database (same DATABASE_URL), the event is
//   written straight into the dashboard's table, so no extra settings are needed.
// Either way it runs after the response (waitUntil on Vercel) and a failure never breaks the app.
const crypto = require('node:crypto');
const { query, keepAlive, hasDatabase } = require('./store');

const MAX_EVENTS = 5000;

/** @param {DashboardEvent} event */
async function saveEvent(event) {
  await query(
    `INSERT INTO aip_items (app, coll, id, data) VALUES ('dashboard', 'events', $1, $2::jsonb)
     ON CONFLICT (app, coll, id) DO NOTHING`,
    [event.id, JSON.stringify(event)],
  );
  if (Math.random() < 0.05) {
    await query(
      `DELETE FROM aip_items WHERE app = 'dashboard' AND coll = 'events' AND seq < (
         SELECT seq FROM aip_items WHERE app = 'dashboard' AND coll = 'events' ORDER BY seq DESC OFFSET $1 LIMIT 1)`,
      [MAX_EVENTS - 1],
    );
  }
}

/**
 * Report one event (e.g. a booking made) for the dashboard. Never throws.
 * @param {string} app  the app's id, e.g. "whatsapp-receptionist"
 * @param {string} type  what happened, e.g. "booking_created"
 * @param {JsonObject} [details]
 */
function report(app, type, details = {}) {
  const at = new Date().toISOString();
  const url = process.env.DASHBOARD_URL;
  /** @type {Promise<unknown>} */
  let p;
  if (url) {
    p = fetch(`${url.replace(/\/$/, '')}/api/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.DASHBOARD_KEY || '' },
      body: JSON.stringify({ app, type, details, at }),
      signal: AbortSignal.timeout(4000),
    });
  } else if (hasDatabase() && process.env.DASHBOARD_REPORTS !== 'off') {
    p = saveEvent({ id: crypto.randomUUID(), app, type, details, at });
  } else {
    return;
  }
  keepAlive(p.catch((/** @type {Error} */ e) => console.warn(`[dashboard] report failed: ${e.message}`)));
}

module.exports = { report, saveEvent, MAX_EVENTS };

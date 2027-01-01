// End-to-end smoke test for this app against a fake Claude API and a Postgres test database.
// Run: TEST_DATABASE_URL=postgres://user:pass@localhost:5432/aip_test npm test
// (skipped when TEST_DATABASE_URL is not set; CI provides a Postgres service).
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { SKIP, req, exportsVercelApp, setup } = require('./helpers');
const { asOwner } = require('./account-helpers');

test('exports its Express app and does not listen when VERCEL is set', () => {
  assert.equal(exportsVercelApp(), 'app');
});

describe('WhatsApp receptionist', { skip: SKIP }, () => {
  /** @type {Awaited<ReturnType<typeof setup>>} */
  let h;
  /** @type {number} */
  let P;
  /** @type {Awaited<ReturnType<typeof h.startApp>>} */
  let first;
  before(async () => {
    h = await setup({ dashboard: true });
    first = await h.startApp();
    P = first.port;
  });
  after(() => h && h.stop());

  test('serves its page, base.css, app.js and /health', async () => {
    const page = await req(P, '/');
    assert.equal(page.status, 200);
    assert.match(page.data, /<!DOCTYPE html>/);
    assert.match(page.data, /Designed and Developed by <strong>Tajé Pierre André Thomas<\/strong>/);
    assert.equal((await req(P, '/base.css')).status, 200);
    assert.equal((await req(P, '/app.js')).status, 200);
  });

  test('business info', async () => {
    const r = await req(P, '/api/business');
    assert.equal(r.data.name, 'Crown & Blade Barbershop');
  });

  test('plain question gets a reply', async () => {
    const r = await req(P, '/api/chat', {
      method: 'POST',
      body: { sessionId: 's1', phone: '+1 876 555 1234', message: 'What are your prices?' },
    });
    assert.equal(r.status, 200);
    assert.ok(r.data.reply);
  });

  test('booking flow: check_availability -> book_appointment -> confirmation', async () => {
    const r = await req(P, '/api/chat', {
      method: 'POST',
      body: { sessionId: 's1', phone: '+1 876 555 1234', message: 'Book a skin fade this Saturday' },
    });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.events[0].type, 'booking');
    const owner = await req(P, '/api/owner', await asOwner(P));
    assert.equal(owner.data.bookings.length, 1);
    assert.equal(owner.data.bookings[0].service, 'Skin fade');
    assert.match(owner.data.bookings[0].id, /^CB-[0-9A-F]{6}$/);
  });

  test('second booking for the same slot moves to the next free barber', async () => {
    await req(P, '/api/chat', { method: 'POST', body: { sessionId: 's2', message: 'Book a fade Saturday' } });
    const owner = await req(P, '/api/owner', await asOwner(P));
    assert.equal(owner.data.bookings.length, 2);
    const [a, b] = owner.data.bookings;
    assert.ok(a.time !== b.time || a.barber !== b.barber, 'double-booked the same barber');
  });

  test('lead capture and human handoff', async () => {
    const l = await req(P, '/api/chat', {
      method: 'POST',
      body: { sessionId: 's3', message: 'Do you do house calls for a wedding?' },
    });
    assert.equal(l.data.events[0].type, 'lead');
    const hand = await req(P, '/api/chat', {
      method: 'POST',
      body: { sessionId: 's3', message: 'I want a real person' },
    });
    assert.equal(hand.data.events[0].type, 'handoff');
    const owner = await req(P, '/api/owner', await asOwner(P));
    assert.equal(owner.data.leads.length, 1);
    assert.equal(owner.data.handoffs.length, 1);
  });

  test('conversation history is valid across turns (tool results paired)', () => {
    const agentCalls = h.mock.calls.filter((c) => c.body.system?.includes('Crown & Blade'));
    assert.ok(agentCalls.length > 0);
    for (const c of agentCalls) {
      const msgs = c.body.messages;
      assert.equal(msgs[0].role, 'user');
      for (let i = 1; i < msgs.length; i += 1) assert.notEqual(msgs[i].role, msgs[i - 1].role, 'roles must alternate');
    }
  });

  test('a chat carries on when the next message reaches another instance', async () => {
    const { port } = await h.startApp();
    const r = await req(port, '/api/chat', { method: 'POST', body: { sessionId: 's1', message: 'Thanks!' } });
    assert.equal(r.status, 200);
    const last = h.mock.lastCall().body;
    assert.ok(last.messages.length > 4, `history was lost: ${last.messages.length} messages`);
    assert.match(last.messages[0].content, /^\[[^\]]+shop time \d\d:\d\d\]\nWhat are your prices\?$/);
    assert.equal(typeof last.system, 'string');
    assert.ok(!/shop time \d/.test(last.system), 'system prompt must not change between turns');
    assert.equal((await req(port, '/api/owner', await asOwner(port))).data.bookings.length, 2);
  });

  test('validation errors', async () => {
    assert.equal((await req(P, '/api/chat', { method: 'POST', body: { message: 'hi' } })).status, 400);
    const long = await req(P, '/api/chat', { method: 'POST', body: { sessionId: 'x', message: 'a'.repeat(1001) } });
    assert.equal(long.status, 400);
  });

  test('reports bookings, leads and handoffs to the dashboard', async () => {
    const events = await h.dashboardEvents('whatsapp-receptionist', { min: 4 });
    assert.equal(events.filter((e) => e.type === 'booking').length, 2);
    assert.ok(events.some((e) => e.type === 'lead'));
    assert.ok(events.some((e) => e.type === 'handoff'));
  });

  test('owner view shows samples by default, upcoming only', async () => {
    const wa = await h.startApp({ SAMPLE_DATA: undefined });
    const o = (await req(wa.port, '/api/owner', await asOwner(wa.port))).data;
    assert.equal(o.bookings.filter((/** @type {Booking} */ b) => b.sample).length, 3);
    assert.ok(
      o.leads.some((/** @type {Lead} */ l) => l.sample) && o.handoffs.some((/** @type {Handoff} */ x) => x.sample),
    );
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Jamaica' }).format(new Date());
    assert.ok(o.bookings.every((/** @type {Booking} */ b) => b.date >= today));
    wa.child.kill();
    await h.admin.query("DELETE FROM aip_items WHERE app = 'receptionist' AND data @> '{\"sample\":true}'::jsonb");
  });

  test('ADMIN_KEY locks the owner view; the key goes in the X-Owner-Key header', async () => {
    const locked = await h.startApp({ ...{}, ADMIN_KEY: 'secret' });
    assert.equal((await req(locked.port, '/api/owner')).status, 401);
    assert.equal((await req(locked.port, '/api/owner?key=secret')).status, 401, 'a key in the address is not accepted');
    assert.equal((await req(locked.port, '/api/owner', { headers: { 'x-owner-key': 'wrong' } })).status, 401);
    assert.equal((await req(locked.port, '/api/owner', { headers: { 'x-owner-key': 'secret' } })).status, 200);
    locked.child.kill();
  });

  test('data survives a restart (saved in Postgres)', async () => {
    first.child.kill();
    const { port } = await h.startApp();
    assert.equal((await req(port, '/api/owner', await asOwner(port))).data.bookings.length, 2);
  });

  test('every Claude request used the configured model', () => {
    assert.ok(h.mock.calls.length > 3);
    assert.ok(h.mock.calls.every((c) => c.body.model === 'claude-sonnet-5-5'));
  });
});

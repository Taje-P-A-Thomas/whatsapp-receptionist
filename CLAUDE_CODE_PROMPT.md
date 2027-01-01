# Claude Code prompt: WhatsApp AI Receptionist

Paste everything below the line into Claude Code to rebuild this app from scratch, or open this folder in Claude Code and use it as the spec when you ask for changes.

---

Build a Node 20+ Express app: a WhatsApp-style AI receptionist for a barbershop ("Crown & Blade Barbershop", Kingston, Jamaica, prices in JMD).
- Frontend (plain HTML/CSS/JS in /public): a phone-style WhatsApp chat on the left (green header, chat bubbles, ticks, typing indicator, quick-reply chips) and an "owner view" on the right showing bookings, leads and handoffs, refreshed every few seconds.
- Backend: POST /api/chat runs a Claude tool-use loop (max 6 steps) with tools check_availability, book_appointment, cancel_appointment, list_my_bookings, capture_lead, handoff_to_human. Business data (hours, 3 barbers, 8 services with prices and durations, policies, FAQ) comes from business.json.
- Enforce booking rules in code: within opening hours, not in the past, a barber can't be double-booked, service duration respected. Booking ids look like CB-1A2B3C.
- Keep conversation history per sessionId (last 20 turns) and keep tool_use/tool_result pairs valid.
- Save data with lib/store.js (Postgres). Keep each chat in a saved session so any instance can answer the next message. Report events (chat, booking with value, cancellation, lead, handoff) with lib/dashboard.js.
- Use @anthropic-ai/sdk with ANTHROPIC_API_KEY and CLAUDE_MODEL (default claude-sonnet-5-5). Friendly error if the key is missing. Rate limit per IP. GET /health.
- Footer: "Designed and Developed by Tajé Pierre André Thomas · AI automation portfolio".

Project conventions:
- No frontend framework or build step. Static files are served from /public.
- Shared helpers live in lib/ (claude.js, store.js, ratelimit.js, dashboard.js) and the shared stylesheets in public/ (base.css, controls.css, visuals.css, status.css, footer-and-access.css). In the full portfolio they are copied from _shared/ by `npm run sync`, so edit them there.
- Deploys to Vercel as one Express function: server.js does `module.exports = app` and only calls app.listen when VERCEL isn't set. Static files live in public/ (served by Vercel's CDN). Data goes to Postgres (Neon) through lib/store.js and DATABASE_URL; no files are written at runtime.
- Write a smoke test that runs the app against a mock of the Claude Messages API (set ANTHROPIC_BASE_URL to the mock) so it can be tested with no API key.
- Keep demo data fictional. Never commit API keys.

# WhatsApp AI Receptionist

![CI](https://github.com/Taje-P-A-Thomas/whatsapp-receptionist/actions/workflows/ci.yml/badge.svg)

A 24/7 receptionist for Crown & Blade Barbershop in Kingston (fictional). Customers chat in a WhatsApp-style window; Claude answers questions, checks real availability, books and cancels appointments, captures leads for special requests, and hands off to a person when needed. The owner sees bookings, leads and handoffs update live beside the chat.

Part of Tajé Thomas's AI portfolio. Powered by Claude.

**Live demo:** https://taje-whatsapp-receptionist.vercel.app  
**Portfolio pillar:** AI & Software Systems  
**More of my work:** [all projects](https://github.com/Taje-P-A-Thomas?tab=repositories)

![Screenshot](docs/screenshot.jpg)

## How it works

- Claude runs an agent loop with six tools: `check_availability`, `book_appointment`, `cancel_appointment`, `list_my_bookings`, `capture_lead`, `handoff_to_human`.
- Opening hours, barbers, services and JMD prices live in `business.json`. Edit that file to re-skin the demo for any service business.
- The booking tools enforce the rules in code (opening hours, no double-booking a barber, no past dates), so Claude can't book an impossible slot.
- Bookings, leads and handoffs are saved in Postgres (Neon). Each chat is saved too, so a conversation carries on whichever Vercel instance answers next.

The demo uses a simulated WhatsApp chat in the browser. Connecting a real WhatsApp Business number is documented in [docs/WHATSAPP.md](docs/WHATSAPP.md).
- The owner view always opens on sample bookings, leads and hand-offs; Upcoming only lists appointments that haven't started yet (Kingston time), soonest first. Visitors' test records clear at midnight.

## Demo mode and shared interface

- **Works without a key.** `GET /api/ai-status` tells the page whether `ANTHROPIC_API_KEY` is set. Without it, the header shows "Demo mode", a short note explains that the AI steps are paused, and any AI button opens a friendly explanation instead of a bare error.
- **All 11 apps menu** in the header links every live demo in the portfolio.
- **Look and feel:** a slow-moving light in the hero, cards that fade in and light up under the pointer, phone-safe layouts, and a footer linking the other apps. The shared files are `public/ui.js` and the stylesheets `public/base.css`, `controls.css`, `visuals.css`, `status.css` and `footer-and-access.css`, loaded in that order.

## Quality pass (December 22, 2026)

Every page scores 99 to 100 in Google Lighthouse for performance, accessibility, best practices and SEO on phone and desktop. The font is self-hosted, each page has a description, share preview and its own icon, the app menu works by keyboard with a "Skip to the app" link, unknown addresses get a friendly 404 page, and `vercel.json` adds security headers.

## Run it locally

```bash
npm install
cp .env.example .env   # then add your ANTHROPIC_API_KEY
export $(grep -v '^#' .env | xargs)   # or set the variables another way
npm start
```

Open http://localhost:3001

## Settings

See `.env.example`. `ANTHROPIC_API_KEY` and `DATABASE_URL` are required.

## API

- `POST /api/chat` {sessionId, phone?, message}
- `POST /api/reset` {sessionId}
- `GET /api/business`
- `GET /api/owner` (needs the `X-Owner-Key` header when ADMIN_KEY is set; the page asks for the key once)
- `GET /health`

## Deploy

Import this repository into Vercel as a new project and leave **Root Directory** empty. Add `ANTHROPIC_API_KEY` (your Claude key) and `DATABASE_URL` (a Neon pooled connection string), then deploy. The app creates its own tables on the first visit. Optional: `CLAUDE_MODEL`, `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MIN`.

## Rebuild or extend it with Claude Code

`CLAUDE_CODE_PROMPT.md` has the prompt that describes this app, ready to paste into Claude Code.

## Built with

| | |
|---|---|
| **Languages** | JavaScript, HTML, CSS, SQL |
| **Tools** | Node.js 24, Express 5, Anthropic SDK (Claude API), Neon Postgres (pg), Vercel Functions, Claude tool use |
| **Architecture** | WhatsApp-style chat UI (HTML, CSS, JavaScript) → Express 5 API on Vercel Functions → Claude with six booking tools (check availability, book, cancel, list, capture lead, hand off) → Neon Postgres (bookings, leads, sessions) → live owner view and dashboard feed |

## Checks

- `npm run lint`, `npm run typecheck` and `npm run format:check`: ESLint, the JSDoc type check (TypeScript) and Prettier
- `npm test`: unit tests, plus the end-to-end smoke test when `TEST_DATABASE_URL` points at an empty Postgres database (CI runs it on Postgres 16)

## Licence

All rights reserved. Copyright (c) 2026 Tajé Pierre André Thomas. The code is published so people can read it; copying, modifying, distributing or using it needs his written permission. See [LICENSE](LICENSE).

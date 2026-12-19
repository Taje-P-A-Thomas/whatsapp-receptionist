# Connecting a real WhatsApp number (not built, documented only)

The demo runs in a WhatsApp-style chat in the browser, so anyone can try it without a phone number or a Meta account. When a client wants it on their real WhatsApp Business number, the same `runAgent` function in `server.js` does the work. Only the way messages arrive and leave changes.

## What the client needs

1. A Meta Business account and a WhatsApp Business Platform (Cloud API) app in Meta for Developers.
2. A phone number registered to the Cloud API (it can't also be used in the WhatsApp Business phone app).
3. A permanent access token for a system user, the phone number id, and an app secret.
4. Approved message templates for anything sent more than 24 hours after the customer's last message (for example appointment reminders). Meta charges per conversation for some message types, so check current pricing with the client before going live.

## Code changes

Add three settings: `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN` (any string you choose), and `WHATSAPP_APP_SECRET`.

Add two routes:

1. `GET /webhooks/whatsapp`: Meta's verification call. If `hub.mode` is `subscribe` and `hub.verify_token` equals `WHATSAPP_VERIFY_TOKEN`, reply with `hub.challenge`.
2. `POST /webhooks/whatsapp`: incoming messages.
   - Check the `X-Hub-Signature-256` header against an HMAC SHA-256 of the raw body with `WHATSAPP_APP_SECRET`. Reject anything that doesn't match.
   - Reply `200` straight away, then process (Meta retries slow webhooks). On Vercel, do the processing inside `runInBackground(...)` from `lib/store.js`, which keeps the function running after the reply.
   - For each text message in `entry[].changes[].value.messages[]`, use the sender's number (`from`) as both the `sessionId` and the `phone`, call `runAgent(session, text, phone)`, and send the reply.
   - Ignore duplicate message ids (Meta can deliver the same message twice).

Send a reply with:

```
POST https://graph.facebook.com/<API_VERSION>/<WHATSAPP_PHONE_NUMBER_ID>/messages
Authorization: Bearer <WHATSAPP_TOKEN>
{ "messaging_product": "whatsapp", "to": "<customer number>", "type": "text", "text": { "body": "<reply>" } }
```

Use the Graph API version that Meta's docs list as current when you build it.

WhatsApp uses `*bold*` and `_italic_` like the demo, so replies need no reformatting.

## Then

- In the Meta app, set the webhook URL to `https://<your Vercel domain>/webhooks/whatsapp`, subscribe to `messages`, and send a test message.
- Keep the owner view behind `ADMIN_KEY`, because it will show real customers' names and numbers.
- `handoff_to_human` should notify the owner for real (a WhatsApp template message to the owner, or an email).

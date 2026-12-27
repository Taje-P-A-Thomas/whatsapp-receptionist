// A tiny fake of the Anthropic Messages API (POST /v1/messages) for offline testing.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/tests and `npm run sync` copies it).
// It follows the request shape: forced tool calls get schema-shaped input, agent apps get a
// scripted tool-use flow, plain prompts get a short text answer. No API key or credits needed.
const http = require('http');

/**
 * A JSON schema as the mock reads it.
 * @typedef {{ type?: string, enum?: unknown[], anyOf?: SchemaNode[], items?: SchemaNode,
 *   properties?: { [key: string]: SchemaNode }, additionalProperties?: unknown }} SchemaNode
 */
/**
 * One content block of a request message, as sent over the wire.
 * @typedef {{ type: string, name?: string, text?: string, content?: string }} WireBlock
 */
/**
 * The JSON body of a POST /v1/messages request, as far as the mock reads it.
 * @typedef {{ model?: string, max_tokens?: number, system?: unknown,
 *   messages: { role: string, content: string | WireBlock[] }[],
 *   tools?: { name: string }[], tool_choice?: { type: string },
 *   output_config?: { format?: { type?: string, schema: SchemaNode } } }} WireBody
 */
/** @typedef {{ type: 'text', text: string } | { type: 'tool_use', id: string, name: string, input: unknown }} MockBlock */

let counter = 0;
/** @param {string} p */
const id = (p) => `${p}_mock_${(counter += 1)}`;
// Every request received. `body` is the request JSON as sent; the tests read whichever fields they
// check, so it is typed like JSON.parse's result.
/** @type {{ body: any, headers: import('http').IncomingHttpHeaders }[]} */
const calls = [];
// Tests can queue a function that tweaks the next structured answer: overrides.push((data, body) => ({...})).
/** @type {((data: { [key: string]: unknown }, body: WireBody) => object | null | undefined | void)[]} */
const overrides = [];

// Mirrors the API's schema rules for structured outputs, so a bad schema fails the tests.
/**
 * @param {SchemaNode | undefined} schema
 * @param {string} [at]
 */
function assertStrict(schema, at = 'schema') {
  if (!schema || typeof schema !== 'object') return;
  for (const k of ['minimum', 'maximum', 'minLength', 'maxLength', 'multipleOf'])
    if (k in schema) {
      throw Object.assign(new Error(`${at}: ${k} is not supported`), { status: 400 });
    }
  if (schema.type === 'object' && schema.additionalProperties !== false) {
    throw Object.assign(new Error(`${at}: objects need additionalProperties: false`), { status: 400 });
  }
  for (const [k, v] of Object.entries(schema.properties || {})) assertStrict(v, `${at}.${k}`);
  if (schema.items) assertStrict(schema.items, `${at}[]`);
  (schema.anyOf || []).forEach((v, i) => assertStrict(v, `${at}|${i}`));
}

/**
 * A made-up value that fits the schema.
 * @param {SchemaNode | undefined} schema
 * @param {string} [key]
 * @returns {unknown}
 */
function fake(schema, key = '') {
  if (!schema) return null;
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf) return fake(schema.anyOf[0], key);
  switch (schema.type) {
    case 'string':
      if (/date/i.test(key)) return '2026-12-19';
      if (/email/i.test(key)) return 'test@example.com';
      if (/reply/i.test(key))
        return 'I can see how frustrating this is. Mock reply. Your ticket number is IC-10482 if you need to follow up.';
      return `Mock ${key || 'text'}`;
    case 'number':
    case 'integer':
      return 25000;
    case 'boolean':
      return /consent/.test(key);
    case 'array':
      return [fake(schema.items, key.replace(/s$/, '')), fake(schema.items, key.replace(/s$/, ''))];
    case 'object':
      return Object.fromEntries(Object.entries(schema.properties || {}).map(([k, v]) => [k, fake(v, k)]));
    default:
      return null;
  }
}

/**
 * @param {MockBlock[]} content
 * @param {string} stopReason
 */
function message(content, stopReason) {
  return {
    id: id('msg'),
    type: 'message',
    role: 'assistant',
    model: 'mock',
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  };
}
/** @param {string} t */
const text = (t) => message([{ type: 'text', text: t }], 'end_turn');
/**
 * @param {string} name
 * @param {unknown} input
 */
const toolUse = (name, input) =>
  message(
    [
      { type: 'text', text: 'One sec.' },
      { type: 'tool_use', id: id('toolu'), name, input },
    ],
    'tool_use',
  );

function nextSaturday() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7 || 7));
  return d.toISOString().slice(0, 10);
}

/** @param {WireBody} body */
function respond(body) {
  // 1) Structured output (output_config.format json_schema): reply with schema-shaped JSON text.
  if (body.output_config?.format?.type === 'json_schema') {
    const { schema } = body.output_config.format;
    assertStrict(schema);
    // The top of a structured-output schema is always an object.
    const data = /** @type {{ [key: string]: unknown }} */ (fake(schema));
    const props = schema.properties || {};
    if (props.kb_articles) data.kb_articles = ['KB-03', 'KB-99'];
    if (props.pieces) {
      const first = /** @type {object[]} */ (data.pieces)[0];
      data.pieces = [
        { ...first, platform: 'instagram' },
        { ...first, platform: 'x', body: 'x'.repeat(300) },
      ];
    }
    const override = overrides.shift();
    if (override) Object.assign(data, override(data, body) || {});
    return message([{ type: 'text', text: JSON.stringify(data) }], 'end_turn');
  }
  // A forced tool_choice is rejected by current models (Sonnet 5.5 / Opus 5.5), so reject it here too.
  if (body.tool_choice && ['tool', 'any'].includes(body.tool_choice.type)) {
    throw Object.assign(new Error('tool_choice forcing tool use is not supported on this model'), { status: 400 });
  }
  const names = (body.tools || []).map((t) => t.name);
  const last = body.messages[body.messages.length - 1];

  // 2) Agent apps: continue after a tool result.
  if (names.length && Array.isArray(last.content) && last.content[0]?.type === 'tool_result') {
    const prev = body.messages[body.messages.length - 2];
    // The message before a tool result is Claude's turn with the tool call in it.
    const used = /** @type {WireBlock} */ (
      /** @type {WireBlock[]} */ (prev.content).find((b) => b.type === 'tool_use')
    );
    const result = JSON.parse(String(last.content[0].content));
    if (used.name === 'check_availability' && result.slots?.length) {
      const service = (String(body.system).match(/"id": "([^"]+)"/) || [])[1] || 'fade';
      return toolUse('book_appointment', {
        customer_name: 'Test Customer',
        service_id: service,
        date: result.date,
        time: result.slots[0].time,
      });
    }
    return text(`Mock reply after ${used.name}: ${JSON.stringify(result).slice(0, 120)}`);
  }

  // 3) Agent apps: first turn, decide by keywords.
  if (names.length && typeof last.content === 'string') {
    const msg = last.content.toLowerCase();
    if (names.includes('check_availability')) {
      const service = (String(body.system).match(/"id": "([^"]+)"/) || [])[1] || 'fade';
      if (names.includes('end_call') && /bye|that's all/.test(msg)) return toolUse('end_call', {});
      if (names.includes('take_message') && /couples|person|manager/.test(msg))
        return toolUse('take_message', {
          name: 'Test Caller',
          reason: 'Couples massage for an anniversary',
          urgency: 'normal',
        });
      if (/book/.test(msg)) return toolUse('check_availability', { date: nextSaturday(), service_id: service });
      if (/person|human/.test(msg))
        return toolUse('handoff_to_human', {
          reason: 'Customer asked for a person',
          summary: 'Wants to talk to staff',
          urgency: 'normal',
        });
      if (/wedding|house call/.test(msg))
        return toolUse('capture_lead', { name: 'Test', interest: 'Wedding house call', details: 'June, 6 groomsmen' });
      if (/my bookings/.test(msg)) return toolUse('list_my_bookings', {});
    }
    if (names.includes('save_lead')) {
      if (/bill/.test(msg)) return toolUse('estimate_savings', { monthly_bill_jmd: 30000 });
      if (/my name is/.test(msg))
        return toolUse('save_lead', {
          name: 'Test Lead',
          phone: '876-555-0123',
          parish: 'St Andrew',
          property_type: 'home',
          owns_property: true,
          monthly_bill_jmd: 45000,
          timeline: 'asap',
          interest: 'solar + battery backup',
          consent_to_contact: true,
        });
      if (/no consent/.test(msg))
        return toolUse('save_lead', { name: 'Nope', phone: '876-555-0000', consent_to_contact: false });
    }
    return text('Hi! *Mock* answer from the fake Claude API.');
  }

  // 4) Plain prompts (docs answers, rewrites, summaries).
  return text('Rent is due on the 1st [1], with a late fee after the 5th [2].');
}

// Pass port 0 to get a free port; read it back with server.address().port.
/**
 * @param {number} [port]
 * @returns {Promise<import('http').Server>}
 */
function start(port = 4010) {
  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !String(req.url).startsWith('/v1/messages')) {
      res.writeHead(404);
      return res.end();
    }
    let raw = '';
    req.on('data', (c) => {
      raw += c;
    });
    req.on('end', () => {
      try {
        /** @type {WireBody} */
        const body = JSON.parse(raw);
        calls.push({ body, headers: req.headers });
        if (!req.headers['x-api-key'] && !/^Bearer \S+/.test(req.headers.authorization || '')) {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'no key' } }));
        }
        if (!body.model || !body.max_tokens || !Array.isArray(body.messages) || body.messages[0]?.role !== 'user') {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(
            JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'bad request shape' } }),
          );
        }
        let out;
        try {
          out = respond(body);
        } catch (caught) {
          const e = /** @type {HttpError} */ (caught);
          if (e.status !== 400) throw e;
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(
            JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: e.message } }),
          );
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out));
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
      }
    });
  });
  return new Promise((r) => server.listen(port, '127.0.0.1', () => r(server)));
}

/** The newest request the fake API received (throws when it has had none yet). */
function lastCall() {
  const call = calls[calls.length - 1];
  if (!call) throw new Error('the fake Claude API has not received a request yet');
  return call;
}

module.exports = { start, calls, overrides, fake, assertStrict, lastCall };
if (require.main === module)
  start(Number(process.env.PORT) || 4010).then(() => console.log('Mock Anthropic API on http://127.0.0.1:4010'));

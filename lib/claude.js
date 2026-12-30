// Shared Claude helpers. Reads ANTHROPIC_API_KEY (and optional ANTHROPIC_BASE_URL) from the environment.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/lib and `npm run sync` copies it).
// The package's CommonJS export is the client class itself; its type file only names it as `default`.
const Anthropic = /** @type {typeof import('@anthropic-ai/sdk').default} */ (
  /** @type {unknown} */ (require('@anthropic-ai/sdk'))
);

const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
/** @type {ClaudeClient | undefined} */
let client;
let warned = false;

// Sample mode: when no API key is set, an app can register a demo responder (its demo.js) with
// useDemo(). getClient() then hands back a small stand-in for the SDK client whose
// messages.create() answers with pre-written, app-specific sample results in the same shape the
// real API returns, so every screen keeps working. A real key always wins over sample mode.
/** @type {SampleResponder | null} */
let demo = null;
/** @param {SampleResponder} responder */
function useDemo(responder) {
  demo = responder;
}
function isLive() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}
function aiStatus() {
  return { ai: isLive(), demo: !isLive() && Boolean(demo) };
}

let demoCounter = 0;
/**
 * Turn sample mode's answer into a reply shaped like the real API's.
 * @param {SampleOutput} out
 * @param {ClaudeRequest} _body
 * @returns {ClaudeReply}
 */
function demoMessage(out, _body) {
  /** @param {string} p */
  const id = (p) => `${p}_sample_${Date.now().toString(36)}${(demoCounter += 1)}`;
  /** @type {ClaudeReplyBlock[]} */
  const content = [];
  let stop = 'end_turn';
  if (out && typeof out === 'object' && 'json' in out) content.push({ type: 'text', text: JSON.stringify(out.json) });
  else if (out && typeof out === 'object' && 'tool' in out && out.tool) {
    if (out.text) content.push({ type: 'text', text: out.text });
    content.push({ type: 'tool_use', id: id('toolu'), name: out.tool.name, input: out.tool.input || {} });
    stop = 'tool_use';
  } else
    content.push({
      type: 'text',
      text: String((out && typeof out === 'object' && 'text' in out ? out.text : undefined) ?? out ?? ''),
    });
  return {
    id: id('msg'),
    type: 'message',
    role: 'assistant',
    model: 'sample-mode',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0 },
    _sample: true,
  };
}
/** @type {ClaudeClient} */
const demoClient = {
  messages: {
    async create(body) {
      // A short pause so the interface shows its "thinking" state, as it would with the real API.
      await new Promise((r) => setTimeout(r, 500 + Math.floor(Math.random() * 500)));
      // getClient() only hands out this stand-in once an app has registered its sample mode.
      const responder = /** @type {SampleResponder} */ (demo);
      return demoMessage(await responder.respond(body), body);
    },
  },
};

/** @returns {ClaudeClient} */
function getClient() {
  if (!process.env.ANTHROPIC_API_KEY && demo) return demoClient;
  if (!process.env.ANTHROPIC_API_KEY) {
    if (!warned) {
      warned = true;
      console.warn(
        '[claude] ANTHROPIC_API_KEY is not set. Add it in Vercel → Settings → Environment Variables, then redeploy.',
      );
    }
    throw Object.assign(
      new Error('AI steps are paused on this demo: it is running without a Claude API key right now.'),
      { status: 503, code: 'ai_paused' },
    );
  }
  if (!client) client = new Anthropic({ maxRetries: 2, timeout: 60_000 });
  return client;
}

/**
 * Join all text blocks of a Claude response.
 * @param {{ content: ClaudeReplyBlock[] }} message
 */
function textOf(message) {
  return message.content
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('\n')
    .trim();
}

// Keywords that structured outputs do not accept. They are removed from the schema sent to the
// API and kept as a hint in the description, so Claude still sees the intent.
const UNSUPPORTED = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
  'pattern',
];

/**
 * Make a JSON schema acceptable to structured outputs: closed objects, no numeric/length limits.
 * @overload
 * @param {JsonSchema} schema
 * @returns {JsonSchema}
 */
/**
 * @overload
 * @param {unknown} schema
 * @returns {unknown}
 */
/**
 * @param {unknown} schema
 * @returns {unknown}
 */
function strictSchema(schema) {
  if (Array.isArray(schema)) return schema.map((s) => strictSchema(s));
  if (!schema || typeof schema !== 'object') return schema;
  /** @type {JsonSchema} */
  const out = {};
  /** @type {string[]} */
  const hints = [];
  for (const [k, v] of Object.entries(schema)) {
    if (UNSUPPORTED.includes(k)) {
      hints.push(`${k} ${v}`);
      continue;
    }
    if (k === 'properties')
      out.properties = Object.fromEntries(
        Object.entries(v).map(([name, sub]) => [name, strictSchema(/** @type {unknown} */ (sub))]),
      );
    else if (k === 'items' || k === 'anyOf' || k === 'allOf' || k === '$defs' || k === 'definitions')
      out[k] =
        k.endsWith('defs') || k === 'definitions'
          ? Object.fromEntries(Object.entries(v).map(([n, sub]) => [n, strictSchema(/** @type {unknown} */ (sub))]))
          : strictSchema(/** @type {unknown} */ (v));
    else out[k] = v;
  }
  if (out.type === 'object' || out.properties) out.additionalProperties = false;
  if (hints.length) out.description = `${out.description ? `${out.description} ` : ''}(${hints.join(', ')})`;
  return out;
}

/**
 * Ask Claude for JSON that matches tool.input_schema, using structured outputs
 * (output_config.format). Current models reject a forced tool_choice, so no tool call is used.
 * Returns { data, usage }; `data` is the parsed JSON (shape set by tool.input_schema).
 * @param {{ system?: string, messages: ClaudeMessageParam[], tool: StructuredTool, maxTokens?: number }} args
 * @returns {Promise<{ data: unknown, usage: ClaudeReply['usage'] }>}
 */
async function structured({ system, messages, tool, maxTokens = 2048 }) {
  const fullSystem = [system, tool.description && `Return your answer as JSON for "${tool.name}": ${tool.description}`]
    .filter(Boolean)
    .join('\n\n');
  const resp = await getClient().messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system: fullSystem,
    messages,
    output_config: { format: { type: 'json_schema', schema: strictSchema(tool.input_schema) } },
  });
  /** @param {string} msg */
  const fail = (msg) => Object.assign(new Error(msg), { status: 502 });
  if (resp.stop_reason === 'refusal') throw fail('The AI declined to answer this one. Try different wording.');
  if (resp.stop_reason === 'max_tokens') throw fail('The answer was too long and got cut off. Try a shorter input.');
  try {
    return { data: JSON.parse(textOf(resp)), usage: resp.usage };
  } catch {
    throw fail('The AI did not return a structured result. Please try again.');
  }
}

/**
 * Express error handler that turns SDK / app errors into tidy JSON.
 * @param {HttpError} err
 * @param {unknown} req  the Express request (not read)
 * @param {{ status(code: number): { json(body: unknown): unknown } }} res  the Express response
 * @param {unknown} _next
 */
function errorHandler(err, req, res, _next) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(err);
  let message = err.message || 'Something went wrong.';
  // Errors this app wrote for the visitor (e.g. a wrong password) are answered as they are.
  if (err.expose) return res.status(status).json({ error: message, ...(err.code ? { code: err.code } : {}) });
  if (err.status === 401) message = 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.';
  if (err.status === 429 && err.name !== 'RateLimit')
    message = 'The AI is busy right now (rate limit). Try again in a moment.';
  if (err.status === 529) message = 'The AI is overloaded right now. Try again in a moment.';
  if (err.type === 'entity.parse.failed') message = 'Invalid JSON in request body.';
  res.status(status).json({ error: message });
}

/**
 * One agent turn for a chat that keeps its history. Claude ties each thinking block to the
 * conversation it was written in; a chat saved before that rule (or before a fix to the
 * system prompt) can be rejected. In that case, drop the old thinking blocks once and retry,
 * so the customer still gets an answer. Text and tool calls stay as they were.
 * @param {ClaudeRequest} params
 * @returns {Promise<ClaudeReply>}
 */
async function createTurn(params) {
  try {
    return await getClient().messages.create(params);
  } catch (caught) {
    const err = /** @type {HttpError} */ (caught);
    const msg = String(err?.error?.error?.message || err?.message || '');
    if (err?.status !== 400 || !/thinking/i.test(msg) || !/signature|bound|prefix/i.test(msg)) throw err;
    for (const m of params.messages) {
      if (m.role === 'assistant' && Array.isArray(m.content)) {
        m.content = m.content.filter((b) => b.type !== 'thinking' && b.type !== 'redacted_thinking');
      }
    }
    return getClient().messages.create(params);
  }
}

module.exports = {
  MODEL,
  getClient,
  createTurn,
  textOf,
  structured,
  strictSchema,
  errorHandler,
  useDemo,
  isLive,
  aiStatus,
};

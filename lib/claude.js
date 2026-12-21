// Shared Claude helpers. Reads ANTHROPIC_API_KEY (and optional ANTHROPIC_BASE_URL) from the environment.
// Source of truth lives in _shared/lib. Run `npm run sync` at the project root to copy it into every app.
const Anthropic = require('@anthropic-ai/sdk');

const MODEL = process.env.CLAUDE_MODEL || 'claude-sonnet-5-5';
let client;
let warned = false;

function getClient() {
  if (!process.env.ANTHROPIC_API_KEY) {
    if (!warned) { warned = true; console.warn('[claude] ANTHROPIC_API_KEY is not set. Add it in Vercel → Settings → Environment Variables, then redeploy.'); }
    const err = new Error('AI steps are paused on this demo: it is running without a Claude API key right now.');
    err.status = 503;
    err.code = 'ai_paused';
    throw err;
  }
  if (!client) client = new Anthropic({ maxRetries: 2, timeout: 60_000 });
  return client;
}

/** Join all text blocks of a Claude response. */
function textOf(message) {
  return message.content
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

// Keywords that structured outputs do not accept. They are removed from the schema sent to the
// API and kept as a hint in the description, so Claude still sees the intent.
const UNSUPPORTED = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems', 'pattern'];

/** Make a JSON schema acceptable to structured outputs: closed objects, no numeric/length limits. */
function strictSchema(schema) {
  if (Array.isArray(schema)) return schema.map(strictSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  const hints = [];
  for (const [k, v] of Object.entries(schema)) {
    if (UNSUPPORTED.includes(k)) { hints.push(`${k} ${v}`); continue; }
    if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([name, sub]) => [name, strictSchema(sub)]));
    else if (k === 'items' || k === 'anyOf' || k === 'allOf' || k === '$defs' || k === 'definitions') out[k] = k.endsWith('defs') || k === 'definitions' ? Object.fromEntries(Object.entries(v).map(([n, sub]) => [n, strictSchema(sub)])) : strictSchema(v);
    else out[k] = v;
  }
  if (out.type === 'object' || out.properties) out.additionalProperties = false;
  if (hints.length) out.description = `${out.description ? `${out.description} ` : ''}(${hints.join(', ')})`;
  return out;
}

/**
 * Ask Claude for JSON that matches tool.input_schema, using structured outputs
 * (output_config.format). Current models reject a forced tool_choice, so no tool call is used.
 * Returns { data, usage }.
 */
async function structured({ system, messages, tool, maxTokens = 2048 }) {
  const fullSystem = [system, tool.description && `Return your answer as JSON for "${tool.name}": ${tool.description}`].filter(Boolean).join('\n\n');
  const resp = await getClient().messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    system: fullSystem,
    messages,
    output_config: { format: { type: 'json_schema', schema: strictSchema(tool.input_schema) } },
  });
  const fail = (msg) => { const err = new Error(msg); err.status = 502; return err; };
  if (resp.stop_reason === 'refusal') throw fail('The AI declined to answer this one. Try different wording.');
  if (resp.stop_reason === 'max_tokens') throw fail('The answer was too long and got cut off. Try a shorter input.');
  try {
    return { data: JSON.parse(textOf(resp)), usage: resp.usage };
  } catch {
    throw fail('The AI did not return a structured result. Please try again.');
  }
}

/** Express error handler that turns SDK / app errors into tidy JSON. */
function errorHandler(err, req, res, _next) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500) console.error(err);
  let message = err.message || 'Something went wrong.';
  if (err.status === 401) message = 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.';
  if (err.status === 429 && err.name !== 'RateLimit') message = 'The AI is busy right now (rate limit). Try again in a moment.';
  if (err.status === 529) message = 'The AI is overloaded right now. Try again in a moment.';
  if (err.type === 'entity.parse.failed') message = 'Invalid JSON in request body.';
  res.status(status).json({ error: message });
}

module.exports = { MODEL, getClient, textOf, structured, strictSchema, errorHandler };

// Fast unit tests for the shared Claude helpers in lib/claude.js (no network, no database).
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/tests and `npm run sync` copies it).
const { test } = require('node:test');
const assert = require('node:assert/strict');

delete process.env.ANTHROPIC_API_KEY;
const claude = require('../lib/claude');
const { assertStrict } = require('./mock-anthropic');

test('strictSchema closes every object and moves unsupported limits into the description', () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', maxLength: 80 },
      stars: { type: 'integer', minimum: 1, maximum: 5, description: 'Rating' },
      tags: { type: 'array', maxItems: 3, items: { type: 'object', properties: { label: { type: 'string' } } } },
    },
    required: ['name'],
  };
  /** @typedef {{ minimum?: number, description: string, items: { additionalProperties?: unknown } }} PropOut */
  const out =
    /** @type {{ additionalProperties?: unknown, required?: unknown, properties: { [k: string]: PropOut } }} */ (
      claude.strictSchema(schema)
    );
  assert.doesNotThrow(() => assertStrict(out));
  assert.equal(out.additionalProperties, false);
  assert.equal(out.properties.tags.items.additionalProperties, false);
  assert.equal(out.properties.stars.minimum, undefined);
  assert.match(out.properties.stars.description, /^Rating \(minimum 1, maximum 5\)$/);
  assert.deepEqual(out.required, ['name']);
  assert.equal(schema.properties.stars.minimum, 1, 'the original schema is left as it was');
});

test('textOf joins text blocks and skips tool calls', () => {
  /** @type {{ content: ClaudeReplyBlock[] }} */
  const msg = {
    content: [
      { type: 'text', text: 'Hello' },
      { type: 'tool_use', id: 't1', name: 'x', input: {} },
      { type: 'text', text: 'there ' },
    ],
  };
  assert.equal(claude.textOf(msg), 'Hello\nthere');
});

test('without a key and without sample mode, AI steps report ai_paused (503)', () => {
  assert.deepEqual(claude.aiStatus(), { ai: false, demo: false });
  assert.throws(
    () => claude.getClient(),
    (/** @type {HttpError} */ e) => e.status === 503 && e.code === 'ai_paused',
  );
});

test('sample mode answers in the API shape when no key is set', async () => {
  claude.useDemo({ respond: async () => ({ json: { ok: true } }) });
  assert.deepEqual(claude.aiStatus(), { ai: false, demo: true });
  const out = await claude
    .getClient()
    .messages.create({ model: 'sample-mode', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(out.type, 'message');
  assert.equal(out._sample, true);
  assert.deepEqual(JSON.parse(claude.textOf(out)), { ok: true });
});

test('errorHandler turns errors into tidy JSON with friendly messages', () => {
  /** @param {HttpError} err */
  const run = (err) => {
    const res = {
      code: 0,
      body: /** @type {{ error: string } | null} */ (null),
      /** @param {number} c */
      status(c) {
        this.code = c;
        return this;
      },
      /** @param {unknown} b */
      json(b) {
        this.body = /** @type {{ error: string }} */ (b);
        return this;
      },
    };
    const quiet = console.error;
    console.error = () => {};
    try {
      claude.errorHandler(err, {}, res, () => {});
    } finally {
      console.error = quiet;
    }
    return res;
  };
  assert.deepEqual(run(Object.assign(new Error('x'), { status: 401 })).body, {
    error: 'The Anthropic API key was rejected. Check ANTHROPIC_API_KEY.',
  });
  assert.equal(run(Object.assign(new Error('Too big'), { status: 413 })).code, 413);
  assert.equal(run(new Error('boom')).code, 500);
  assert.equal(
    run(Object.assign(new Error('bad'), { status: 400, type: 'entity.parse.failed' })).body?.error,
    'Invalid JSON in request body.',
  );
});

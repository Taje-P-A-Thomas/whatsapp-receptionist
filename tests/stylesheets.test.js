// Checks that every page loads the shared stylesheets in the right order, ahead of the app's own style.css.
// The shared design system is split into five files by area; together they hold the same rules in the same
// order as the single base.css they replaced, so the order of the <link> tags matters.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio (in the grouped portfolio repo it lives
// in _shared/tests and `npm run sync` copies it).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = path.join(__dirname, '..');
const SHARED = ['base.css', 'controls.css', 'visuals.css', 'status.css', 'footer-and-access.css'];

/** @param {string} html */
const stylesheets = (html) => [...html.matchAll(/<link rel="stylesheet" href="\/?([^"]+)"/g)].map((m) => m[1]);

test('each shared stylesheet is in public/ and none is empty', () => {
  for (const name of SHARED) {
    const css = fs.readFileSync(path.join(app, 'public', name), 'utf8');
    assert.ok(/\{[^}]*\}/.test(css), `${name} holds rules`);
  }
});

test('every page links the shared stylesheets in order, before style.css', () => {
  const pages = fs.readdirSync(path.join(app, 'public')).filter((f) => f.endsWith('.html'));
  assert.ok(pages.length > 0);
  for (const page of pages) {
    const links = stylesheets(fs.readFileSync(path.join(app, 'public', page), 'utf8'));
    assert.deepEqual(links.slice(0, SHARED.length), SHARED, page);
    const own = links.indexOf('style.css');
    if (own !== -1) assert.equal(own, SHARED.length, `${page}: style.css comes right after the shared files`);
  }
});

test('the not-found page links the shared stylesheets in order too', () => {
  const src = fs.readFileSync(path.join(app, 'lib', 'pages.js'), 'utf8');
  assert.deepEqual(stylesheets(src), SHARED);
});

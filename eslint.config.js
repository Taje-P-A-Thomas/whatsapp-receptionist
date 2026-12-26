// ESLint flat config for this app. Source of truth lives in _shared/app-config;
// run `npm run sync` at the project root to copy it into every app.
const js = require('@eslint/js');
const globals = require('globals');

module.exports = [
  { ignores: ['node_modules/', '.vercel/', 'sample/', 'demo-site/'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'commonjs', globals: { ...globals.node } },
  },
  {
    // Browser scripts loaded with plain <script src> tags.
    files: ['public/**/*.js'],
    // window.status is a legacy browser global; the dashboard script keeps its own `status` variable.
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, status: 'off' } },
    rules: {
      // Top-level `let status`, `let history`, `function open()` in these scripts deliberately use
      // names that also exist on window; that is valid and works in every browser.
      'no-redeclare': ['error', { builtinGlobals: false }],
    },
  },
  {
    rules: {
      // Unused names are reported as warnings; a leading underscore marks one as intentionally unused.
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Empty catch blocks are used on purpose for best-effort steps (optional modules, retries).
      'no-empty': ['error', { allowEmptyCatch: true }],
      // A byte-order mark inside CSV strings and patterns is intentional (Excel reads UTF-8 that way).
      'no-irregular-whitespace': ['error', { skipStrings: true, skipTemplates: true, skipRegExps: true }],
      // Style only: extra escapes in regexes (e.g. [\w.\-]) match the same text; left as written.
      'no-useless-escape': 'off',
      // Style only: flags `let x = []; try { x = ... } catch { ... }` defaults; left as written.
      'no-useless-assignment': 'off',
    },
  },
];

// Helpers for this app's end-to-end smoke test: a fake Claude API, a stand-in for the
// dashboard's event endpoint, and real app instances started against a Postgres test database.
// This file is shared by all eleven apps in Tajé Thomas's AI portfolio, so a fix here belongs in
// every copy (in the grouped portfolio repo it lives in _shared/tests and `npm run sync` copies it).
//
// The smoke test needs an empty Postgres database it may wipe (its aip_* tables are dropped first):
//   TEST_DATABASE_URL=postgres://user:pass@localhost:5432/aip_test npm test
// Without TEST_DATABASE_URL the smoke test is skipped and only the unit tests run.
const { spawn, execFileSync } = require('node:child_process');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const pg = require('pg');
const mock = require('./mock-anthropic');

const APP_DIR = path.join(__dirname, '..');
const DB_URL = process.env.TEST_DATABASE_URL || '';
const KEY = 'test-dashboard-key';
const SKIP = DB_URL ? false : 'TEST_DATABASE_URL is not set (needs an empty Postgres database)';

/**
 * @param {number} port
 * @param {string} [p]
 */
const url = (port, p = '') => `http://127.0.0.1:${port}${p}`;
/** @param {number} ms @returns {Promise<void>} */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @returns {Promise<number>} a TCP port that is free right now */
function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {import('node:net').AddressInfo} */ (srv.address());
      srv.close(() => resolve(port));
    });
  });
}

/**
 * One HTTP request to a running app. JSON bodies are sent as JSON; `form` sends FormData as is.
 * @param {number} port
 * @param {string} p  path, e.g. '/api/chat'
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string>, form?: FormData }} [options]
 * `data` is the parsed JSON (typed like JSON.parse's result, so each test reads the fields it checks)
 * or the text of a non-JSON answer.
 * @returns {Promise<{ status: number, data: any, headers: Headers }>}
 */
async function req(port, p, { method = 'GET', body, headers = {}, form } = {}) {
  /** @type {{ method: string, headers: Record<string, string>, body?: string | FormData }} */
  const opts = { method, headers: { ...headers } };
  if (form) opts.body = form;
  else if (body !== undefined) {
    opts.body = JSON.stringify(body);
    opts.headers['content-type'] = 'application/json';
  }
  const r = await fetch(url(port, p), opts);
  const type = r.headers.get('content-type') || '';
  const data = type.includes('json') ? await r.json() : await r.text();
  return { status: r.status, data, headers: r.headers };
}

// Loads server.js the way Vercel does (VERCEL set) and checks it exports the Express app without listening.
function exportsVercelApp() {
  const code =
    "const a = require('./server.js'); process.stdout.write(typeof a.handle === 'function' && typeof a.listen === 'function' ? 'app' : 'no'); setTimeout(() => process.exit(0), 300);";
  return execFileSync(process.execPath, ['-e', code], {
    cwd: APP_DIR,
    env: { PATH: process.env.PATH, VERCEL: '1' },
    timeout: 15000,
  }).toString();
}

// Stand-in for the dashboard's POST /api/events, for apps that report over HTTP (DASHBOARD_URL).
/** @returns {Promise<{ server: import('node:http').Server, events: { app: string, type: string }[] }>} */
function startDashboardStub() {
  /** @type {{ app: string, type: string }[]} */
  const events = [];
  const server = http.createServer((request, res) => {
    if (request.method !== 'POST' || request.url !== '/api/events') {
      res.writeHead(404);
      return res.end();
    }
    let raw = '';
    request.on('data', (c) => {
      raw += c;
    });
    request.on('end', () => {
      if (request.headers['x-api-key'] !== KEY) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end('{"error":"bad key"}');
      }
      try {
        events.push(JSON.parse(raw));
        res.writeHead(201, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, events })));
}

/**
 * Sets up one test run: empty tables, the fake Claude API and (optionally) the dashboard stub.
 * Returns startApp(extraEnv) to run instances of this app, all sharing one database like several
 * Vercel instances would, and stop() to shut everything down.
 * @param {{ dashboard?: boolean }} [opts]
 */
async function setup({ dashboard = false } = {}) {
  const admin = new pg.Client({ connectionString: DB_URL });
  await admin.connect();
  await admin.query(
    'DROP TABLE IF EXISTS aip_items, aip_sessions, aip_hits, aip_auth_sessions, aip_users; DROP SEQUENCE IF EXISTS aip_seq;',
  );
  const mockServer = await mock.start(0);
  /** @param {import('node:http').Server} s */
  const portOf = (s) => /** @type {import('node:net').AddressInfo} */ (s.address()).port;
  const mockPort = portOf(mockServer);
  const stub = dashboard ? await startDashboardStub() : null;
  /** @type {import('node:child_process').ChildProcess[]} */
  const children = [];

  /**
   * Start one instance of this app (more than one share the database, like Vercel instances).
   * @param {Record<string, string | undefined>} [extraEnv]
   */
  async function startApp(extraEnv = {}) {
    const port = await freePort();
    /** @type {Record<string, string | undefined>} */
    const env = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      PORT: String(port),
      ANTHROPIC_API_KEY: 'sk-test',
      ANTHROPIC_BASE_URL: url(mockPort),
      DATABASE_URL: DB_URL,
      DASHBOARD_URL: stub ? url(portOf(stub.server)) : undefined,
      DASHBOARD_KEY: KEY,
      RATE_LIMIT_MAX: '1000',
      SAMPLE_DATA: '0',
      OWNER_EMAILS: 'owner@smoke.example',
      ...extraEnv,
    };
    for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
    /** @type {import('node:child_process').ChildProcess & { log: string, port: number }} */
    const child = Object.assign(
      spawn(process.execPath, ['server.js'], { cwd: APP_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] }),
      { log: '', port: 0 },
    );
    child.log = '';
    child.port = port;
    // stdio is ['ignore', 'pipe', 'pipe'], so both output streams exist.
    /** @type {import('node:stream').Readable} */ (child.stdout).on('data', (d) => {
      child.log += d;
    });
    /** @type {import('node:stream').Readable} */ (child.stderr).on('data', (d) => {
      child.log += d;
    });
    children.push(child);
    for (let i = 0; i < 100; i += 1) {
      try {
        const r = await fetch(url(port, '/health'));
        if (r.ok) return { port, child };
      } catch {
        /* not up yet */
      }
      if (child.exitCode !== null) break;
      await sleep(100);
    }
    throw new Error(`app on ${port} did not start:\n${child.log}`);
  }

  async function stop() {
    for (const c of children) c.kill();
    await new Promise((r) => mockServer.close(r));
    if (stub) await new Promise((r) => stub.server.close(r));
    await admin.end();
  }

  // Waits for fire-and-forget dashboard reports from this app to land (HTTP stub or database).
  /**
   * @param {string} app
   * @param {{ min?: number, timeout?: number }} [opts]
   * @returns {Promise<{ app: string, type: string }[]>}
   */
  async function dashboardEvents(app, { min = 1, timeout = 3000 } = {}) {
    const started = Date.now();
    /** @type {{ app: string, type: string }[]} */
    let found = [];
    while (Date.now() - started < timeout) {
      if (stub) found = stub.events.filter((e) => e.app === app);
      else {
        /** @type {import('pg').QueryResult<{ data: { app: string, type: string } }>} */
        const { rows } = await admin.query(
          "SELECT data FROM aip_items WHERE app = 'dashboard' AND coll = 'events' AND data->>'app' = $1",
          [app],
        );
        found = rows.map((r) => r.data);
      }
      if (found.length >= min) return found;
      await sleep(100);
    }
    return found;
  }

  return { admin, mock, mockPort, startApp, stop, dashboardEvents, stubEvents: stub ? stub.events : null };
}

module.exports = { APP_DIR, DB_URL, KEY, SKIP, url, sleep, freePort, req, exportsVercelApp, setup };

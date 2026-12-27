// Per-visitor rate limit so a public demo can't burn through your API credits.
// Counts live in Postgres (table aip_hits), so the limit holds across every Vercel instance.
// Tune with RATE_LIMIT_MAX (requests) per RATE_LIMIT_WINDOW_MIN (minutes). If the database can't be
// reached the request is let through rather than blocked.
const { query, hasDatabase } = require('./store');

/**
 * @param {{ windowMs?: number, max?: number }} [opts]
 * @returns {(req: ApiRequest, res: ApiResponse, next: ApiNext) => Promise<unknown>}
 */
function rateLimit({
  windowMs = Number(process.env.RATE_LIMIT_WINDOW_MIN || 10) * 60 * 1000,
  max = Number(process.env.RATE_LIMIT_MAX || 40),
} = {}) {
  return async (req, res, next) => {
    if (!hasDatabase()) return next();
    const route = `${req.baseUrl || ''}${req.route?.path || req.path}`;
    const key = `${req.hostname}|${req.method} ${route}|${req.ip}`;
    try {
      /** @type {import('pg').QueryResult<{ count: number }>} */
      const { rows } = await query(
        `INSERT INTO aip_hits (key, window_start, count) VALUES ($1, now(), 1)
         ON CONFLICT (key) DO UPDATE SET
           count = CASE WHEN aip_hits.window_start < now() - ($2::float8 * interval '1 millisecond') THEN 1 ELSE aip_hits.count + 1 END,
           window_start = CASE WHEN aip_hits.window_start < now() - ($2::float8 * interval '1 millisecond') THEN now() ELSE aip_hits.window_start END
         RETURNING count`,
        [key, windowMs],
      );
      if (Math.random() < 0.01)
        query("DELETE FROM aip_hits WHERE window_start < now() - interval '1 day'").catch(() => {});
      if (rows[0].count > max)
        return res.status(429).json({ error: 'Demo limit reached. Please try again in a few minutes.' });
    } catch (e) {
      console.warn(`[ratelimit] skipped: ${/** @type {Error} */ (e).message}`);
    }
    return next();
  };
}

module.exports = { rateLimit };

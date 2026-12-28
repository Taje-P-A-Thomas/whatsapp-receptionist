// Friendly 404 for any address an app doesn't have. Browsers get a branded page with a way
// back; API callers keep getting plain JSON.
const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Page not found · Tajé Thomas AI Portfolio</title>
<meta name="robots" content="noindex" /><meta name="theme-color" content="#0a0e1c" />
<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
<link rel="stylesheet" href="/base.css" />
<link rel="stylesheet" href="/controls.css" />
<link rel="stylesheet" href="/visuals.css" />
<link rel="stylesheet" href="/status.css" />
<link rel="stylesheet" href="/footer-and-access.css" />
<style>
.nf{min-height:100vh;display:grid;place-items:center;padding:24px;background:var(--night);color:#fff;text-align:center}
.nf-card{max-width:460px}
.nf-code{font-size:clamp(72px,18vw,140px);font-weight:800;line-height:1;letter-spacing:-.04em;background:linear-gradient(120deg,#a78bfa,#38bdf8,#34d399);-webkit-background-clip:text;background-clip:text;color:transparent}
.nf h1{font-size:24px;margin:12px 0 8px}.nf p{color:#c7cbe0;margin:0 0 24px;line-height:1.6}
</style></head><body><main class="nf"><div class="nf-card">
<div class="nf-code" aria-hidden="true">404</div>
<h1>This page isn't here</h1>
<p>The address may be mistyped, or the page has moved. Everything in this demo still works from the home page.</p>
<a class="btn" href="/">Back to the app</a>
</div></main></body></html>`;

/**
 * @param {ApiRequest} req
 * @param {ApiResponse} res
 */
function notFound(req, res) {
  const wantsHtml = req.method === 'GET' && !req.path.startsWith('/api/') && req.accepts(['html', 'json']) === 'html';
  if (wantsHtml) return res.status(404).type('html').send(PAGE);
  res.status(404).json({ error: 'Not found' });
}

module.exports = { notFound };

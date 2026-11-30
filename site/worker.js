// Serves the static site, and streams the newest installer from GitHub Releases under this
// domain (Cloudflare's static hosting caps files at 25 MB; the installer is ~225 MB).
const REPO = 'lukaspoloki/hub-for-clickup';
const LATEST = `https://github.com/${REPO}/releases/latest/download`;

const DOWNLOADS = {
  '/download/mac': { asset: 'Hub-for-ClickUp-mac.pkg', filename: 'Install Hub for ClickUp.pkg', type: 'application/octet-stream' },
  '/download/mac-dmg': { asset: 'Hub-for-ClickUp-mac.dmg', filename: 'Hub for ClickUp.dmg', type: 'application/x-apple-diskimage' },
  '/download/win': { asset: 'Hub-for-ClickUp-win.exe', filename: 'Hub for ClickUp Setup.exe', type: 'application/vnd.microsoft.portable-executable' },
};

async function download(request, { asset, filename, type }) {
  const headers = new Headers();
  const range = request.headers.get('range');
  if (range) headers.set('range', range);
  const upstream = await fetch(`${LATEST}/${asset}`, {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers,
    redirect: 'follow',
    cf: { cacheEverything: true, cacheTtl: 300 },
  });
  if (!upstream.ok && upstream.status !== 206) {
    return new Response('The download is temporarily unavailable. Please try again in a minute.', { status: 502 });
  }
  const out = new Headers({
    'content-type': type,
    'content-disposition': `attachment; filename="${filename}"`,
    'cache-control': 'public, max-age=300',
    'accept-ranges': 'bytes',
  });
  for (const k of ['content-length', 'content-range', 'etag', 'last-modified']) {
    const v = upstream.headers.get(k);
    if (v) out.set(k, v);
  }
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

// Version and date of the newest release, read from the auto-update manifest.
async function latest(ctx) {
  const cacheKey = new Request('https://clickuphub.croovka.com/api/latest');
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  let body = { version: null, date: null };
  try {
    const res = await fetch(`${LATEST}/latest-mac.yml`, { redirect: 'follow' });
    if (res.ok) {
      const yml = await res.text();
      body = {
        version: (/^version:\s*(\S+)/m.exec(yml) || [])[1] || null,
        date: (/^releaseDate:\s*'?([^'\n]+)'?/m.exec(yml) || [])[1] || null,
      };
    }
  } catch {}
  const response = new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=600' },
  });
  if (body.version) ctx.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const dl = DOWNLOADS[url.pathname];
    if (dl && (request.method === 'GET' || request.method === 'HEAD')) return download(request, dl);
    if (url.pathname === '/api/latest') return latest(ctx);
    if (url.pathname === '/download') return Response.redirect(`${url.origin}/download/mac`, 302);
    return env.ASSETS.fetch(request);
  },
};

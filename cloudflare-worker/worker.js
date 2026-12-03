// EFS Garments — Cloudflare Worker reverse proxy
// Serves the Render-hosted app from a free *.workers.dev URL so an ISP that
// blocks "efs-garments.onrender.com" (SNI filtering) can no longer see it:
// the browser talks to Cloudflare (workers.dev), Cloudflare talks to Render.
//
// Deploy: paste into a new Worker at dash.cloudflare.com → Workers & Pages,
// or deploy via the Cloudflare API. No app code changes are needed because
// the app uses same-origin relative "/api" calls.

const ORIGIN = 'https://efs-garments.onrender.com';

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const target = ORIGIN + url.pathname + url.search;

    // Forward the request to Render. Drop the incoming Host header so the
    // platform sets Host = efs-garments.onrender.com (Render routes by Host).
    const headers = new Headers(request.headers);
    headers.delete('host');

    const resp = await fetch(target, {
      method: request.method,
      headers,
      body: (request.method === 'GET' || request.method === 'HEAD') ? undefined : request.body,
      redirect: 'manual',
    });

    // Pass the response straight back. Rewrite any redirect that points at the
    // (blocked) origin so the user stays on the workers.dev host.
    const outHeaders = new Headers(resp.headers);
    outHeaders.delete('content-security-policy');
    outHeaders.delete('content-security-policy-report-only');

    const loc = outHeaders.get('location');
    if (loc && loc.startsWith(ORIGIN)) outHeaders.set('location', loc.slice(ORIGIN.length) || '/');

    // Rewrite Set-Cookie so any cookie the origin sets (including Cloudflare's
    // cf_clearance challenge cookie) is stored for THIS host instead of
    // efs-garments.onrender.com — otherwise the browser would drop it and the
    // managed-challenge clearance would never persist.
    const cookies = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
    if (cookies.length) {
      outHeaders.delete('set-cookie');
      for (let c of cookies) {
        c = c.replace(/;\s*domain=[^;]*/gi, ''); // host-only → sticks to the worker host
        outHeaders.append('set-cookie', c);
      }
    }

    return new Response(resp.body, {
      status: resp.status,
      statusText: resp.statusText,
      headers: outHeaders,
    });
  },
};

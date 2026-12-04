/* ============================================================
   realsse.xyz — visitor logger proxy
   Cloudflare Worker. Hides the Discord webhook from public JS
   and reports the true client IP from Cloudflare's edge.

   Deploy:
     npm i -g wrangler
     wrangler login
     wrangler deploy cf-worker.js --name realsse-hits --compatibility-date 2026-01-01
   Then in track.js:
     var WORKER_URL = 'https://realsse-hits.<your-subdomain>.workers.dev';
   ============================================================ */

const WEBHOOK_FALLBACK = ''; /* leave empty: set via `wrangler secret put DISCORD_WEBHOOK` */

const ALLOWED_ORIGINS = [
  'https://realsse.xyz',
  'https://www.realsse.xyz',
  'https://real-717.github.io'
];

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}

function field(name, value, inline) {
  return { name, value: String(value).slice(0, 1024) || '—', inline: !!inline };
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin);

    const DISCORD_WEBHOOK = (env && env.DISCORD_WEBHOOK) || WEBHOOK_FALLBACK;
    if (!DISCORD_WEBHOOK) {
      return new Response('webhook secret missing', { status: 500, headers: cors });
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405, headers: cors });
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return new Response('bad json', { status: 400, headers: cors });
    }

    const cf = request.cf || {};
    const ip = request.headers.get('CF-Connecting-IP') || '';
    const country = cf.country || request.headers.get('CF-IPCountry') || '';
    const city = cf.city || '';
    const region = cf.region || '';
    const asn = cf.asn || '';
    const org = cf.asOrganization || '';
    const tz = cf.timezone || '';
    const lat = cf.latitude || '';
    const lon = cf.longitude || '';

    const embed = (body.embeds && body.embeds[0]) || { fields: [], title: 'Visitor' };
    const kept = (embed.fields || []).filter(f =>
      !['IP', 'Location', 'ISP / ASN', 'Timezone', 'Coords'].includes(f.name)
    );

    const head = [
      field('IP', '`' + ip + '`', true),
      field('Location', [city, region, country].filter(Boolean).join(', ') || country, true),
      field('ISP / ASN', [org, asn ? 'AS' + asn : ''].filter(Boolean).join(' — '), true)
    ];

    if (tz) head.push(field('Timezone', tz, true));
    if (lat && lon) {
      head.push(field('Coords', '[`' + lat + ', ' + lon + '`](https://www.google.com/maps?q=' + lat + ',' + lon + ')', false));
    }

    const payload = {
      username: body.username || 'realsse.xyz',
      allowed_mentions: { parse: [] },
      embeds: [{
        title: embed.title || 'Visitor',
        color: embed.color || 0x5865F2,
        timestamp: new Date().toISOString(),
        fields: head.concat(kept).slice(0, 25),
        footer: { text: 'realsse.xyz' }
      }]
    };

    const resp = await fetch(DISCORD_WEBHOOK + '?wait=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    return new Response(JSON.stringify({ ok: resp.ok, status: resp.status }), {
      status: resp.ok ? 200 : 502,
      headers: { 'Content-Type': 'application/json', ...cors }
    });
  }
};

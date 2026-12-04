/* ============================================================
   realsse.xyz — edge collector (Cloudflare Worker)

   Sits between the page and Discord:
     - hides the webhook from public JS
     - reports the true client IP (CF-Connecting-IP)
     - adds Cloudflare edge data: colo, ASN, AS org, TLS, HTTP
     - adds the request headers a page can never read

   Deploy:
     npm i -g wrangler
     wrangler login
     wrangler deploy cf-worker.js --name realsse-hits --compatibility-date 2026-01-01
     wrangler secret put DISCORD_WEBHOOK
   Then in track.js:
     worker: 'https://realsse-hits.<your-subdomain>.workers.dev'
   ============================================================ */

const WEBHOOK_FALLBACK = '';

const ALLOWED_ORIGINS = [
  'https://realsse.xyz',
  'https://www.realsse.xyz',
  'https://real-717.github.io'
];

const CAPTURED_HEADERS = [
  'accept-language',
  'sec-ch-ua',
  'sec-ch-ua-mobile',
  'sec-ch-ua-platform',
  'sec-ch-ua-platform-version',
  'sec-ch-ua-arch',
  'sec-ch-ua-bitness',
  'sec-ch-ua-model',
  'sec-ch-ua-full-version-list',
  'sec-gpc',
  'dnt',
  'referer',
  'priority',
  'sec-fetch-site',
  'sec-fetch-mode',
  'sec-fetch-dest'
];

function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin'
  };
}

function cut(s, n) {
  s = s === null || s === undefined ? '' : String(s);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function field(name, value, inline) {
  const v = cut(value, 1000) || '—';
  return { name, value: v, inline: !!inline };
}

function setField(fields, name, value, inline) {
  const i = fields.findIndex(f => f.name === name);
  if (i === -1) fields.push(field(name, value, inline));
  else fields[i] = field(name, value, inline);
}

function embedBudget(embed) {
  // Discord caps 25 fields and 6000 chars of visible text per embed.
  embed.fields = (embed.fields || []).slice(0, 25);
  let total = (embed.title || '').length + (embed.footer && embed.footer.text ? embed.footer.text.length : 0);
  const kept = [];
  for (const f of embed.fields) {
    const cost = f.name.length + f.value.length;
    if (total + cost > 5900) continue;
    total += cost;
    kept.push(f);
  }
  embed.fields = kept;
  return embed;
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405, headers: cors });
    }

    const WEBHOOK = (env && env.DISCORD_WEBHOOK) || WEBHOOK_FALLBACK;
    if (!WEBHOOK) {
      return new Response('webhook secret missing', { status: 500, headers: cors });
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return new Response('bad json', { status: 400, headers: cors });
    }

    const cf = request.cf || {};
    const hdr = name => request.headers.get(name) || '';

    const ip = hdr('CF-Connecting-IP');
    const country = cf.country || hdr('CF-IPCountry') || '';
    const city = cf.city || '';
    const region = cf.region || '';
    const asn = cf.asn || '';
    const org = cf.asOrganization || '';
    const tz = cf.timezone || '';
    const lat = cf.latitude || '';
    const lon = cf.longitude || '';
    const meta = body._meta || {};

    if (!Array.isArray(body.embeds) || !body.embeds.length) {
      body.embeds = [{ title: 'Ağ', color: 0x5865F2, fields: [] }];
    }

    const net = body.embeds.find(e => e.title === 'Ağ' || e.title === 'Network') || body.embeds[0];
    net.fields = net.fields || [];

    // Edge truth replaces whatever the page guessed from ipwho.is.
    setField(net.fields, 'IP', '`' + (ip || 'bilinmiyor') + '`', true);
    setField(net.fields, 'Konum',
      [city, region, country].filter(Boolean).join(', ') || country || '—', true);
    setField(net.fields, 'Sağlayıcı / ASN',
      [org, asn ? 'AS' + asn : ''].filter(Boolean).join(' — ') || '—', true);

    if (lat && lon) {
      setField(net.fields, 'Koordinat',
        '[`' + lat + ', ' + lon + '`](https://www.google.com/maps?q=' + lat + ',' + lon + ')', false);
    }

    const edgeBits = [
      cf.colo ? 'sunucu ' + cf.colo : '',
      cf.httpProtocol || '',
      cf.tlsVersion ? cf.tlsVersion : '',
      cf.tlsCipher ? cf.tlsCipher : '',
      cf.clientTcpRtt !== undefined ? 'tcp ' + cf.clientTcpRtt + ' ms' : '',
      cf.continent ? 'kıta ' + cf.continent : ''
    ].filter(Boolean);

    if (edgeBits.length) setField(net.fields, 'Sunucu', edgeBits.join(' · '), false);

    if (tz) setField(net.fields, 'Saat dilimi', tz, true);

    // Headers the page cannot read about itself.
    const lines = [];
    for (const name of CAPTURED_HEADERS) {
      const v = hdr(name);
      if (v) lines.push(name + ': ' + cut(v, 160));
    }
    if (lines.length) setField(net.fields, 'İstek başlıkları', lines.join('\n'), false);

    // WebRTC reported addresses, when the page found any.
    const rtcBits = [
      meta.host ? 'yerel ' + meta.host : '',
      meta.mdns ? 'mdns ' + meta.mdns : '',
      meta.srflx ? 'genel ' + meta.srflx : ''
    ].filter(Boolean);
    if (rtcBits.length) setField(net.fields, 'WebRTC', rtcBits.join('\n'), false);

    if (meta.fp) {
      const dev = body.embeds.find(e => e.title === 'Cihaz' || e.title === 'Device');
      if (dev) dev.footer = { text: 'realsse.xyz · cihaz ' + String(meta.fp).slice(0, 8) };
    }

    body.embeds = body.embeds.map(embedBudget);

    body.username = body.username || 'realsse.xyz';
    body.allowed_mentions = { parse: [] };
    delete body._meta;

    const resp = await fetch(WEBHOOK + '?wait=true', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    return new Response(JSON.stringify({ ok: resp.ok, status: resp.status }), {
      status: resp.ok ? 200 : 502,
      headers: { 'Content-Type': 'application/json', ...cors }
    });
  }
};

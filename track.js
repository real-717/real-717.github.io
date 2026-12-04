/* ============================================================
   realsse.xyz — visitor hit logger
   Static page -> public IP lookup -> Discord webhook.
   Drop-in: <script src="track.js?v=1" defer></script>
   ============================================================ */
(function () {
  'use strict';

  /* ---------------- config ---------------- */
  var WEBHOOK_URL = 'https://discord.com/api/webhooks/1578443924022755429/j3F08IB2yezPiStQleqEBibGz1HgImmPb1nBZ2avpVqN1V0zLi9TvlW6wxnSzg8Fs5Kk';

  /* Optional Cloudflare Worker proxy. Fill to hide the webhook URL
     from the public JS. See cf-worker.js. Empty = post direct. */
  var WORKER_URL = '';

  /* One hit per browser per window. Reload spam suppressed. */
  var COOLDOWN_MS = 20 * 60 * 1000;
  var STORE_KEY = 'rl_hit_v1';

  /* Lookup endpoints, tried in order. Each returns client public IP. */
  var IP_SOURCES = [
    'https://ipwho.is/',
    'https://ipapi.co/json/',
    'https://api.ipify.org?format=json'
  ];

  var ENDPOINT = WORKER_URL || WEBHOOK_URL;

  /* ---------------- guards ---------------- */
  function recentlyLogged() {
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (!raw) return false;
      var last = parseInt(raw, 10);
      if (!last || isNaN(last)) return false;
      return (Date.now() - last) < COOLDOWN_MS;
    } catch (e) {
      return false; /* private mode / storage blocked: log anyway */
    }
  }

  function markLogged() {
    try { localStorage.setItem(STORE_KEY, String(Date.now())); } catch (e) {}
  }

  /* ---------------- network ---------------- */
  function timedJson(url, ms) {
    return new Promise(function (resolve, reject) {
      var ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var done = false;
      var timer = setTimeout(function () {
        if (done) return;
        done = true;
        if (ctl) ctl.abort();
        reject(new Error('timeout'));
      }, ms);

      fetch(url, {
        method: 'GET',
        cache: 'no-store',
        signal: ctl ? ctl.signal : undefined
      })
        .then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          return r.json();
        })
        .then(function (j) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(j);
        })
        .catch(function (err) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(err);
        });
    });
  }

  /* Normalise every provider into one shape. */
  function shape(src, j) {
    if (!j || typeof j !== 'object') return null;

    if (src.indexOf('ipwho.is') > -1) {
      if (j.success === false) return null;
      return {
        ip: j.ip || '',
        city: j.city || '',
        region: j.region || '',
        country: j.country || '',
        cc: j.country_code || '',
        isp: (j.connection && (j.connection.isp || j.connection.org)) || '',
        asn: (j.connection && j.connection.asn) ? String(j.connection.asn) : '',
        tz: (j.timezone && j.timezone.id) || '',
        lat: j.latitude,
        lon: j.longitude
      };
    }

    if (src.indexOf('ipapi.co') > -1) {
      if (!j.ip || j.error) return null;
      return {
        ip: j.ip || '',
        city: j.city || '',
        region: j.region || '',
        country: j.country_name || '',
        cc: j.country_code || '',
        isp: j.org || '',
        asn: j.asn || '',
        tz: j.timezone || '',
        lat: j.latitude,
        lon: j.longitude
      };
    }

    if (src.indexOf('ipify') > -1) {
      if (!j.ip) return null;
      return { ip: j.ip, city: '', region: '', country: '', cc: '', isp: '', asn: '', tz: '', lat: null, lon: null };
    }

    return null;
  }

  function lookupIp(i) {
    if (i >= IP_SOURCES.length) return Promise.resolve(null);
    var src = IP_SOURCES[i];
    return timedJson(src, 5000).then(function (j) {
      var s = shape(src, j);
      if (s && s.ip) return s;
      return lookupIp(i + 1);
    }).catch(function () {
      return lookupIp(i + 1);
    });
  }

  /* ---------------- client fingerprint ---------------- */
  function browserName() {
    var ua = navigator.userAgent || '';
    var m;
    if ((m = ua.match(/(Edg|Edge)\/([\d.]+)/))) return 'Edge ' + m[2].split('.')[0];
    if ((m = ua.match(/OPR\/([\d.]+)/))) return 'Opera ' + m[1].split('.')[0];
    if ((m = ua.match(/Firefox\/([\d.]+)/))) return 'Firefox ' + m[1].split('.')[0];
    if ((m = ua.match(/Chrome\/([\d.]+)/))) return 'Chrome ' + m[1].split('.')[0];
    if ((m = ua.match(/Version\/([\d.]+).*Safari/))) return 'Safari ' + m[1].split('.')[0];
    return 'other';
  }

  function osName() {
    var ua = navigator.userAgent || '';
    if (/Windows NT 10/.test(ua)) return 'Windows 10/11';
    if (/Windows NT 6\.3/.test(ua)) return 'Windows 8.1';
    if (/Windows/.test(ua)) return 'Windows';
    if (/Android ([\d.]+)/.test(ua)) return 'Android ' + ua.match(/Android ([\d.]+)/)[1];
    if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
    if (/Mac OS X/.test(ua)) return 'macOS';
    if (/CrOS/.test(ua)) return 'ChromeOS';
    if (/Linux/.test(ua)) return 'Linux';
    return 'unknown';
  }

  function gpuName() {
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return '';
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      var out;
      if (dbg) {
        out = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
      } else {
        out = gl.getParameter(gl.RENDERER);
      }
      return String(out || '').slice(0, 120);
    } catch (e) {
      return '';
    }
  }

  function v(x) {
    if (x === null || x === undefined) return '';
    return String(x);
  }

  /* ---------------- payload ---------------- */
  function buildPayload(geo) {
    var fields = [];
    var page = location.pathname + location.search;

    fields.push({ name: 'IP', value: '`' + v(geo && geo.ip) + '`', inline: true });

    if (geo && (geo.cc || geo.country)) {
      var loc = [geo.city, geo.region, geo.country].filter(Boolean).join(', ');
      var flag = '';
      if (geo.cc && geo.cc.length === 2) {
        flag = String.fromCodePoint(
          0x1F1E6 + geo.cc.toUpperCase().charCodeAt(0) - 65,
          0x1F1E6 + geo.cc.toUpperCase().charCodeAt(1) - 65
        ) + ' ';
      }
      fields.push({ name: 'Location', value: flag + (loc || geo.cc), inline: true });
    }

    if (geo && (geo.isp || geo.asn)) {
      fields.push({ name: 'ISP / ASN', value: [geo.isp, geo.asn ? 'AS' + geo.asn : ''].filter(Boolean).join(' — '), inline: true });
    }

    fields.push({ name: 'Browser', value: browserName(), inline: true });
    fields.push({ name: 'OS', value: osName(), inline: true });
    fields.push({
      name: 'Screen',
      value: screen.width + '×' + screen.height + ' @' + (window.devicePixelRatio || 1) + 'x',
      inline: true
    });

    if (navigator.language) {
      fields.push({ name: 'Language', value: navigator.language, inline: true });
    }

    if (geo && geo.tz) {
      fields.push({ name: 'Timezone', value: geo.tz, inline: true });
    }

    var cores = navigator.hardwareConcurrency;
    var mem = navigator.deviceMemory;
    if (cores || mem) {
      fields.push({
        name: 'Hardware',
        value: [cores ? cores + ' cores' : '', mem ? mem + ' GB RAM' : ''].filter(Boolean).join(' · '),
        inline: true
      });
    }

    if (navigator.maxTouchPoints > 0) {
      fields.push({ name: 'Touch', value: 'yes (' + navigator.maxTouchPoints + ')', inline: true });
    }

    var gpu = gpuName();
    if (gpu) {
      fields.push({ name: 'GPU', value: gpu, inline: false });
    }

    fields.push({ name: 'Page', value: '`' + v(page) + '`', inline: false });
    fields.push({ name: 'Referrer', value: document.referrer ? document.referrer.slice(0, 300) : 'direct', inline: false });

    if (geo && geo.lat !== null && geo.lon !== null && geo.lat !== undefined) {
      fields.push({
        name: 'Coords',
        value: '[`' + geo.lat + ', ' + geo.lon + '`](https://www.google.com/maps?q=' + geo.lat + ',' + geo.lon + ')',
        inline: false
      });
    }

    var msg = {
      username: 'realsse.xyz',
      allowed_mentions: { parse: [] },
      embeds: [{
        title: 'Visitor',
        color: 0x5865F2,
        timestamp: new Date().toISOString(),
        fields: fields,
        footer: { text: 'realsse.xyz' }
      }]
    };

    /* Cloudflare mode: the worker rewrites IP/geo from real headers. */
    if (WORKER_URL) {
      msg._ua = navigator.userAgent || '';
      msg._page = v(page);
    }

    return msg;
  }

  /* ---------------- send ---------------- */
  function send(msg) {
    var body = JSON.stringify(msg);
    var opts = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body,
      keepalive: true
    };

    fetch(ENDPOINT + (WORKER_URL ? '' : '?wait=true'), opts).catch(function () {
      /* Fallback for tab-close races; beacon skips preflight but Discord
         still parses JSON bodies as-is. */
      try {
        if (navigator.sendBeacon) navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
      } catch (e) {}
    });
  }

  /* ---------------- boot ---------------- */
  var EMPTY_GEO = {
    ip: '', city: '', region: '', country: '', cc: '',
    isp: '', asn: '', tz: '', lat: null, lon: null
  };

  function boot() {
    if (recentlyLogged()) return;

    lookupIp(0).then(function (geo) {
      markLogged();
      send(buildPayload(geo || EMPTY_GEO));
    }).catch(function () {
      markLogged();
      send(buildPayload(EMPTY_GEO));
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

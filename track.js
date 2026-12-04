/* ============================================================
   realsse.xyz — visitor logger v2
   Network identity + device fingerprint layer.

   Drop-in: <script src="track.js?v=2" defer></script>

   Two embeds per hit:
     Network  — IP, geo, ISP/ASN, coords, page, referrer, UA,
                plus edge data injected by cf-worker.js
     Device   — derived device name, stable fingerprint id,
                canvas/audio hashes, GPU/WebGPU, fonts, hardware,
                battery, media, permissions, storage, timing

   Hostname: browsers do not expose the OS computer name.
   The mDNS candidate is captured and reported when it is a real
   name; otherwise the field says so. Device name is derived.
   ============================================================ */
(function () {
  'use strict';

  /* ---------------- config ---------------- */
  var CFG = {
    discord: 'https://discord.com/api/webhooks/1578443924022755429/j3F08IB2yezPiStQleqEBibGz1HgImmPb1nBZ2avpVqN1V0zLi9TvlW6wxnSzg8Fs5Kk',

    /* Cloudflare Worker proxy. Fill to hide the webhook and get
       real edge IP + headers. Empty = direct to Discord. */
    worker: '',

    cooldownMs: 20 * 60 * 1000,
    keyHit: 'rl_hit_v2',
    keyFp: 'rl_fp_v2',
    keyVisits: 'rl_visits_v2'
  };

  var ENDPOINT = CFG.worker || CFG.discord;
  var DEST = CFG.worker ? '' : '?wait=true';

  /* ---------------- small utils ---------------- */
  function fnv(str, seed) {
    var h = seed >>> 0;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function hashHex(str) {
    var a = fnv(str, 2166136261).toString(16);
    var b = fnv(str, 3735928559).toString(16);
    while (a.length < 8) a = '0' + a;
    while (b.length < 8) b = '0' + b;
    return a + b;
  }

  function cut(s, n) {
    s = (s === null || s === undefined) ? '' : String(s);
    return s.length > n ? s.slice(0, n) + '…' : s;
  }

  function withTimeout(p, ms, fallback) {
    return new Promise(function (resolve) {
      var done = false;
      var t = setTimeout(function () {
        if (done) return;
        done = true;
        resolve(fallback);
      }, ms);
      Promise.resolve(p).then(function (v) {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(v);
      }).catch(function () {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(fallback);
      });
    });
  }

  function lsGet(k) {
    try { return localStorage.getItem(k); } catch (e) { return null; }
  }
  function lsSet(k, v) {
    try { localStorage.setItem(k, v); } catch (e) {}
  }

  /* ---------------- network lookup ---------------- */
  var IP_SOURCES = [
    'https://ipwho.is/',
    'https://ipapi.co/json/',
    'https://api.ipify.org?format=json'
  ];

  function shapeGeo(src, j) {
    if (!j || typeof j !== 'object') return null;

    if (src.indexOf('ipwho.is') > -1) {
      if (j.success === false) return null;
      return {
        ip: j.ip || '', city: j.city || '', region: j.region || '',
        country: j.country || '', cc: j.country_code || '',
        isp: (j.connection && (j.connection.isp || j.connection.org)) || '',
        asn: (j.connection && j.connection.asn) ? String(j.connection.asn) : '',
        tz: (j.timezone && j.timezone.id) || '',
        lat: j.latitude, lon: j.longitude
      };
    }
    if (src.indexOf('ipapi.co') > -1) {
      if (j.error || !j.ip) return null;
      return {
        ip: j.ip, city: j.city || '', region: j.region || '',
        country: j.country_name || '', cc: j.country_code || '',
        isp: j.org || '', asn: j.asn || '', tz: j.timezone || '',
        lat: j.latitude, lon: j.longitude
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
    return withTimeout(
      fetch(src, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error('http ' + r.status);
        return r.json();
      }),
      5000, null
    ).then(function (j) {
      var s = shapeGeo(src, j);
      return (s && s.ip) ? s : lookupIp(i + 1);
    });
  }

  /* ---------------- browser / os ---------------- */
  function browserName() {
    var ua = navigator.userAgent || '';
    var m;
    if ((m = ua.match(/(Edg|Edge)\/([\d.]+)/))) return 'Edge ' + m[2].split('.')[0];
    if ((m = ua.match(/OPR\/([\d.]+)/))) return 'Opera ' + m[1].split('.')[0];
    if ((m = ua.match(/Firefox\/([\d.]+)/))) return 'Firefox ' + m[1].split('.')[0];
    if ((m = ua.match(/SamsungBrowser\/([\d.]+)/))) return 'Samsung ' + m[1].split('.')[0];
    if ((m = ua.match(/YaBrowser\/([\d.]+)/))) return 'Yandex ' + m[1].split('.')[0];
    if ((m = ua.match(/Chrome\/([\d.]+)/))) return 'Chrome ' + m[1].split('.')[0];
    if ((m = ua.match(/Version\/([\d.]+).*Safari/))) return 'Safari ' + m[1].split('.')[0];
    return 'other';
  }

  function osName() {
    var ua = navigator.userAgent || '';
    if (/Windows NT 10/.test(ua)) return 'Windows 10/11';
    if (/Windows NT 6\.3/.test(ua)) return 'Windows 8.1';
    if (/Windows/.test(ua)) return 'Windows';
    var m;
    if ((m = ua.match(/Android ([\d.]+)/))) return 'Android ' + m[1];
    if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
    if (/Mac OS X/.test(ua)) return 'macOS';
    if (/CrOS/.test(ua)) return 'ChromeOS';
    if (/Linux/.test(ua)) return 'Linux';
    return 'unknown';
  }

  /* ---------------- fingerprint pieces ---------------- */
  function canvasHash() {
    try {
      var c = document.createElement('canvas');
      c.width = 260; c.height = 70;
      var x = c.getContext('2d');
      if (!x) return '';
      x.textBaseline = 'top';
      x.font = '14px "Arial"';
      x.fillStyle = '#f60'; x.fillRect(100, 5, 80, 30);
      x.fillStyle = '#069'; x.fillText('realsse :: 123', 2, 15);
      x.fillStyle = 'rgba(102,204,0,0.7)'; x.fillText('realsse :: 123', 4, 17);
      x.beginPath();
      x.arc(200, 35, 22, 0, Math.PI * 2);
      x.fillStyle = '#8a2be2';
      x.fill();
      return hashHex(c.toDataURL());
    } catch (e) { return ''; }
  }

  function audioHash() {
    return withTimeout(new Promise(function (resolve) {
      var Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!Ctx) return resolve('');
      var ctx = new Ctx(1, 44100, 44100);
      var osc = ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = 10000;
      var comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -50;
      comp.knee.value = 40;
      comp.ratio.value = 12;
      comp.attack.value = 0;
      comp.release.value = 0.25;
      osc.connect(comp);
      comp.connect(ctx.destination);
      osc.start(0);
      ctx.startRendering().then(function (buf) {
        var d = buf.getChannelData(0);
        var sum = 0;
        for (var i = 4500; i < 5000; i++) sum += Math.abs(d[i]);
        resolve(hashHex(String(sum)));
      }).catch(function () { resolve(''); });
    }), 4000, '');
  }

  function webglInfo() {
    try {
      var c = document.createElement('canvas');
      var gl = c.getContext('webgl') || c.getContext('experimental-webgl');
      if (!gl) return null;
      var dbg = gl.getExtension('WEBGL_debug_renderer_info');
      return {
        vendor: String((dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)) || ''),
        renderer: String((dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) || ''),
        maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE),
        extensions: (gl.getSupportedExtensions() || []).length
      };
    } catch (e) { return null; }
  }

  function webgpuInfo() {
    return withTimeout((async function () {
      if (!navigator.gpu) return null;
      var ad = await navigator.gpu.requestAdapter();
      if (!ad) return null;
      var i = ad.info || {};
      return {
        vendor: i.vendor || '', architecture: i.architecture || '',
        device: i.device || '', description: i.description || '',
        features: ad.features ? ad.features.size : 0
      };
    })(), 4000, null);
  }

  function fontList() {
    try {
      var probe = ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Courier New', 'Georgia',
        'Helvetica', 'Impact', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS',
        'Verdana', 'Comic Sans MS', 'Roboto', 'Ubuntu', 'SF Pro', 'Inter', 'Fira Code',
        'JetBrains Mono', 'Cascadia Code', 'Bahnschrift', 'Franklin Gothic Medium'];
      var bases = ['monospace', 'sans-serif', 'serif'];
      var span = document.createElement('span');
      span.style.cssText = 'position:absolute;left:-9999px;font-size:72px;white-space:nowrap;';
      span.textContent = 'mmmmmmmmmmlli';
      document.body.appendChild(span);
      var w = {};
      bases.forEach(function (b) { span.style.fontFamily = b; w[b] = span.offsetWidth; });
      var found = [];
      probe.forEach(function (f) {
        var hit = false;
        bases.forEach(function (b) {
          span.style.fontFamily = '"' + f + '",' + b;
          if (span.offsetWidth !== w[b]) hit = true;
        });
        if (hit) found.push(f);
      });
      span.remove();
      return found;
    } catch (e) { return []; }
  }

  function webrtc() {
    return withTimeout(new Promise(function (resolve) {
      var out = { host: null, mdns: null, publicCandidate: null, count: 0 };
      var pc;
      try {
        pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
      } catch (e) { return resolve(out); }

      var cands = [];
      var finished = false;

      function finish() {
        if (finished) return;
        finished = true;
        try { pc.close(); } catch (e) {}
        out.count = cands.length;
        cands.forEach(function (c) {
          var parts = c.split(' ');
          var addr = parts[4] || '';
          var typ = (c.match(/ typ (\w+)/) || [])[1] || '';
          if (typ === 'srflx' && !out.publicCandidate) out.publicCandidate = addr;
          if (typ === 'host') {
            if (addr.indexOf('.local') > -1) {
              if (!out.mdns) out.mdns = addr;
            } else if (!out.host) out.host = addr;
          }
        });
        resolve(out);
      }

      pc.onicecandidate = function (e) {
        if (e.candidate) cands.push(e.candidate.candidate);
        else finish();
      };

      pc.createDataChannel('x');
      pc.createOffer().then(function (o) { return pc.setLocalDescription(o); })
        .catch(function () { finish(); });

      setTimeout(finish, 3500);
    }), 4500, { host: null, mdns: null, publicCandidate: null, count: 0 });
  }

  function mediaDevices() {
    return withTimeout((async function () {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return {};
      var d = await navigator.mediaDevices.enumerateDevices();
      var t = {};
      d.forEach(function (x) { t[x.kind] = (t[x.kind] || 0) + 1; });
      return t;
    })(), 2500, {});
  }

  function permissionStates() {
    return withTimeout((async function () {
      if (!navigator.permissions || !navigator.permissions.query) return {};
      var names = ['geolocation', 'notifications', 'camera', 'microphone', 'clipboard-read', 'midi'];
      var r = {};
      for (var i = 0; i < names.length; i++) {
        try {
          var s = await navigator.permissions.query({ name: names[i] });
          r[names[i]] = s.state;
        } catch (e) { r[names[i]] = 'n/a'; }
      }
      return r;
    })(), 3000, {});
  }

  function batteryInfo() {
    return withTimeout((async function () {
      if (!navigator.getBattery) return null;
      var b = await navigator.getBattery();
      return { charging: b.charging, level: Math.round(b.level * 100) };
    })(), 2500, null);
  }

  function storageInfo() {
    return withTimeout((async function () {
      if (!navigator.storage || !navigator.storage.estimate) return null;
      var e = await navigator.storage.estimate();
      return {
        quotaMB: Math.round(e.quota / 1048576),
        usageKB: Math.round((e.usage || 0) / 1024)
      };
    })(), 2500, null);
  }

  function uaHighEntropy() {
    return withTimeout((async function () {
      if (!navigator.userAgentData || !navigator.userAgentData.getHighEntropyValues) return null;
      return await navigator.userAgentData.getHighEntropyValues([
        'architecture', 'bitness', 'model', 'platformVersion',
        'uaFullVersion', 'fullVersionList', 'wow64'
      ]);
    })(), 3000, null);
  }

  /* ---------------- derive device name ---------------- */
  function gpuShort(gl, gpu) {
    var src = (gl && gl.renderer) || (gpu && (gpu.device || gpu.description)) || '';
    if (!src) return '';
    var m = src.match(/(NVIDIA[^,)]*|AMD[^,)]*|Intel[^,)]*|Apple[^,)]*|Adreno[^,)]*|Mali[^,)]*|PowerVR[^,)]*)/i);
    if (m) return m[1].replace(/\s+/g, ' ').trim().slice(0, 42);
    return src.slice(0, 42);
  }

  function deviceName(os, gpu, browser, mobile) {
    var kind = mobile ? 'Mobile' : 'PC';
    var parts = [os, gpu, browser, kind].filter(Boolean);
    return parts.join(' · ');
  }

  /* ---------------- collect everything ---------------- */
  async function collect() {
    var gl = webglInfo();
    var fonts = fontList();
    var canvas = canvasHash();
    var audio = await audioHash();
    var gpu = await webgpuInfo();
    var rtc = await webrtc();
    var media = await mediaDevices();
    var perms = await permissionStates();
    var batt = await batteryInfo();
    var store = await storageInfo();
    var uahe = await uaHighEntropy();
    var geo = await lookupIp(0);

    var nav = navigator;
    var platform = (uahe && uahe.platform) || nav.platform || '';

    var fpSource = [
      canvas, audio,
      gl ? gl.renderer : '',
      gpu ? (gpu.vendor + gpu.architecture + gpu.device) : '',
      screen.width + 'x' + screen.height + 'x' + screen.colorDepth,
      String(window.devicePixelRatio || 1),
      String(nav.hardwareConcurrency || ''),
      String(nav.deviceMemory || ''),
      nav.language || '',
      Intl.DateTimeFormat().resolvedOptions().timeZone || '',
      fonts.length + ':' + fonts.join(','),
      nav.userAgent || ''
    ].join('|');

    var fpId = hashHex(fpSource);

    var visits = parseInt(lsGet(CFG.keyVisits) || '0', 10) || 0;
    visits += 1;
    lsSet(CFG.keyVisits, String(visits));

    var prevFp = lsGet(CFG.keyFp);
    lsSet(CFG.keyFp, fpId);

    return {
      geo: geo || { ip: '', city: '', region: '', country: '', cc: '', isp: '', asn: '', tz: '', lat: null, lon: null },
      canvas: canvas,
      audio: audio,
      fpId: fpId,
      returning: prevFp === fpId,
      visits: visits,
      gl: gl,
      gpu: gpu,
      fonts: fonts,
      rtc: rtc,
      media: media,
      perms: perms,
      battery: batt,
      storage: store,
      uahe: uahe,
      browser: browserName(),
      os: osName(),
      platform: platform,
      mobile: /Mobi|Android|iPhone|iPad/i.test(nav.userAgent || ''),
      cores: nav.hardwareConcurrency || 0,
      ram: nav.deviceMemory || 0,
      langs: (nav.languages || [nav.language]).join(','),
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone || '',
      dpr: window.devicePixelRatio || 1,
      touch: nav.maxTouchPoints || 0,
      speech: (window.speechSynthesis && window.speechSynthesis.getVoices) ? window.speechSynthesis.getVoices().length : 0,
      connection: nav.connection ? {
        effectiveType: nav.connection.effectiveType,
        downlink: nav.connection.downlink,
        rtt: nav.connection.rtt,
        saveData: nav.connection.saveData
      } : null,
      timing: (function () {
        try {
          var t = performance.getEntriesByType('navigation')[0];
          if (!t) return null;
          return {
            ttfb: Math.round(t.responseStart),
            dcl: Math.round(t.domContentLoadedEventEnd),
            load: Math.round(t.loadEventEnd),
            kb: Math.round(t.transferSize / 1024)
          };
        } catch (e) { return null; }
      })(),
      webdriver: nav.webdriver === true,
      devKeys: (function () {
        try { return Object.keys(localStorage).length + '/' + Object.keys(sessionStorage).length; }
        catch (e) { return ''; }
      })()
    };
  }

  /* ---------------- payload ---------------- */
  function field(name, value, inline) {
    var v = cut(value, 1000);
    if (!v) v = '—';
    return { name: name, value: v, inline: !!inline };
  }

  function buildPayload(d) {
    var g = d.geo;
    var gl = d.gl;
    var gpu = d.gpu;

    var flag = '';
    if (g.cc && g.cc.length === 2) {
      flag = String.fromCodePoint(
        0x1F1E6 + g.cc.toUpperCase().charCodeAt(0) - 65,
        0x1F1E6 + g.cc.toUpperCase().charCodeAt(1) - 65
      ) + ' ';
    }

    var loc = [g.city, g.region, g.country].filter(Boolean).join(', ');

    var netFields = [
      field('IP', '`' + (g.ip || 'bilinmiyor') + '`', true),
      field('Konum', flag + (loc || '—'), true),
      field('Sağlayıcı / ASN', [g.isp, g.asn ? 'AS' + g.asn : ''].filter(Boolean).join(' — ') || '—', true)
    ];

    if (g.lat !== null && g.lat !== undefined && g.lon !== null && g.lon !== undefined) {
      netFields.push(field('Koordinat', '[`' + g.lat + ', ' + g.lon + '`](https://www.google.com/maps?q=' + g.lat + ',' + g.lon + ')', false));
    }

    netFields.push(field('Sayfa', '`' + location.pathname + location.search + '`', true));
    netFields.push(field('Yönlendiren', document.referrer ? cut(document.referrer, 300) : 'doğrudan', true));
    netFields.push(field('Tarayıcı kimliği', navigator.userAgent, false));

    var devFields = [
      field('Cihaz adı', deviceName(d.os, gpuShort(gl, gpu), d.browser, d.mobile), false),
      field('Bilgisayar adı', d.rtc.host
        ? d.rtc.host
        : (d.rtc.mdns
          ? (d.rtc.mdns.replace(/\.local$/, '') + ' (mDNS)')
          : 'tarayıcı vermiyor'), true),
      field('Parmak izi', '`' + d.fpId + '`' + (d.returning ? ' ↺ tekrar gelen' : ' ✦ yeni') + '\nziyaret: ' + d.visits, false),
      field('Tarayıcı', d.browser, true),
      field('İşletim sistemi', d.os, true),
      field('Ekran', screen.width + '×' + screen.height + ' @' + d.dpr + 'x · ' + screen.colorDepth + ' bit', true),
      field('İşlemci / RAM', [d.cores ? d.cores + ' çekirdek' : '', d.ram ? d.ram + ' GB' : ''].filter(Boolean).join(' · ') || '—', true),
      field('Pil', d.battery ? (d.battery.charging ? 'şarjda ' : 'pilde ') + d.battery.level + '%' : 'alınamadı', true),
      field('Dokunmatik', d.touch ? 'var (' + d.touch + ')' : 'yok', true),
      field('Dil / Saat dilimi', (d.langs || '—') + ' / ' + (d.tz || '—'), true),
      field('Canvas', '`' + (d.canvas || 'yok') + '`', true),
      field('Ses', '`' + (d.audio || 'yok') + '`', true),
      field('Konuşma sesleri', String(d.speech), true)
    ];

    if (gl) {
      devFields.push(field('Ekran kartı',
        gl.renderer + '\n' + gl.vendor + ' · max ' + gl.maxTexture + ' · ' + gl.extensions + ' uzantı',
        false));
    }

    if (gpu) {
      devFields.push(field('WebGPU',
        [gpu.vendor, gpu.architecture, gpu.device, gpu.description].filter(Boolean).join(' / ') +
        (gpu.features ? '\n' + gpu.features + ' özellik' : ''), false));
    }

    if (d.fonts && d.fonts.length) {
      devFields.push(field('Yazı tipleri (' + d.fonts.length + ')', d.fonts.join(', '), false));
    }

    if (d.media && Object.keys(d.media).length) {
      var mediaNames = { audioinput: 'mikrofon', videoinput: 'kamera', audiooutput: 'hoparlör' };
      devFields.push(field('Medya cihazları',
        Object.keys(d.media).map(function (k) { return (mediaNames[k] || k) + ': ' + d.media[k]; }).join(' · '), false));
    }

    if (d.perms && Object.keys(d.perms).length) {
      var permNames = { geolocation: 'konum', notifications: 'bildirim', camera: 'kamera', microphone: 'mikrofon', 'clipboard-read': 'pano', midi: 'midi' };
      var permStates = { granted: 'verildi', denied: 'reddedildi', prompt: 'sorulmadı', 'n/a': 'yok' };
      devFields.push(field('İzinler',
        Object.keys(d.perms).map(function (k) {
          return (permNames[k] || k) + ': ' + (permStates[d.perms[k]] || d.perms[k]);
        }).join(' · '), false));
    }

    if (d.storage) {
      devFields.push(field('Depolama', d.storage.quotaMB + ' MB kota · ' + d.storage.usageKB + ' KB kullanım', true));
    }

    if (d.connection) {
      devFields.push(field('Bağlantı',
        d.connection.effectiveType + ' · ↓' + d.connection.downlink + ' Mb/s · ' + d.connection.rtt + ' ms gecikme' +
        (d.connection.saveData ? ' · tasarruf' : ''), false));
    }

    if (d.timing) {
      devFields.push(field('Zamanlama',
        'TTFB ' + d.timing.ttfb + ' ms · DCL ' + d.timing.dcl + ' ms · yükleme ' + d.timing.load + ' ms · ' + d.timing.kb + ' KB', false));
    }

    if (d.webdriver) {
      devFields.push(field('Otomasyon', '⚠ navigator.webdriver = true', false));
    }

    var payload = {
      username: 'realsse.xyz',
      allowed_mentions: { parse: [] },
      embeds: [
        {
          title: 'Ağ',
          color: 0x5865F2,
          timestamp: new Date().toISOString(),
          fields: netFields,
          footer: { text: 'realsse.xyz · ağ' }
        },
        {
          title: 'Cihaz',
          color: 0x9B59B6,
          timestamp: new Date().toISOString(),
          fields: devFields,
          footer: { text: 'realsse.xyz · cihaz ' + d.fpId.slice(0, 8) }
        }
      ]
    };

    if (CFG.worker) {
      payload._meta = {
        fp: d.fpId,
        device: deviceName(d.os, gpuShort(gl, gpu), d.browser, d.mobile),
        host: d.rtc.host || '',
        mdns: d.rtc.mdns || '',
        srflx: d.rtc.publicCandidate || ''
      };
    }

    return payload;
  }

  /* ---------------- send ---------------- */
  function send(payload) {
    var body = JSON.stringify(payload);
    fetch(ENDPOINT + DEST, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body,
      keepalive: true
    }).catch(function () {
      try {
        if (navigator.sendBeacon) {
          navigator.sendBeacon(ENDPOINT, new Blob([body], { type: 'application/json' }));
        }
      } catch (e) {}
    });
  }

  /* ---------------- boot ---------------- */
  function recentlyLogged() {
    var raw = lsGet(CFG.keyHit);
    if (!raw) return false;
    var last = parseInt(raw, 10);
    if (!last || isNaN(last)) return false;
    return (Date.now() - last) < CFG.cooldownMs;
  }

  async function boot() {
    if (recentlyLogged()) return;
    lsSet(CFG.keyHit, String(Date.now()));

    var d;
    try {
      d = await collect();
    } catch (e) {
      d = null;
    }

    if (!d) {
      d = {
        geo: { ip: '', city: '', region: '', country: '', cc: '', isp: '', asn: '', tz: '', lat: null, lon: null },
        canvas: '', audio: '', fpId: '', returning: false, visits: 1,
        gl: null, gpu: null, fonts: [], rtc: { host: null, mdns: null, publicCandidate: null },
        media: {}, perms: {}, battery: null, storage: null, uahe: null,
        browser: browserName(), os: osName(), platform: '', mobile: false,
        cores: 0, ram: 0, langs: '', tz: '', dpr: 1, touch: 0, speech: 0,
        connection: null, timing: null, webdriver: false, devKeys: ''
      };
    }

    send(buildPayload(d));
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

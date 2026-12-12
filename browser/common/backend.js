// Qwidamp в браузере: то же, что делает сервер приложения на Android и Windows (LocalServer.java),
// только на JavaScript внутри расширения. Интерфейс обращается к /api/… — сюда эти запросы и приходят.
/* global chrome, browser */
"use strict";

const QB = (() => {
  const ext = typeof browser !== "undefined" && browser.runtime ? browser : chrome;
  const IS_FIREFOX = typeof browser !== "undefined" && !!browser.runtime && /Firefox/.test(navigator.userAgent);
  // полная версия (у беты — «1.11.0-beta.1») подставляется при сборке; в manifest.json браузеры принимают только цифры
  const BUILT = "__QWIDAMP_VERSION__";
  const VERSION = BUILT.startsWith("__") ? ext.runtime.getManifest().version : BUILT;
  const BROWSER = IS_FIREFOX ? "Firefox" : "Chrome";

  // Публичные данные официального Android-приложения Яндекс Музыки (из MarshalX/yandex-music-api)
  const CLIENT_ID = "23cabbbdc6cd418abb4b39c32c41195d";
  const CLIENT_SECRET = "53bc75238f0c4d08a118e51fe9203300";
  const API_CLIENT = "YandexMusicAndroid/24023621";
  const SIGN_SALT = "XGRlBW9FXlekgbPrRHuSiA";
  const DESKTOP_SIGN_KEY = "kzqU4XhfCaY6B6JTHODeq5";
  const DESKTOP_CLIENT = "YandexMusicDesktopAppWindows/5.95.0";
  const JAMENDO_ID = "1bec4f31";
  let API = "https://api.music.yandex.net", OAUTH = "https://oauth.yandex.ru", GH = "https://api.github.com", JAM = "https://api.jamendo.com/v3.0", CDN = "https";
  const REPO = "https://github.com/anridro/qwidamp";

  // ---------------------------------------------------------------- хранилище (chrome.storage.local)
  let st = {};
  let saveT = null;
  async function loadStore() {
    const x = await ext.storage.local.get(null);
    st = x || {};
    // только для проверки на тестовом стенде: подменить адреса серверов
    if (st.testServers) ({ API, OAUTH, GH, JAM, CDN } = Object.assign({ API, OAUTH, GH, JAM, CDN }, st.testServers));
  }
  const get = k => st[k];
  function put(k, v) {
    if (v == null) delete st[k]; else st[k] = v;
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      const copy = Object.assign({}, st);
      ext.storage.local.set(copy).catch(() => { });
      if (v == null) ext.storage.local.remove(k).catch(() => { });
    }, 150);
  }
  const putNow = (k, v) => { put(k, v); clearTimeout(saveT); return ext.storage.local.set({ [k]: v }); };

  // ---------------------------------------------------------------- журнал ошибок
  const pad = n => String(n).padStart(2, "0");
  const now = (t = Date.now()) => { const d = new Date(t); return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  function log(src, msg) {
    const a = (get("diagLog") || []).slice(0, 59);
    a.unshift([now(), String(src || ""), String(msg || "").slice(0, 1500)]);
    put("diagLog", a);
  }
  const logLines = () => (get("diagLog") || []).map(x => `${x[0]} · ${x[1]}: ${x[2]}`);

  // ---------------------------------------------------------------- сеть
  async function http(method, url, opt = {}) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), opt.timeout || 20000);
    try {
      return await fetch(url, { method, headers: opt.headers || {}, body: opt.body, signal: ac.signal, credentials: "omit", cache: "no-store" });
    } catch (e) {
      throw new Error(e.name === "AbortError" ? "нет ответа" : (e.message || String(e)));
    } finally { clearTimeout(t); }
  }
  function authHeaders(client) {
    const h = { "X-Yandex-Music-Client": client || API_CLIENT, "Accept-Language": "ru" };
    const tok = get("token");
    if (tok) h.Authorization = "OAuth " + tok;
    return h;
  }
  const j = (obj, status = 200) => ({ status, type: "application/json; charset=utf-8", body: JSON.stringify(obj) });
  const txt = (s, status = 200) => ({ status, type: "text/plain; charset=utf-8", body: s });

  // ---------------------------------------------------------------- подписи
  function md5(str) {
    const b = new TextEncoder().encode(str);
    const K = new Uint32Array(64), S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
    for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296);
    const len = b.length, n = ((len + 8) >> 6) + 1, w = new Uint32Array(n * 16);
    for (let i = 0; i < len; i++) w[i >> 2] |= b[i] << ((i % 4) * 8);
    w[len >> 2] |= 0x80 << ((len % 4) * 8);
    w[n * 16 - 2] = (len * 8) >>> 0;
    w[n * 16 - 1] = Math.floor(len / 536870912) >>> 0;
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    for (let o = 0; o < w.length; o += 16) {
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        const tmp = D; D = C; C = B;
        const x = (A + F + K[i] + w[o + g]) >>> 0, s = S[(i >> 4) * 4 + (i % 4)];
        B = (B + ((x << s) | (x >>> (32 - s)))) >>> 0;
        A = tmp;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    return [a0, b0, c0, d0].map(v => Array.from({ length: 4 }, (_, i) => ((v >>> (i * 8)) & 255).toString(16).padStart(2, "0")).join("")).join("");
  }
  async function hmacB64(key, msg) {
    const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(msg)));
    let s = ""; sig.forEach(x => { s += String.fromCharCode(x); });
    return btoa(s);
  }

  // ---------------------------------------------------------------- текст песни (как LocalServer.lyrics)
  const LYRICS_SIGN_KEY = "p93jhgh689SBReK6ghtw62";
  let lyricsWay = -1;
  async function lyrics(rawId, format) {
    const id = String(rawId || "").replace(/:.*$/, ""), fmt = String(format).toUpperCase() === "LRC" ? "LRC" : "TEXT";
    if (!/^\d+$/.test(id)) return { error: "bad id" };
    const ways = [0, 1, 2, 3, 4, 5, 6, 7];
    if (lyricsWay >= 0) ways.unshift(...ways.splice(lyricsWay, 1));
    let lastErr = "";
    for (const way of ways) {
      const ts = Math.floor(Date.now() / 1000);
      let sign = await hmacB64(way & 1 ? DESKTOP_SIGN_KEY : LYRICS_SIGN_KEY, id + ts);
      if (way & 2) sign = sign.slice(0, -1);
      const r = await http("GET", `${API}/tracks/${id}/lyrics?format=${fmt}&timeStamp=${ts}&sign=${encodeURIComponent(sign)}`, { headers: authHeaders(way & 4 ? DESKTOP_CLIENT : undefined) });
      if (r.status === 404) return { none: true };
      if (r.status !== 200) { lastErr = "HTTP " + r.status; continue; }
      const b = await r.json(), dl = deepFind(b, "downloadUrl");
      if (!dl) return { none: true };
      lyricsWay = way;
      const t = await fetch(dl);
      if (!t.ok) return { error: "Яндекс не отдал текст песни (HTTP " + t.status + ")" };
      return { format: fmt, text: await t.text() };
    }
    log("текст песни", "трек " + id + ": " + lastErr);
    return { error: "Яндекс не отдал текст песни (" + lastErr + ")" };
  }

  // ---------------------------------------------------------------- ссылки на треки
  const linkCache = new Map(), lastTrackInfo = new Map();
  function quality() {
    const q = get("quality") || "hq";
    return /^(nq|hq|lossless)$/.test(q) ? q : "hq";
  }
  function deepFind(o, key) {
    if (!o || typeof o !== "object") return undefined;
    if (key in o) return o[key];
    for (const v of Object.values(o)) { const r = deepFind(v, key); if (r !== undefined) return r; }
    return undefined;
  }
  async function resolveDownloadInfo(id, maxRate) {
    const r = await http("GET", `${API}/tracks/${encodeURIComponent(id)}/download-info`, { headers: authHeaders() });
    if (r.status !== 200) return null;
    const list = (await r.json()).result || [];
    let best = null, bestRate = -1;
    for (const o of list) {
      if (o.codec !== "mp3" || o.preview) continue;
      const br = +o.bitrateInKbps || 0;
      const better = bestRate < 0 || (br <= maxRate ? (bestRate > maxRate || br > bestRate) : (bestRate > maxRate && br < bestRate));
      if (better) { bestRate = br; best = o.downloadInfoUrl; }
    }
    if (!best) return null;
    const x = await http("GET", best, { headers: authHeaders() });
    if (x.status !== 200) return null;
    const xml = await x.text();
    const tag = t => (xml.match(new RegExp(`<${t}>([^<]*)</${t}>`)) || [])[1];
    const host = tag("host"), path = tag("path"), ts = tag("ts"), s = tag("s");
    if (!host || !path || !ts || !s) return null;
    return { url: `${CDN}://${host}/get-mp3/${md5(SIGN_SALT + path.slice(1) + s)}/${ts}${path}`, mime: "audio/mpeg", method: "download-info", codec: "mp3", bitrate: bestRate };
  }
  async function resolveFileInfo(id, q, codecs) {
    const ts = Math.floor(Date.now() / 1000), transport = "raw";
    let sign = await hmacB64(DESKTOP_SIGN_KEY, ts + id + q + codecs.replace(/,/g, "") + transport);
    sign = sign.slice(0, -1);
    const u = `${API}/get-file-info?ts=${ts}&trackId=${encodeURIComponent(id)}&quality=${q}&codecs=${encodeURIComponent(codecs)}&transports=${transport}&sign=${encodeURIComponent(sign)}`;
    const r = await http("GET", u, { headers: authHeaders(DESKTOP_CLIENT) });
    if (r.status !== 200) return null;
    const b = await r.json();
    let url = deepFind(b, "url");
    if (!url) { const us = deepFind(b, "urls"); url = Array.isArray(us) ? us[0] : null; }
    if (!url) return null;
    const tr = deepFind(b, "transport");
    if (tr && tr !== "raw") return null; // зашифрованный вариант не используем
    const codec = deepFind(b, "codec") || "?";
    const mime = codec === "flac" ? "audio/flac" : /mp4$/.test(codec) ? "audio/mp4" : /aac/.test(codec) ? "audio/aac" : "audio/mpeg";
    return { url, mime, method: "get-file-info " + q, codec, bitrate: +deepFind(b, "bitrate") || 0 };
  }
  async function resolve(id, force) {
    const q = quality(), key = id + "|" + q;
    const c = linkCache.get(key);
    if (!force && c && Date.now() - c.t < 10 * 60 * 1000) { lastTrackInfo.set(key, c.link); return c.link; }
    let link = null;
    if (q === "lossless") {
      try { link = await resolveFileInfo(id, "lossless", "flac,flac-mp4,aac-mp4,he-aac-mp4,aac,he-aac,mp3"); } catch (e) { }
      if (!link) log("качество", `трек ${id}: FLAC недоступен, играю MP3`);
    }
    if (!link) { try { link = await resolveDownloadInfo(id, q === "nq" ? 192 : 1000); } catch (e) { } }
    if (!link) link = await resolveFileInfo(id, q === "nq" ? "nq" : "hq", "mp3,aac,he-aac");
    if (!link) throw new Error("Трек недоступен");
    linkCache.set(key, { t: Date.now(), link });
    lastTrackInfo.set(key, link); // по качеству — иначе после переключения окно показывало битрейт прошлого выбора
    return link;
  }

  // ---------------------------------------------------------------- метки ИИ
  async function aiLevel(id) {
    const cache = get("aiCache2") || {};
    if (id in cache) return cache[id];
    let lvl = "?";
    try {
      const r = await http("GET", `${API}/tracks/${encodeURIComponent(id)}/credits`, { headers: authHeaders() });
      if (r.status === 200) {
        const b = await r.json();
        const cr = (b.result && b.result.credits) || [];
        const ai = cr.find(x => /Использование ИИ|AI usage/i.test(x.title || ""));
        if (!ai) lvl = "";
        else {
          const v = (ai.value || "").toLowerCase().trim();
          // «Не использовался», «Нет», «None» — метки ИИ нет
          lvl = !v || /^не |^нет$|^no|not used|without/.test(v) ? "" : /возможно|maybe|possibly/.test(v) ? "maybe" : /частично|partial/.test(v) ? "partial" : "full";
        }
      }
    } catch (e) { }
    if (lvl !== "?") {
      const c2 = get("aiCache2") || {};
      const keys = Object.keys(c2);
      if (keys.length > 8000) keys.slice(0, 2000).forEach(k => delete c2[k]);
      c2[id] = lvl;
      put("aiCache2", c2);
    }
    return lvl;
  }
  async function aiLabels(ids) {
    const out = {};
    const list = [...new Set(ids.map(x => x.trim()).filter(x => /^\d{1,15}$/.test(x)))].slice(0, 200);
    for (let i = 0; i < list.length; i += 8) {
      const part = list.slice(i, i + 8);
      const res = await Promise.all(part.map(aiLevel));
      part.forEach((id, k) => { out[id] = res[k]; });
    }
    return out;
  }

  // ---------------------------------------------------------------- радио
  const isPlaylistUrl = (u, type) => /\.(m3u|pls)(\?.*)?$/i.test(u) || /mpegurl|scpls|x-scpls/i.test(type || "") && !/\.m3u8(\?.*)?$/i.test(u);
  function playlistStream(base, text) {
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim();
      const m = l.match(/^File\d+=(.+)$/i);
      const cand = m ? m[1].trim() : (!l.startsWith("#") && /^https?:\/\//i.test(l) ? l : null);
      if (cand) { try { return new URL(cand, base).toString(); } catch (e) { } }
    }
    return null;
  }
  async function radioCheck(url, depth = 0) {
    if (!/^https?:\/\/\S+$/i.test(url || "")) return { ok: false, error: "Нужна ссылка http(s)://" };
    const t0 = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 8000);
    try {
      const r = await fetch(url, { headers: { "Icy-MetaData": "1" }, signal: ac.signal, credentials: "omit", cache: "no-store" });
      const type = r.headers.get("content-type") || "";
      if (r.status >= 400) return { ok: false, code: r.status, error: r.status === 404 ? "не вещает (канал не найден на сервере)" : "HTTP " + r.status };
      if (/\.m3u8(\?.*)?$/i.test(url) || /vnd\.apple\.mpegurl/i.test(type)) {
        const body = await r.text();
        if (!/#EXTM3U/.test(body)) return { ok: false, error: "не похоже на HLS" };
        return { ok: true, code: 200, type: "HLS", name: null, bitrate: null, ms: Date.now() - t0 };
      }
      if (isPlaylistUrl(url, type) && depth < 3) {
        const stream = playlistStream(url, await r.text());
        if (!stream) return { ok: false, error: "В плейлисте нет ссылки на поток" };
        const x = await radioCheck(stream, depth + 1);
        return Object.assign({ stream }, x);
      }
      ac.abort();
      return { ok: true, code: r.status, type, name: r.headers.get("icy-name"), bitrate: r.headers.get("icy-br"), ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, error: "нет связи: " + (e.name === "AbortError" ? "нет ответа" : e.message) };
    } finally { clearTimeout(timer); }
  }
  // «сейчас играет»: читаем поток до первого блока ICY-метаданных
  const nowCache = new Map();
  async function radioNow(url) {
    const c = nowCache.get(url);
    if (c && Date.now() - c.t < 12000) return c.title;
    let title = null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 10000);
    try {
      const r = await fetch(url, { headers: { "Icy-MetaData": "1" }, signal: ac.signal, credentials: "omit", cache: "no-store" });
      const metaint = +r.headers.get("icy-metaint");
      if (metaint > 0 && r.body) {
        const rd = r.body.getReader();
        let buf = new Uint8Array(0);
        while (buf.length < metaint + 1 + 16 * 255) {
          const { value, done } = await rd.read();
          if (done) break;
          const nb = new Uint8Array(buf.length + value.length); nb.set(buf); nb.set(value, buf.length); buf = nb;
          if (buf.length > metaint && buf.length >= metaint + 1 + buf[metaint] * 16) break;
        }
        if (buf.length > metaint) {
          const meta = buf.slice(metaint + 1, metaint + 1 + buf[metaint] * 16);
          let s;
          try { s = new TextDecoder("utf-8", { fatal: true }).decode(meta); } catch (e) { s = new TextDecoder("windows-1251").decode(meta); }
          const m = s.match(/StreamTitle='(.*?)';/);
          if (m && m[1].trim()) title = m[1].trim();
        }
      }
    } catch (e) { }
    finally { clearTimeout(timer); ac.abort(); }
    nowCache.set(url, { t: Date.now(), title });
    return title;
  }

  // ---------------------------------------------------------------- обновления
  // 1.10.2 < 1.11.0-beta.1 < 1.11.0-beta.2 < 1.11.0
  const cmp = (a, b) => {
    a = String(a).replace(/^v/, ""); b = String(b).replace(/^v/, "");
    const x = a.split("-")[0].split(".").map(n => parseInt(n, 10) || 0), y = b.split("-")[0].split(".").map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
    const ap = a.includes("-"), bp = b.includes("-");
    if (ap !== bp) return ap ? -1 : 1;
    return ap ? (parseInt(a.replace(/^[^-]*-\D*/, ""), 10) || 0) - (parseInt(b.replace(/^[^-]*-\D*/, ""), 10) || 0) : 0;
  };
  async function checkUpdate() {
    try {
      const beta = get("betaUpdates") === "1"; // бета-канал: самый свежий выпуск, включая бета-версии
      const r = await http("GET", `${GH}/repos/anridro/qwidamp/releases${beta ? "?per_page=1" : "/latest"}`, { headers: { Accept: "application/vnd.github+json" } });
      if (r.status !== 200) throw new Error("GitHub ответил HTTP " + r.status);
      let b = await r.json();
      if (Array.isArray(b)) b = b[0] || {};
      const latest = String(b.tag_name || "").replace(/^v/, "");
      const want = IS_FIREFOX ? /-firefox\.(xpi|zip)$/ : /-chrome\.zip$/;
      const asset = (b.assets || []).find(a => want.test(a.name));
      put("updateChecked", String(Date.now()));
      return { current: VERSION, latest, newer: !!latest && cmp(latest, VERSION) > 0, apkUrl: asset ? asset.browser_download_url : null, pageUrl: b.html_url || REPO + "/releases", notes: b.body || "", beta: latest.includes("-") };
    } catch (e) {
      log("обновления", e.message);
      return { error: "Не удалось проверить обновления: " + e.message };
    }
  }

  // ---------------------------------------------------------------- самодиагностика
  async function probe(url, headers) {
    const t = Date.now();
    try { const r = await http("GET", url, { headers, timeout: 10000 }); return `HTTP ${r.status}, ${Date.now() - t} мс`; }
    catch (e) { return `ОШИБКА: ${e.message} (${Date.now() - t} мс)`; }
  }
  async function selfTest(track, part) {
    const all = !part;
    let s = "";
    if (all || part === "head") {
      s += `Qwidamp ${VERSION} (расширение ${BROWSER})\nБраузер: ${navigator.userAgent}\nВремя: ${now()}\n`;
    }
    if (all || part === "yandex") {
      s += "\n— Яндекс Музыка\n";
      const tok = get("token");
      s += "Вход: " + (tok ? "выполнен" : "НЕ ВЫПОЛНЕН") + "\n";
      const t = Date.now();
      try {
        const r = await http("GET", `${API}/account/status`, { headers: authHeaders() });
        const b = await r.text();
        s += `API (account/status): ${r.status === 200 ? "ok" : "HTTP " + r.status}, ${Date.now() - t} мс${r.status === 401 ? " — токен не принят, нужно войти заново" : ""}\n`;
        if (r.status === 200) s += "Яндекс Плюс: " + (/"hasPlus"\s*:\s*true/.test(b) ? "есть" : "НЕТ — Яндекс отдаёт только отрывки") + "\n";
      } catch (e) { s += `API (account/status): ОШИБКА: ${e.message}\n`; }
      s += "Сервер входа (oauth.yandex.ru): " + await probe(OAUTH + "/") + "\n";
      if (track && /^[0-9a-zA-Z:_\-]+$/.test(track)) {
        const t1 = Date.now();
        try {
          const l = await resolve(track, true);
          s += `Качество: выбрано ${get("quality") || "hq"}\nТрек ${track}: ссылка получена (${l.method}, ${l.codec} ${l.bitrate} кбит/с, сервер ${new URL(l.url).host}), ${Date.now() - t1} мс\n`;
          const t2 = Date.now();
          const r = await http("GET", l.url, { headers: { Range: "bytes=0-1023" } });
          s += `Аудиопоток: HTTP ${r.status}${r.status === 206 || r.status === 200 ? " ok" : " ОШИБКА"}, ${Date.now() - t2} мс\n`;
        } catch (e) { s += `Трек ${track}: ОШИБКА: ${e.message}\n`; }
      } else s += "Трек: не проверялся (ничего не играет)\n";
    }
    if (all || part === "nas") s += "\n— Сетевые папки (NAS)\nВ браузере недоступны (браузер не умеет SMB)\n";
    if (all || part === "radio") {
      const rc = await radioCheck("https://hls-01-radiorecord.hostingradio.ru/record-party/96/playlist.m3u8");
      s += "\n— Радио\nРадио Record (Party 24/7): " + (rc.ok ? `в эфире, ${rc.ms} мс` : (rc.error || "не вещает")) + "\n";
    }
    if (all || part === "updates") {
      s += "\n— Обновления\nGitHub: " + await probe(GH + "/repos/anridro/qwidamp") + "\n";
      s += IS_FIREFOX ? "Firefox обновляет подписанное расширение сам\n" : "Chrome: новую версию нужно поставить вручную (⚙ → Обновления)\n";
      const c = get("updateChecked");
      s += "Последняя проверка: " + (c ? now(+c) : "не было") + "\n";
    }
    if (all || part === "journal") {
      const lines = logLines();
      s += `\n— Журнал ошибок (${lines.length}, новые сверху)\n` + lines.slice(0, 25).join("\n") + (lines.length ? "\n" : "");
    }
    return s;
  }

  // ---------------------------------------------------------------- маршруты /api/…
  function form(body) { const p = new URLSearchParams(typeof body === "string" ? body : ""); return k => p.get(k); }

  async function api(method, path, query, body, ctype) {
    const q = new URLSearchParams(query || "");
    const f = form(body);
    switch (path) {
      case "/api/lyrics": return j(await lyrics(q.get("id"), q.get("format")));
      case "/api/status": return j({ loggedIn: !!get("token") });
      case "/api/login/start": {
        let dev = get("device_id");
        if (!dev) { dev = Math.random().toString(16).slice(2, 12); put("device_id", dev); }
        const r = await http("POST", OAUTH + "/device/code", { headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `client_id=${CLIENT_ID}&device_id=${encodeURIComponent(dev)}&device_name=${encodeURIComponent("Qwidamp (" + BROWSER + ")")}` });
        return { status: r.status, type: "application/json", body: await r.text() };
      }
      case "/api/login/poll": {
        const r = await http("POST", OAUTH + "/token", { headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=device_code&code=${encodeURIComponent(f("device_code") || "")}&client_id=${CLIENT_ID}&client_secret=${CLIENT_SECRET}` });
        const b = await r.text();
        let o = {}; try { o = JSON.parse(b); } catch (e) { }
        if (o.access_token) { await putNow("token", o.access_token); return j({ ok: true }); }
        if (/authorization_pending/.test(b)) return j({ pending: true });
        log("вход", b.slice(0, 300));
        return j({ error: o.error_description || b });
      }
      case "/api/login/token": {
        const t = (f("token") || "").trim();
        if (!t) return j({ error: "empty" }, 400);
        await putNow("token", t);
        return j({ ok: true });
      }
      case "/api/logout": linkCache.clear(); await putNow("token", ""); return j({ ok: true });
      case "/api/diag/log": log("интерфейс: " + (f("src") || ""), f("msg")); return j({ ok: true });
      case "/api/diag/info": return j({
        version: VERSION + " (" + BROWSER + ")", log: (get("diagLog") || []).length, crashUnseen: false, lastCrash: "",
        autoUpdate: get("autoUpdate") !== "0", updateChecked: +(get("updateChecked") || 0), updateOffered: get("updateOffered") || "",
        quality: get("quality") || "hq", losslessWifiOnly: get("losslessWifiOnly") !== "0", metered: false, lines: logLines() });
      case "/api/diag/seen": return j({ ok: true });
      case "/api/diag/clear": put("diagLog", []); return j({ ok: true });
      case "/api/diag/selftest": return txt(await selfTest(q.get("track"), q.get("part")));
      case "/api/pref": {
        const k = f("k"), v = f("v");
        if (/^(autoUpdate|updateOffered|quality|losslessWifiOnly|betaUpdates)$/.test(k || "")) { put(k, v); linkCache.clear(); }
        return j({ ok: true });
      }
      case "/api/update/check": return j(await checkUpdate());
      case "/api/skin": {
        if (method === "DELETE") { await putNow("skin", null); await ext.storage.local.remove("skin"); return j({ ok: true }); }
        let bin = "";
        const u8 = new Uint8Array(body instanceof ArrayBuffer ? body : new TextEncoder().encode(String(body || "")));
        for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        await putNow("skin", btoa(bin));
        return j({ ok: true });
      }
      case "/api/radio/check": return j(await radioCheck(q.get("u")));
      case "/api/radio/now": return j({ title: await radioNow(q.get("u") || "") });
      case "/api/fetch": {
        const u = q.get("u") || "";
        try {
          if (!/^https?:\/\/\S+$/i.test(u)) throw new Error("нужна ссылка http(s)://");
          const r = await http("GET", u);
          if (r.status >= 400) throw new Error("HTTP " + r.status);
          return txt(await r.text());
        } catch (e) { return txt(e.message, 502); }
      }
      case "/api/trackinfo": {
        const i = lastTrackInfo.get((q.get("id") || "") + "|" + (q.get("q") || quality())) || lastTrackInfo.get((q.get("id") || "") + "|" + quality());
        return j(i ? { codec: i.codec, bitrate: i.bitrate, method: i.method } : {});
      }
      case "/api/ai": return j(await aiLabels((q.get("ids") || "").split(",")));
    }
    if (path.startsWith("/api/nas/")) {
      if (path === "/api/nas/list") return j([]);
      return j({ error: "В браузере сетевые папки недоступны — слушайте NAS в Qwidamp для Windows или на Android" });
    }
    if (path.startsWith("/api/jamendo/")) {
      const sub = path.slice(13);
      if (!/^[a-z/]+$/.test(sub)) return j({}, 400);
      try {
        const r = await http("GET", `${JAM}/${sub}/?client_id=${JAMENDO_ID}&format=json${query ? "&" + query : ""}`);
        return { status: r.status, type: "application/json", body: await r.text() };
      } catch (e) {
        log("Jamendo", sub + ": " + e.message);
        return j({ headers: { status: "failed", error_message: "Нет связи с Jamendo: " + e.message } }, 502);
      }
    }
    if (path.startsWith("/api/ym/")) {
      const url = API + "/" + path.slice(8) + (query ? "?" + query : "");
      const h = authHeaders();
      if (ctype) h["Content-Type"] = ctype;
      let r;
      try { r = await http(method, url, { headers: h, body: method === "GET" ? undefined : body }); }
      catch (e) {
        log("API", `${method} /${path.slice(8)}: нет связи — ${e.message}`);
        return j({ error: { message: "Нет связи с Яндекс Музыкой: " + e.message } }, 502);
      }
      const b = await r.arrayBuffer();
      if (r.status >= 400 && !path.includes("/feedback")) log("API", `${method} /${path.slice(8)}: HTTP ${r.status} ${new TextDecoder().decode(b).slice(0, 300)}`);
      return { status: r.status, type: r.headers.get("content-type") || "application/json", body: b };
    }
    if (path === "/skin.wsz") {
      const s = get("skin");
      if (!s) return txt("no skin", 404);
      const bin = atob(s), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return { status: 200, type: "application/zip", body: u8.buffer };
    }
    return j({ error: "unknown" }, 404);
  }

  // ---------------------------------------------------------------- адреса звука: /stream, /radio, /ext → настоящий адрес
  async function media(path, query) {
    const q = new URLSearchParams(query || "");
    if (path.startsWith("/stream/")) {
      const id = decodeURIComponent(path.slice(8));
      const l = await resolve(id, q.has("retry"));
      return { url: l.url };
    }
    if (path === "/radio") {
      let u = q.get("u") || "";
      if (isPlaylistUrl(u, "")) { const c = await radioCheck(u); if (c.stream) u = c.stream; }
      return { url: u, hls: /\.m3u8(\?.*)?$/i.test(u) };
    }
    if (path === "/ext") return { url: q.get("u") || "" };
    if (path === "/nas/file") throw new Error("В браузере сетевые папки недоступны");
    throw new Error("неизвестный адрес " + path);
  }

  return { loadStore, api, media, log, VERSION, BROWSER, IS_FIREFOX, ext, get, put, checkUpdate, md5 };
})();

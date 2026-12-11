// Qwidamp в браузере, сторона интерфейса (app.html внутри окна player.html).
// Интерфейс тот же, что на Android и Windows. Здесь подменяем то, что там делает сервер приложения:
//  • fetch("/api/…") и "/skin.wsz" → запрос к серверной части расширения (player.js → backend.js);
//  • адреса звука "/stream/…", "/radio?u=…", "/ext?u=…" → настоящий адрес, который выдаёт серверная часть;
//  • localStorage → хранилище расширения (в «песочнице» Chrome своего localStorage нет).
/* global Hls, QwidampWebamp */
(() => {
  "use strict";
  const parentWin = window.parent;
  let seq = 0;
  const pending = new Map();
  const send = (type, data, transfer) => parentWin.postMessage(Object.assign({ qw: 1, type }, data || {}), "*", transfer || []);
  const rpc = (type, data, transfer) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    send(type, Object.assign({ id }, data), transfer);
  });

  window.addEventListener("message", e => {
    if (e.source !== parentWin) return;
    const m = e.data;
    if (!m || !m.qw) return;
    if (m.type === "init") return boot(m);
    if (m.type === "cmd") { try { window.qwidamp && window.qwidamp.cmd(m.cmd); } catch (err) { } return; }
    if (m.type === "toast") { try { window.qwidamp && window.qwidamp.toast(m.text); } catch (err) { } return; }
    const p = m.id && pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.error) p.reject(new Error(m.error)); else p.resolve(m);
  });

  // ---------------------------------------------------------------- localStorage
  function installStorage(snapshot) {
    const data = new Map(Object.entries(snapshot || {}));
    const ls = {
      getItem: k => (data.has(String(k)) ? data.get(String(k)) : null),
      setItem: (k, v) => { k = String(k); v = String(v); data.set(k, v); send("ls", { k, v }); },
      removeItem: k => { k = String(k); data.delete(k); send("ls", { k, v: null }); },
      clear: () => { data.clear(); send("lsclear"); },
      key: i => [...data.keys()][i] ?? null,
      get length() { return data.size; },
    };
    try { Object.defineProperty(window, "localStorage", { configurable: true, get: () => ls }); } catch (e) { }
  }

  // ---------------------------------------------------------------- fetch("/api/…")
  const root = new URL("/", location.href).href;
  const LOCAL = /^\/(api\/|skin\.wsz$)/;
  const origFetch = window.fetch.bind(window);
  async function bodyOf(b) {
    if (b == null) return undefined;
    if (typeof b === "string") return b;
    if (b instanceof URLSearchParams) return b.toString();
    if (b instanceof Blob) return await b.arrayBuffer();
    if (b instanceof ArrayBuffer) return b;
    if (ArrayBuffer.isView(b)) return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    return String(b);
  }
  window.fetch = async (input, init) => {
    init = init || {};
    const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let u;
    try { u = new URL(raw, location.href); } catch (e) { return origFetch(input, init); }
    if (!(u.href.startsWith(root) && LOCAL.test(u.pathname))) return origFetch(input, init);
    const method = (init.method || (input && input.method) || "GET").toUpperCase();
    let ctype = null;
    const h = init.headers;
    if (h) ctype = h instanceof Headers ? h.get("content-type") : (h["Content-Type"] || h["content-type"] || null);
    const body = await bodyOf(init.body);
    if (!ctype && typeof body === "string" && init.body instanceof URLSearchParams) ctype = "application/x-www-form-urlencoded";
    const r = await rpc("fetch", { method, path: u.pathname, query: u.search.slice(1), body, ctype }, body instanceof ArrayBuffer ? [body] : []);
    const nobody = r.status === 204 || r.status === 304;
    return new Response(nobody ? null : r.body, { status: r.status || 500, headers: { "Content-Type": r.ctype || "application/octet-stream" } });
  };

  // ---------------------------------------------------------------- адреса звука
  const MEDIA = /^\/(stream\/|radio$|ext$|nas\/file$)/;
  const srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "src");
  const origPlay = HTMLMediaElement.prototype.play;
  const BAD = "data:audio/x-qwidamp-error,0"; // браузер выдаст ошибку загрузки — Webamp перейдёт к следующему треку
  function dropHls(el) { if (el.__qwHls) { try { el.__qwHls.destroy(); } catch (e) { } el.__qwHls = null; } }
  Object.defineProperty(HTMLMediaElement.prototype, "src", {
    configurable: true,
    get() { return srcDesc.get.call(this); },
    set(v) {
      const s = String(v);
      let u = null;
      try { u = new URL(s, location.href); } catch (e) { }
      dropHls(this);
      if (!(u && u.href.startsWith(root) && MEDIA.test(u.pathname))) { srcDesc.set.call(this, v); return; }
      const el = this, tok = (el.__qwTok = (el.__qwTok || 0) + 1);
      el.__qwPending = rpc("media", { path: u.pathname, query: u.search.slice(1) }).then(r => {
        if (el.__qwTok !== tok) return;
        if (r.hls && !el.canPlayType("application/vnd.apple.mpegurl") && window.Hls && Hls.isSupported()) {
          const hls = new Hls({ enableWorker: false });
          el.__qwHls = hls;
          hls.on(Hls.Events.ERROR, (ev, d) => { if (d && d.fatal) { dropHls(el); srcDesc.set.call(el, BAD); } });
          hls.loadSource(r.url);
          hls.attachMedia(el);
        } else srcDesc.set.call(el, r.url);
      }).catch(err => {
        if (el.__qwTok !== tok) return;
        try { window.qwidamp && window.qwidamp.toast(err.message); } catch (e) { }
        srcDesc.set.call(el, BAD);
      });
    },
  });
  HTMLMediaElement.prototype.play = function () {
    const p = this.__qwPending;
    if (p) {
      return p.then(() => { if (this.__qwPending === p) this.__qwPending = null; return origPlay.call(this); });
    }
    return origPlay.call(this);
  };

  // ---------------------------------------------------------------- мост вместо Android
  const ms = navigator.mediaSession;
  window.QwidampNative = {
    desktop: true, ext: true, noNas: true,
    onTrack(json) {
      send("track", { json });
      try {
        const t = JSON.parse(json);
        if (ms && window.MediaMetadata) ms.metadata = new MediaMetadata({ title: t.title || "", artist: t.artist || "", album: "Qwidamp" });
      } catch (e) { }
    },
    onState(st) { send("state", { st }); if (ms) ms.playbackState = st === "PLAYING" ? "playing" : st === "PAUSED" ? "paused" : "none"; },
    onPosition() { },
    onInfo() { },
    openUrl(url) { send("openUrl", { url }); },
    copy(text) { send("copy", { text }); },
    exitApp() { send("exit"); },
    installUpdate(url) { send("openUrl", { url }); },
    download(url, name) { send("download", { url, name }); },
    keepScreenOn() { },
    setImmersive(on) { send("fullscreen", { on: !!on }); },
    fixBattery() { },
  };
  if (ms) {
    const h = (a, c) => { try { ms.setActionHandler(a, () => window.qwidamp && window.qwidamp.cmd(c)); } catch (e) { } };
    h("play", "play"); h("pause", "pause"); h("stop", "stop"); h("previoustrack", "prev"); h("nexttrack", "next");
  }

  // ---------------------------------------------------------------- запуск интерфейса
  let booted = false;
  function boot(m) {
    if (booted) return;
    booted = true;
    installStorage(m.ls);
    window.Webamp = QwidampWebamp.default || QwidampWebamp;
    const s = document.createElement("script");
    s.src = "app.js";
    document.body.appendChild(s);
  }
  send("ready");
})();

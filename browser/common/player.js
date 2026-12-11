// Qwidamp в браузере, окно плеера: связывает интерфейс (app.html) с серверной частью (backend.js).
/* global QB */
(async () => {
  "use strict";
  const ext = QB.ext;
  const frame = document.getElementById("app");
  const post = (m, transfer) => frame.contentWindow.postMessage(Object.assign({ qw: 1 }, m), "*", transfer || []);
  const toBuf = b => (b instanceof ArrayBuffer ? b : new TextEncoder().encode(b == null ? "" : String(b)).buffer);
  const loaded = QB.loadStore();
  let ls = {};
  let lsT = null;
  const saveLs = () => { clearTimeout(lsT); lsT = setTimeout(() => QB.put("ls", ls), 200); };
  // слушаем сразу: интерфейс может прислать «готов» раньше, чем загрузятся настройки
  window.addEventListener("message", e => { onMessage(e); });
  await loaded;
  ls = QB.get("ls") || {};

  // Звук и обложки грузятся напрямую с серверов Яндекса, Jamendo и радиостанций. Визуализатору и эквалайзеру
  // Webamp нужен доступ к звуку (CORS), поэтому только для запросов этой вкладки добавляем разрешающий заголовок.
  const rulesReady = (async () => { try {
    const tab = ext.tabs && ext.tabs.getCurrent ? await ext.tabs.getCurrent() : null;
    if (tab && ext.declarativeNetRequest) {
      const old = await ext.declarativeNetRequest.getSessionRules();
      await ext.declarativeNetRequest.updateSessionRules({
        removeRuleIds: old.map(r => r.id),
        addRules: [
          { id: 1, priority: 1, action: { type: "modifyHeaders", responseHeaders: [{ header: "Access-Control-Allow-Origin", operation: "set", value: "*" }] },
            condition: { tabIds: [tab.id], resourceTypes: ["media", "xmlhttprequest", "image", "other"] } },
          // Яндексу незачем видеть адрес расширения — запросы как у приложения
          { id: 2, priority: 1, action: { type: "modifyHeaders", requestHeaders: [{ header: "Origin", operation: "remove" }] },
            condition: { tabIds: [tab.id], requestDomains: ["yandex.ru", "yandex.net"], resourceTypes: ["xmlhttprequest", "media", "other"] } },
        ],
      });
    }
  } catch (e) { QB.log("расширение", "правила для звука: " + e.message); } })();


  async function onMessage(e) {
    if (e.source !== frame.contentWindow) return;
    await loaded;
    const m = e.data;
    if (!m || !m.qw) return;
    switch (m.type) {
      case "ready":
        post({ type: "init", ls });
        return;
      case "ls":
        if (m.v == null) delete ls[m.k]; else ls[m.k] = m.v;
        saveLs();
        return;
      case "lsclear":
        ls = {}; saveLs();
        return;
      case "fetch": {
        let r;
        try { r = await QB.api(m.method, m.path, m.query, m.body, m.ctype); }
        catch (err) {
          QB.log("расширение", `${m.method} ${m.path}: ${err.message}`);
          r = { status: 500, type: "application/json", body: JSON.stringify({ error: err.message }) };
        }
        const buf = toBuf(r.body);
        post({ id: m.id, status: r.status, ctype: r.type, body: buf }, [buf]);
        return;
      }
      case "media": {
        await rulesReady;
        try { const r = await QB.media(m.path, m.query); post(Object.assign({ id: m.id }, r)); }
        catch (err) { post({ id: m.id, error: err.message }); }
        return;
      }
      case "track":
        try { const t = JSON.parse(m.json); document.title = (t.title ? t.title + (t.artist ? " — " + t.artist : "") + " · " : "") + "Qwidamp"; } catch (err) { }
        return;
      case "openUrl":
        if (/^https?:\/\//i.test(m.url || "")) ext.tabs.create({ url: m.url });
        return;
      case "copy":
        try { await navigator.clipboard.writeText(m.text || ""); } catch (err) { }
        return;
      case "download":
        try {
          const name = String(m.name || "track.mp3").replace(/[\\/:*?"<>|\r\n]/g, "_");
          await ext.downloads.download({ url: m.url, filename: "Qwidamp/" + name, saveAs: false });
          post({ type: "toast", text: "Скачиваю в «Загрузки/Qwidamp»: " + name });
        } catch (err) { post({ type: "toast", text: "Не скачалось: " + err.message }); }
        return;
      case "fullscreen":
        try {
          if (m.on && !document.fullscreenElement) await frame.requestFullscreen();
          else if (!m.on && document.fullscreenElement) await document.exitFullscreen();
        } catch (err) { }
        return;
      case "exit":
        window.close();
        return;
    }
  }
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) post({ type: "cmd", cmd: "unimmersive" }); });

  // размер окна запоминаем — в следующий раз откроется таким же
  let bT = null;
  window.addEventListener("resize", () => {
    clearTimeout(bT);
    bT = setTimeout(() => QB.put("winBounds", { width: window.outerWidth, height: window.outerHeight, left: window.screenX, top: window.screenY }), 500);
  });
})();

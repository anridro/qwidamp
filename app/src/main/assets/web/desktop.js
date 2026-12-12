// Qwidamp для компьютера (Windows): заменяет мост Android (window.QwidampNative).
// Подключается сервером приложения только в программе для компьютера.
(function () {
  "use strict";
  const call = (fn, arg) => fetch("/api/native", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ fn, arg: arg == null ? "" : String(arg) }).toString(),
  }).then(r => r.json()).catch(() => ({}));
  const cmd = c => { try { window.qwidamp && window.qwidamp.cmd(c); } catch (e) { } };
  // своё окно Qwidamp (WebView2): окном управляет оно само — перетаскивание, размер, развернуть, кнопки на панели задач
  const wv = window.chrome && window.chrome.webview;
  const host = m => { try { wv.postMessage(m); } catch (e) { } };
  const ms = navigator.mediaSession;

  // Медиаклавиши клавиатуры и плашка Windows с обложкой — через Media Session
  if (ms) {
    const h = (a, f) => { try { ms.setActionHandler(a, f); } catch (e) { } };
    h("play", () => cmd("play"));
    h("pause", () => cmd("pause"));
    h("stop", () => cmd("stop"));
    h("previoustrack", () => cmd("prev"));
    h("nexttrack", () => cmd("next"));
    h("seekbackward", () => { try { webamp.seekToTime(Math.max(0, webamp.store.getState().media.timeElapsed - 10)); } catch (e) { } });
    h("seekforward", () => { try { webamp.seekToTime(webamp.store.getState().media.timeElapsed + 10); } catch (e) { } });
    h("seekto", d => { try { webamp.seekToTime(d.seekTime); } catch (e) { } });
  }
  let wake = null;
  // программа ждёт этих сигналов: нет их полторы минуты — окно закрыто, программа завершается
  call("ping");
  setInterval(() => call("ping"), 20000);

  // ---- трей: команды из меню у значка (раз в 0,7 с) и что сейчас играет
  let lastState = "", lastLiked = "", nowYandex = false;
  setInterval(() => { call("poll").then(r => { if (r && r.cmd) cmd(r.cmd); }); }, 700);
  // позиция, длина трека и громкость — раз в секунду для мини-панели у часов (только если что-то поменялось)
  let lastPos = "";
  setInterval(() => {
    try {
      const m = webamp.store.getState().media;
      const p = [Math.round((m.timeElapsed || 0) * 10) / 10, isFinite(m.length) && m.length > 0 ? Math.round(m.length) : -1, Math.round(m.volume)].join(",");
      if (p !== lastPos) { lastPos = p; call("pos", p); }
    } catch (e) { }
  }, 1000);
  // окно свернули кнопкой Windows — программа уберёт его в трей (если так настроено)
  document.addEventListener("visibilitychange", () => call(document.visibilityState === "hidden" ? "minimized" : "shown"));

  // размер и положение окна — программа запустит окно с ними в следующий раз
  let geoT = null, lastGeo = "";
  function saveGeom() {
    if (wv) return; // своё окно само запоминает размер и положение
    if (document.fullscreenElement || !outerWidth || !outerHeight) return; // полноэкранный визуал не запоминаем
    // свёрнутое окно Windows уносит за край (−32000) и сжимает — такое не запоминаем, иначе окно откроется крошечным
    if (document.visibilityState === "hidden" || screenX < -10000 || screenY < -10000 || outerWidth < 250 || outerHeight < 200) return;
    // развёрнутое окно в Windows: на весь экран и чуть заходит за край (screenX ≈ −8)
    const max = screenX <= 0 && screenY <= 0 && outerWidth >= screen.availWidth && outerHeight >= screen.availHeight;
    const g = [Math.round(screenX), Math.round(screenY), Math.round(outerWidth), Math.round(outerHeight), max ? 1 : 0].join(",");
    if (g === lastGeo) return;
    lastGeo = g;
    call("geom", g);
  }
  // размер страницы — программе, чтобы спрятать заголовок окна ровно по краю страницы
  const sendViewport = () => call("viewport", innerWidth + "," + innerHeight + "," + devicePixelRatio);
  sendViewport();
  addEventListener("resize", () => { sendViewport(); clearTimeout(geoT); geoT = setTimeout(saveGeom, 600); });
  setInterval(saveGeom, 3000); // перемещение окна событий не даёт — сверяем раз в 3 с
  addEventListener("pagehide", saveGeom);

  window.QwidampNative = {
    desktop: true,
    onTrack(json) {
      if (!ms || !window.MediaMetadata) return;
      try {
        const t = JSON.parse(json);
        document.title = (t.title ? t.title + (t.artist ? " — " + t.artist : "") + " · " : "") + "Qwidamp";
        call("track", (nowYandex ? "1" : "0") + "\n" + (t.title ? t.title + (t.artist ? " — " + t.artist : "") : ""));
        ms.metadata = new MediaMetadata({ title: t.title || "", artist: t.artist || "", album: "Qwidamp",
          artwork: t.cover ? [{ src: t.cover, sizes: "400x400", type: "image/jpeg" }] : [] });
      } catch (e) { }
    },
    onState(st) {
      if (ms) ms.playbackState = st === "PLAYING" ? "playing" : st === "PAUSED" ? "paused" : "none";
      if (st !== lastState) { lastState = st; call("state", st); if (wv) host("state:" + st); } // подписи меню у значка и кнопки на панели задач
    },
    onPosition(pos, dur) {
      if (!ms || !ms.setPositionState) return;
      try { if (dur > 0) ms.setPositionState({ duration: dur, position: Math.min(pos, dur), playbackRate: 1 }); } catch (e) { }
    },
    onInfo(json) {
      try {
        const i = JSON.parse(json);
        nowYandex = /Яндекс|Моя волна/.test(i.source || "");
        const v = (i.liked ? "1" : "0") + "," + (nowYandex ? "1" : "0");
        if (v !== lastLiked) { lastLiked = v; call("liked", v); }
      } catch (e) { }
    },
    // окно без заголовка и трей
    hostWindow: !!wv,
    windowDrag(mode) { if (wv) host(mode === "move" ? "drag" : "resize:" + mode); else call("drag", mode); },
    windowDragEnd() { if (!wv) call("dragEnd"); },
    maximize() { if (wv) host("max"); else call("maximize"); },
    setFrame(on) { if (wv) host("frame:" + (on ? 1 : 0)); },
    minimize() { call("minimize"); },
    hideToTray() { call("hide"); },
    openUrl(url) { call("openUrl", url); },
    copy(text) { if (navigator.clipboard) navigator.clipboard.writeText(text).catch(() => { }); },
    exitApp() { saveGeom(); call("exit"); setTimeout(() => window.close(), 300); },
    installUpdate(url, ver) {
      if (window.qwidamp && window.qwidamp.toast) window.qwidamp.toast("Скачиваю Qwidamp " + (ver || "") + "… программа перезапустится сама");
      call("installUpdate", url).then(r => {
        if (r && r.error && window.qwidamp) window.qwidamp.toast("Обновление: " + r.error);
      });
    },
    download(url, name, title) {
      call("download", url + "\n" + name).then(r => {
        if (window.qwidamp && window.qwidamp.toast) window.qwidamp.toast(r && r.error ? "Не скачалось: " + r.error : "Скачиваю: " + (title || name) + "…");
      });
    },
    openMusicDir() { call("openMusicDir"); },
    // в программе для компьютера экран и батарея не нужны — оставляем пустыми
    keepScreenOn(on) {
      try {
        if (on && navigator.wakeLock) navigator.wakeLock.request("screen").then(w => { wake = w; }).catch(() => { });
        else if (wake) { wake.release(); wake = null; }
      } catch (e) { }
    },
    setImmersive(on) {
      try {
        if (on && !document.fullscreenElement) document.documentElement.requestFullscreen();
        else if (!on && document.fullscreenElement) document.exitFullscreen();
      } catch (e) { }
    },
    fixBattery() { },
  };
  // Esc выходит из полноэкранного режима визуализации — синхронизируем кнопку
  document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement && window.qwidamp && window.qwidamp.cmd) { try { window.qwidamp.cmd("unimmersive"); } catch (e) { } }
  });
})();

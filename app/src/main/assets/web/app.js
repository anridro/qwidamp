/* Qwidamp — Яндекс Музыка в Webamp.
 * Запросы к API идут через локальный сервер приложения: /api/ym/<метод> → api.music.yandex.net/<метод>.
 * Звук — /stream/<id трека>. Методы API — по MarshalX/yandex-music-api и acherkashin/yandex-music-open-api. */
(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const native = window.QwidampNative || null;
  const DESKTOP = !!(native && native.desktop);
  // сборка из F-Droid: обновления ставит F-Droid, своя проверка и установка выключены
  const FDROID = !!(native && typeof native.selfUpdate === "function" && native.selfUpdate() === false); // программа для компьютера (Windows) или расширение браузера
  const DEVICE = DESKTOP ? "компьютере" : "телефоне";
  const app = $("#app"), list = $("#list"), head = $("#listhead");

  const S = {
    uid: null, plus: false, likes: new Set(),
    tab: "wave", mode: "lib",
    queue: [],           // треки Яндекса в том же порядке, что и плейлист Webamp
    source: null,        // откуда текущая очередь: {kind:'wave'|'list', ...}
    wave: { batchId: null, loading: false, mood: localStorage.getItem("waveMood") || "all",
      activity: localStorage.getItem("waveAct") || "", diversity: localStorage.getItem("waveDiv") || "default", language: localStorage.getItem("waveLang") || "any", station: "user:onyourwave", name: "Моя волна" },
    shown: [],           // треки текущего списка на экране
    aiMode: localStorage.getItem("aiMode") || "skip", // off | mark | skipSure | skip
    ai: new Map(),       // id трека → "full" | "partial" | "maybe" | "" (без метки)
  };

  // ---------------------------------------------------------------- сеть
  async function api(path, opts = {}) {
    const init = { method: opts.method || "GET", headers: {} };
    if (opts.form) {
      init.method = opts.method || "POST";
      init.headers["Content-Type"] = "application/x-www-form-urlencoded";
      init.body = new URLSearchParams(opts.form).toString();
    } else if (opts.json) {
      init.method = opts.method || "POST";
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(opts.json);
    }
    const r = await fetch("/api/ym/" + path.replace(/^\//, ""), init);
    let data = null;
    try { data = await r.json(); } catch (e) { /* не JSON */ }
    if (r.status === 401 || r.status === 403) { if (!S.guest) showLogin(); throw new Error(S.guest ? "Нужен вход в Яндекс Музыку (⚙ → Войти)" : "Нужно войти заново"); }
    if (!r.ok) throw new Error((data && data.error && (data.error.message || data.error.name)) || ("Ошибка " + r.status));
    return data ? data.result : null;
  }
  const post = (path, body) => fetch(path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body || {}).toString() }).then(r => r.json());

  function toast(text, ms = 2500) {
    const t = $("#toast"); t.textContent = text; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), ms);
  }

  // ---------------------------------------------------------------- треки
  const artistsOf = t => (t.artists || []).map(a => a.name).join(", ") || "Неизвестный исполнитель";
  const titleOf = t => t.title + (t.version ? " (" + t.version + ")" : "");
  const cover = (t, size = "100x100") => {
    const u = t.coverUri || (t.albums && t.albums[0] && t.albums[0].coverUri) || t.ogImage;
    return u ? "https://" + u.replace("%%", size) : null;
  };
  const fmt = ms => { if (!ms) return ""; const s = Math.round(ms / 1000); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
  const playable = t => t && t.available !== false && t.id != null;
  const toWebamp = t => ({
    url: "/stream/" + encodeURIComponent(t.id) + "?q=" + (S.quality || "hq"), // качество в адресе — чтобы при смене плеер перезагрузил трек
    duration: t.durationMs ? t.durationMs / 1000 : undefined,
    metaData: { artist: artistsOf(t), title: titleOf(t), album: t.albums && t.albums[0] ? t.albums[0].title : "" },
  });
  const unwrap = items => (items || []).map(x => (x && x.track) ? x.track : x).filter(Boolean);

  async function fetchTracks(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 100) {
      const part = await api("tracks", { form: { "track-ids": ids.slice(i, i + 100).join(","), "with-positions": "false" } });
      out.push(...(part || []));
    }
    return out;
  }

  // ---------------------------------------------------------------- Webamp
  // Webamp создаёт <audio> без вставки в страницу — ошибки загрузки ловим, подписываясь при создании элемента
  const mediaErrHandlers = [];
  {
    const ce = document.createElement.bind(document);
    document.createElement = function (tag, o) {
      const el = ce(tag, o);
      if (/^(audio|video)$/i.test(String(tag))) el.addEventListener("error", e => mediaErrHandlers.forEach(f => { try { f(e); } catch (err) {} }));
      return el;
    };
  }
  const wa = new Webamp({
    initialSkin: undefined,
    windowLayout: {
      main: { position: { top: 0, left: 0 } },
      equalizer: { position: { top: 116, left: 0 }, closed: true },
      playlist: { position: { top: 116, left: 0 }, size: { extraHeight: 4, extraWidth: 0 } },
      milkdrop: { position: { top: 5000, left: 0 }, size: { extraHeight: 0, extraWidth: 0 } },
    },
    enableHotkeys: false,
    zIndex: 10,
  });
  window.webamp = wa;

  // Крестик главного окна Winamp: не прятать плеер, а спросить и закрыть всё приложение
  function askExit() {
    modal("Закрыть Qwidamp?", "Музыка остановится, приложение закроется полностью.", [
      { text: "Отмена" },
      { text: "Закрыть", cls: "danger", onClick: () => {
        try { wa.stop(); } catch (e) { }
        if (native && native.exitApp) native.exitApp(); else window.close();
      } }]);
  }
  wa.onWillClose(cancel => { cancel(); askExit(); });

  // ---------------------------------------------------------------- окно Windows без серого заголовка
  // Заголовок Edge скрыт программой; его работу делает рамка плеера: заголовок Winamp двигает окно
  // (двойной щелчок — развернуть), «_» сворачивает (или в трей), новая кнопка ▾ — в трей, «×» — выход,
  // уголок справа внизу и края — размер. В режиме визуализации — тонкая полоса сверху и кнопки справа.
  function applyFrame(on) {
    document.body.classList.toggle("frameless", !!on);
    document.body.classList.toggle("hostwin", !!native.hostWindow);
    if (on) addTrayButton();
  }
  function addTrayButton() {
    const bar = document.querySelector("#main-window #title-bar");
    if (!bar || bar.querySelector("#qw-tray")) return;
    const b = document.createElement("div");
    b.id = "qw-tray";
    b.title = "Убрать в трей (к значку у часов)";
    bar.appendChild(b);
  }
  if (DESKTOP && native.windowDrag) {
    const strip = document.createElement("div");
    strip.id = "qw-drag";
    strip.innerHTML = `<div id="qw-wc"><button data-w="tray" title="Убрать в трей">▾</button><button data-w="min" title="Свернуть">_</button><button data-w="max" title="Развернуть">□</button><button data-w="close" title="Закрыть">×</button></div>`;
    document.body.appendChild(strip);
    ["r", "b", "rb"].forEach(m => { const g = document.createElement("div"); g.className = "qw-grip qw-grip-" + m; g.dataset.m = m; document.body.appendChild(g); });
    const isBtn = t => t.closest("#option-context, #minimize, #shade, #close, #qw-tray, #qw-wc button");
    // программа двигает окно за курсором, пока страница не скажет «отпустили» (захват указателя — отпускание видно и за окном)
    function startDrag(e, mode) {
      if (!native.hostWindow) try { e.target.setPointerCapture(e.pointerId); } catch (err) { }
      native.windowDrag(mode);
      const end = () => { native.windowDragEnd(); removeEventListener("pointerup", end, true); removeEventListener("pointercancel", end, true); removeEventListener("blur", end); };
      addEventListener("pointerup", end, true); addEventListener("pointercancel", end, true); addEventListener("blur", end);
    }
    document.addEventListener("pointerdown", e => {
      if (!document.body.classList.contains("frameless") || e.button !== 0) return;
      const t = e.target;
      if (t.closest(".qw-grip")) { e.preventDefault(); e.stopPropagation(); startDrag(e, t.closest(".qw-grip").dataset.m); return; }
      if (t.closest("#qw-tray")) { e.preventDefault(); e.stopPropagation(); native.hideToTray(); return; }
      if (t.closest("#qw-wc button")) {
        e.preventDefault(); e.stopPropagation();
        const w = t.closest("button").dataset.w;
        if (w === "tray") native.hideToTray(); else if (w === "min") native.minimize(); else if (w === "max") native.maximize(); else askExit();
        return;
      }
      if ((t.closest("#main-window #title-bar") || t.closest("#qw-drag")) && !isBtn(t)) {
        e.preventDefault(); e.stopPropagation(); // Webamp не двигает своё окно внутри страницы — двигаем само окно Windows
        startDrag(e, "move");
      }
    }, true);
    document.addEventListener("dblclick", e => { // двойной щелчок по заголовку — развернуть / вернуть
      if (!document.body.classList.contains("frameless")) return;
      const t = e.target;
      if ((t.closest("#main-window #title-bar") || t.closest("#qw-drag")) && !isBtn(t)) { e.preventDefault(); e.stopPropagation(); native.maximize(); }
    }, true);
    ["mousedown", "touchstart"].forEach(ev => document.addEventListener(ev, e => {
      if (document.body.classList.contains("frameless") && e.target.closest && (e.target.closest("#qw-tray, .qw-grip, #qw-wc") || (e.target.closest("#main-window #title-bar") && !isBtn(e.target)))) e.stopPropagation();
    }, true));
    wa.onMinimize(() => native.minimize());
    new MutationObserver(() => { if (document.body.classList.contains("frameless")) addTrayButton(); }).observe(document.getElementById("webamp") || document.body, { childList: true, subtree: true });
    fetch("/api/diag/info").then(x => x.json()).then(d => applyFrame(native.hostWindow ? !d.hostFrame : !d.nativeFrame)).catch(() => applyFrame(!!native.hostWindow));
  }

  // ---------------------------------------------------------------- сенсорные меню вместо меню Webamp
  // Меню Webamp рассчитаны на мышь: подменю открываются наведением и уезжают за край экрана.
  // Перехватываем их кнопки и показываем свои меню — по-русски, крупно, пальцем.
  const waDispatch = a => wa.store.dispatch(a);
  const waState = () => wa.store.getState();
  function sheet(title, items, back) {
    let el = $("#sheet");
    if (!el) {
      el = document.createElement("div");
      el.id = "sheet";
      el.innerHTML = `<div class="sh-box"><div class="sh-head"><button class="sh-back" aria-label="Назад">‹</button><span class="sh-title"></span><button class="sh-x" aria-label="Закрыть">✕</button></div><div class="sh-list"></div></div>`;
      document.body.appendChild(el);
      el.addEventListener("click", e => { if (e.target === el) el.hidden = true; });
      $(".sh-x", el).onclick = () => { el.hidden = true; };
    }
    $(".sh-title", el).textContent = title;
    const bk = $(".sh-back", el);
    bk.hidden = !back;
    bk.onclick = back || null;
    const list = $(".sh-list", el);
    list.innerHTML = "";
    items.filter(Boolean).forEach(it => {
      if (it === "-") { list.insertAdjacentHTML("beforeend", `<div class="sh-sep"></div>`); return; }
      const b = document.createElement("button");
      b.className = "sh-item" + (it.danger ? " danger" : "") + (it.disabled ? " off" : "");
      b.innerHTML = `<span class="sh-check">${it.checked === true ? "✓" : it.checked === false ? "" : ""}</span><span class="sh-label">${esc(it.label)}</span>${it.hint ? `<span class="sh-hint">${esc(it.hint)}</span>` : ""}${it.sub ? `<span class="sh-more">›</span>` : ""}`;
      b.onclick = async () => {
        b.classList.add("tap");
        setTimeout(() => b.classList.remove("tap"), 180);
        if (it.disabled) { if (it.why) toast(it.why); return; }
        if (it.sub) return sheet(it.label, typeof it.sub === "function" ? it.sub() : it.sub, () => sheet(title, items, back));
        if (!it.keep) el.hidden = true;
        try { await it.onClick(); } catch (e) { toast(e.message || String(e)); logError("меню", e && (e.stack || e.message)); }
      };
      list.appendChild(b);
    });
    el.hidden = false;
  }
  const closeSheet = () => { const el = $("#sheet"); if (el) el.hidden = true; };

  function trackCount() { return waState().playlist.trackOrder.length; }
  function selectedIds() { return [...(waState().playlist.selectedTracks || [])]; }
  function seekBy(sec) { const m = waState().media; wa.seekToTime(Math.max(0, (m.timeElapsed || 0) + sec)); }
  function skipBy(n) {
    const order = waState().playlist.trackOrder, cur = waState().playlist.currentTrack;
    const i = Math.max(0, Math.min(order.length - 1, order.indexOf(cur) + n));
    if (order.length) playIndex(i);
  }

  function playbackItems() {
    return [
      { label: "Предыдущий", onClick: () => wa.previousTrack() },
      { label: "Играть", onClick: () => wa.play() },
      { label: "Пауза", onClick: () => wa.pause() },
      { label: "Стоп", onClick: () => wa.stop() },
      { label: "Следующий", onClick: () => wa.nextTrack() },
      "-",
      { label: "Назад на 5 секунд", keep: true, onClick: () => seekBy(-5) },
      { label: "Вперёд на 5 секунд", keep: true, onClick: () => seekBy(5) },
      { label: "На 10 треков назад", onClick: () => skipBy(-10) },
      { label: "На 10 треков вперёд", onClick: () => skipBy(10) },
      { label: "К началу списка", onClick: () => { if (trackCount()) playIndex(0); } },
      "-",
      { label: "Сведения о файле…", hint: "Alt+3", onClick: () => setTimeout(fileInfo, 50) },
      { label: "Таймер сна…", onClick: () => setTimeout(sMenu, 50) },
      "-",
      { label: "♥ Поддержать Qwidamp…", onClick: () => setTimeout(showDonate, 50) },
    ];
  }
  function skinItems() {
    return [
      { label: "Загрузить скин (.wsz)…", onClick: () => $("#skinfile").click() },
      { label: "Стандартный скин", onClick: async () => { await fetch("/api/skin", { method: "DELETE" }); location.reload(); } },
      { label: "Галерея скинов (сайт)", onClick: () => openExternal("https://skins.webamp.org/") },
    ];
  }
  function mainMenu() {
    const m = waState().media;
    const eqOpen = !!(waState().windows.genWindows.equalizer || {}).open;
    sheet("Меню Qwidamp", [
      { label: "О Qwidamp (GitHub)", onClick: () => openExternal("https://github.com/anridro/qwidamp") },
      "-",
      { label: "Воспроизведение", sub: playbackItems },
      { label: "Добавить в плейлист", sub: addItems },
      "-",
      { label: "Эквалайзер", checked: eqOpen, onClick: () => { if (S.mode !== "player") setMode("player"); waDispatch({ type: "TOGGLE_WINDOW", windowId: "equalizer" }); setTimeout(layout, 50); } },
      { label: "Визуализация Milkdrop", checked: S.mode === "viz", onClick: () => setMode(S.mode === "viz" ? "player" : "viz") },
      { label: "Медиатека", checked: S.mode === "lib", onClick: () => setMode("lib") },
      { label: "Скины", sub: skinItems },
      "-",
      { label: "Повтор", checked: !!m.repeat, onClick: () => { waDispatch({ type: "TOGGLE_REPEAT" }); toast("Повтор " + (waState().media.repeat ? "включён" : "выключен")); } },
      { label: "Перемешивание", checked: !!m.shuffle, onClick: () => { waDispatch({ type: "TOGGLE_SHUFFLE" }); toast("Перемешивание " + (waState().media.shuffle ? "включено" : "выключено")); } },
      { label: "Время: " + (m.timeMode === "REMAINING" ? "оставшееся" : "прошедшее"), hint: "сменить", keep: true, onClick: () => { waDispatch({ type: "TOGGLE_TIME_MODE" }); mainMenu(); } },
      "-",
      { label: "Настройки", onClick: () => { setMode("lib"); switchTab("settings"); } },
      DESKTOP && native.hideToTray ? { label: "Убрать в трей", hint: "к значку у часов", onClick: () => native.hideToTray() } : null,
      { label: "Выход", danger: true, onClick: askExit },
    ]);
  }

  // ---- плейлист Winamp: ADD / REM / SEL / MISC / LIST OPTS
  let localFileInput = null;
  function addLocalFiles() {
    if (!localFileInput) {
      localFileInput = document.createElement("input");
      localFileInput.type = "file";
      localFileInput.accept = "audio/*,.mp3,.flac,.ogg,.m4a,.aac,.wav,.opus";
      localFileInput.multiple = true;
      localFileInput.hidden = true;
      document.body.appendChild(localFileInput);
      localFileInput.onchange = () => {
        const files = [...localFileInput.files];
        localFileInput.value = "";
        if (!files.length) return;
        wa.appendTracks(files.map(f => ({ blob: f, defaultName: baseName(f.name) })));
        toast("Добавлено файлов: " + files.length);
      };
    }
    localFileInput.click();
  }
  function addUrl() {
    modal("Добавить по ссылке", `<div class="form"><label>Ссылка на файл или поток</label><input id="add-url" placeholder="https://…/music.mp3" autocapitalize="off" autocomplete="off"></div>`, [
      { text: "Отмена" },
      { text: "Добавить", cls: "primary", onClick: () => {
        const u = ($("#add-url").value || "").trim();
        if (!/^https?:\/\/\S+/i.test(u)) { toast("Нужна ссылка, начинающаяся с http:// или https://"); return true; }
        // http и потоки — через сервер приложения (WebView не открывает http напрямую)
        wa.appendTracks([{ url: /^http:/i.test(u) || /\/(stream|live|radio)|\.m3u8?$|\.pls$/i.test(u) ? "/radio?u=" + encodeURIComponent(u) : u, defaultName: decodeURIComponent(u.split("/").pop() || u) }]);
        toast("Добавлено в плейлист");
      } }]);
    setTimeout(() => $("#add-url") && $("#add-url").focus(), 50);
  }
  function addItems() {
    return [
      { label: DESKTOP ? "Файлы с компьютера…" : "Файлы с телефона…", onClick: addLocalFiles },
      { label: "По ссылке (URL)…", onClick: addUrl },
      { label: "Папку с NAS", onClick: () => { setMode("lib"); switchTab("nas"); } },
    ];
  }
  const needSel = why => ({ disabled: !selectedIds().length, why: why || "Сначала выделите треки: коснитесь их в плейлисте" });
  function remItems() {
    return [
      Object.assign({ label: "Удалить выделенные", onClick: () => { const ids = selectedIds(); waDispatch({ type: "REMOVE_TRACKS", ids }); toast("Удалено: " + ids.length); } }, needSel()),
      Object.assign({ label: "Оставить только выделенные", onClick: () => { const keep = new Set(selectedIds()); waDispatch({ type: "REMOVE_TRACKS", ids: waState().playlist.trackOrder.filter(id => !keep.has(id)) }); } }, needSel()),
      { label: "Удалить повторы", onClick: () => {
        const st = waState(), seen = new Set(), dup = [];
        st.playlist.trackOrder.forEach(id => { const u = st.tracks[id] && st.tracks[id].url; if (u && seen.has(u)) dup.push(id); else seen.add(u); });
        if (dup.length) waDispatch({ type: "REMOVE_TRACKS", ids: dup });
        toast(dup.length ? "Удалено повторов: " + dup.length : "Повторов нет");
      } },
      { label: "Очистить плейлист", danger: true, onClick: () => { waDispatch({ type: "STOP" }); waDispatch({ type: "REMOVE_ALL_TRACKS" }); } },
    ];
  }
  function selItems() {
    return [
      { label: "Выделить все", onClick: () => { waDispatch({ type: "SELECT_ALL" }); toast("Выделено: " + trackCount()); } },
      { label: "Снять выделение", onClick: () => waDispatch({ type: "SELECT_ZERO" }) },
      { label: "Обратить выделение", onClick: () => { waDispatch({ type: "INVERT_SELECTION" }); toast("Выделено: " + selectedIds().length); } },
    ];
  }
  function sortBy(key) {
    const st = waState(), tracks = st.tracks;
    const order = st.playlist.trackOrder.slice().sort((a, b) => key(tracks[a]).localeCompare(key(tracks[b]), "ru", { numeric: true }));
    waDispatch({ type: "SET_TRACK_ORDER", trackOrder: order });
  }
  function miscItems() {
    return [
      { label: "Сортировать по названию", onClick: () => sortBy(t => `${t.title || t.defaultName || ""}`.toLowerCase()) },
      { label: "Сортировать по исполнителю", onClick: () => sortBy(t => `${t.artist || ""} ${t.title || ""}`.toLowerCase()) },
      { label: "Сортировать по имени файла", onClick: () => sortBy(t => `${t.defaultName || decodeURIComponent((t.url || "").split("/").pop())}`.toLowerCase()) },
      { label: "Перевернуть список", onClick: () => waDispatch({ type: "REVERSE_LIST" }) },
      { label: "Перемешать список", onClick: () => waDispatch({ type: "RANDOMIZE_LIST" }) },
      "-",
      { label: "Сведения о текущем треке", onClick: () => {
        const st = waState(), t = st.tracks[st.playlist.currentTrack];
        if (!t) return toast("Ничего не играет");
        const m = st.media, fmt = x => x > 0 ? Math.floor(x / 60) + ":" + String(Math.floor(x % 60)).padStart(2, "0") : "—";
        const src = S.source && S.source.kind, where = src === "nas" ? "NAS" : src === "radio" ? "Радио" : src === "jamendo" ? "Jamendo" : /\/stream\//.test(t.url || "") ? "Яндекс Музыка" : "файл";
        modal("Сведения о треке", `<p><b>${esc(t.title || t.defaultName || "")}</b></p><p>${esc(t.artist || "")}${t.album ? " · " + esc(t.album) : ""}</p>
          <p class="muted">Источник: ${where}<br>Длительность: ${fmt(t.duration || m.length)}<br>Качество: ${m.kbps ? esc(String(m.kbps)) + " кбит/с" : "—"}${m.khz ? ", " + esc(String(m.khz)) + " кГц" : ""}</p>`);
      } },
    ];
  }
  // сохранённые плейлисты — в памяти приложения
  const savedLists = () => { try { return JSON.parse(localStorage.getItem("savedLists") || "{}"); } catch (e) { return {}; } };
  function saveList() {
    const st = waState();
    const items = st.playlist.trackOrder.map(id => st.tracks[id]).filter(t => t && t.url && !/^blob:/.test(t.url))
      .map(t => ({ url: t.url, defaultName: t.defaultName, duration: t.duration || 0, metaData: { title: t.title, artist: t.artist, album: t.album } }));
    if (!items.length) return toast(trackCount() ? (DESKTOP ? "Файлы с компьютера" : "Файлы с телефона") + " сохранить нельзя — только треки из сети, NAS и радио" : "Плейлист пуст");
    const t0 = st.tracks[st.playlist.trackOrder[0]];
    modal("Сохранить плейлист", `<div class="form"><label>Название</label><input id="list-name" value="${esc((t0 && (t0.album || t0.artist)) || "Мой плейлист")}"></div><p class="muted">Треков: ${items.length}</p>`, [
      { text: "Отмена" },
      { text: "Сохранить", cls: "primary", onClick: () => {
        const name = ($("#list-name").value || "").trim() || "Мой плейлист";
        const all = savedLists(); all[name] = { items, at: Date.now() };
        try { localStorage.setItem("savedLists", JSON.stringify(all)); toast("Сохранено: «" + name + "»"); } catch (e) { toast("Не хватило места для сохранения"); }
      } }]);
  }
  function openListItems() {
    const all = savedLists(), names = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
    if (!names.length) return [{ label: "Сохранённых плейлистов пока нет", disabled: true, why: "Сохраните текущий: LIST OPTS → Сохранить плейлист" }];
    return names.map(n => ({ label: n, hint: all[n].items.length + " тр.", onClick: () => {
      S.queue = []; S.source = { kind: "saved", from: n };
      wa.setTracksToPlay(all[n].items);
      setTimeout(srcPaint, 0);
      toast("Плейлист «" + n + "»");
    } })).concat(["-", { label: "Удалить сохранённый…", sub: () => names.map(n => ({ label: n, danger: true, onClick: () => {
      const a = savedLists(); delete a[n]; localStorage.setItem("savedLists", JSON.stringify(a)); toast("Удалён: «" + n + "»");
    } })) }]);
  }
  function listItems() {
    return [
      { label: "Новый плейлист (очистить)", onClick: () => { waDispatch({ type: "STOP" }); waDispatch({ type: "REMOVE_ALL_TRACKS" }); } },
      { label: "Сохранить плейлист…", onClick: saveList },
      { label: "Открыть сохранённый", sub: openListItems },
    ];
  }

  // ---- пресеты эквалайзера (дБ на полосах 60…16К; классический набор Winamp)
  const EQ_BANDS = [60, 170, 310, 600, 1000, 3000, 6000, 12000, 14000, 16000];
  const EQ_PRESETS = {
    "Классика": [0, 0, 0, 0, 0, 0, -7.2, -7.2, -7.2, -9.6],
    "Клуб": [0, 0, 8, 5.6, 5.6, 5.6, 3.2, 0, 0, 0],
    "Танцевальная": [9.6, 7.2, 2.4, 0, 0, -5.6, -7.2, -7.2, 0, 0],
    "Много басов": [-8, 9.6, 9.6, 5.6, 1.6, -4, -8, -10.4, -11.2, -11.2],
    "Басы и верха": [7.2, 5.6, 0, -7.2, -4.8, 1.6, 8, 11.2, 12, 12],
    "Много верхов": [-9.6, -9.6, -9.6, -4, 2.4, 11.2, 12, 12, 12, 12],
    "Наушники": [4.8, 11.2, 5.6, -3.2, -2.4, 1.6, 4.8, 9.6, 12, 12],
    "Большой зал": [10.4, 10.4, 5.6, 5.6, 0, -4.8, -4.8, -4.8, 0, 0],
    "Концерт": [-4.8, 0, 4, 5.6, 5.6, 5.6, 4, 2.4, 2.4, 2.4],
    "Вечеринка": [7.2, 7.2, 0, 0, 0, 0, 0, 0, 7.2, 7.2],
    "Поп": [-1.6, 4.8, 7.2, 8, 5.6, 0, -2.4, -2.4, -1.6, -1.6],
    "Регги": [0, 0, 0, -5.6, 0, 6.4, 6.4, 0, 0, 0],
    "Рок": [8, 4.8, -5.6, -8, -3.2, 4, 8.8, 11.2, 11.2, 11.2],
    "Ска": [-2.4, -4.8, -4, 0, 4, 5.6, 8.8, 9.6, 11.2, 9.6],
    "Мягкая": [4.8, 1.6, 0, -2.4, 0, 4, 8, 9.6, 11.2, 12],
    "Мягкий рок": [4, 4, 2.4, 0, -4, -5.6, -3.2, 0, 2.4, 8.8],
    "Техно": [8, 5.6, 0, -5.6, -4.8, 0, 8, 9.6, 9.6, 8.8],
  };
  const dbToSlider = db => Math.max(0, Math.min(100, Math.round(50 + db / 12 * 50)));
  function applyEq(values, preamp) {
    waDispatch({ type: "SET_EQ_ON" });
    waDispatch({ type: "SET_BAND_VALUE", band: "preamp", value: preamp == null ? 50 : preamp });
    EQ_BANDS.forEach((b, i) => waDispatch({ type: "SET_BAND_VALUE", band: b, value: values[i] }));
  }
  // ---- AUTO: в Webamp эта кнопка — заглушка (всегда выключается). У нас она включает подбор пресета по жанру трека.
  const EQ_GENRES = [
    [/metal|hardrock|punk|rock|alternative|grunge|indie/, "Рок"],
    [/rap|hip.?hop|trap|phonk|urban/, "Много басов"],
    [/drum|dnb|dubstep|bass|breakbeat/, "Басы и верха"],
    [/techno|trance|electro|edm|idm|industrial/, "Техно"],
    [/house|dance|disco|club/, "Танцевальная"],
    [/reggae|dub\b/, "Регги"],
    [/ska/, "Ска"],
    [/classical|classic|opera|baroque|orchestr/, "Классика"],
    [/jazz|blues|soul|funk|rnb|r&b/, "Концерт"],
    [/lounge|relax|ambient|chill|newage|meditat|lullab|sleep/, "Мягкая"],
    [/folk|bard|country|acoustic|singer|chanson|estrada|romance/, "Мягкий рок"],
    [/pop|kpop|jpop/, "Поп"],
    [/soundtrack|films|game|musical|anime/, "Большой зал"],
  ];
  const eqAutoOn = () => localStorage.getItem("eqAuto") === "1";
  const genreOf = t => (t && ((t.albums && t.albums[0] && t.albums[0].genre) || t.genre || (t.musicinfo && t.musicinfo.tags && (t.musicinfo.tags.genres || [])[0]))) || "";
  function presetForGenre(g) {
    g = String(g || "").toLowerCase();
    if (!g) return null;
    for (const [re, name] of EQ_GENRES) if (re.test(g)) return name;
    return null;
  }
  let eqAutoLast = null;
  function eqAutoApply(t, quiet) {
    if (!eqAutoOn()) return;
    const g = genreOf(t), name = presetForGenre(g);
    // жанр неизвестен (радио, NAS, редкий жанр) — ставим «Ровно», чтобы не тянуть пресет прошлого трека
    const key = name || "Ровно";
    if (key === eqAutoLast) return;
    eqAutoLast = key;
    applyEq(name ? EQ_PRESETS[name].map(dbToSlider) : EQ_BANDS.map(() => 50));
    if (!quiet) toast("AUTO-эквалайзер: " + key + (g ? " · жанр " + g : ""));
  }
  function setEqAuto(on) {
    localStorage.setItem("eqAuto", on ? "1" : "0");
    waDispatch({ type: "SET_EQ_AUTO", value: !!on });
    eqAutoLast = null;
    if (on) { toast("AUTO: пресет подбирается по жанру трека"); eqAutoApply(currentYm(), true); }
    else toast("AUTO выключен — эквалайзер остаётся как есть");
  }
  // EQ в «Медиатеке»: окно эквалайзера там не видно — открываем его в «Плеере»
  {
    let eqWas = null;
    wa.store.subscribe(() => {
      const w = waState().windows.genWindows.equalizer, open = !!(w && w.open);
      if (eqWas === false && open && S.mode === "lib" && !S.land) setTimeout(() => { setMode("player"); setTimeout(layout, 50); }, 0);
      eqWas = open;
    });
  }
  // настройки эквалайзера переживают перезапуск
  (function eqPersist() {
    try {
      const e = JSON.parse(localStorage.getItem("eqState") || "null");
      if (e && e.sliders) {
        waDispatch({ type: e.on ? "SET_EQ_ON" : "SET_EQ_OFF" });
        Object.keys(e.sliders).forEach(band => waDispatch({ type: "SET_BAND_VALUE", band: band === "preamp" ? "preamp" : +band, value: e.sliders[band] }));
      }
    } catch (err) {}
    if (eqAutoOn()) waDispatch({ type: "SET_EQ_AUTO", value: true });
    let prev = null, tm = null;
    wa.store.subscribe(() => {
      const q = waState().equalizer;
      if (q === prev) return;
      prev = q;
      // Webamp сам сбрасывает auto при щелчке — держим кнопку в нашем состоянии
      if (!!q.auto !== eqAutoOn()) setTimeout(() => waDispatch({ type: "SET_EQ_AUTO", value: eqAutoOn() }), 0);
      clearTimeout(tm);
      tm = setTimeout(() => localStorage.setItem("eqState", JSON.stringify({ on: q.on, sliders: q.sliders })), 400);
    });
  })();
  const userEq = () => { try { return JSON.parse(localStorage.getItem("eqPresets") || "{}"); } catch (e) { return {}; } };
  function eqMenu() {
    const mine = userEq(), names = Object.keys(mine);
    const st = waState().equalizer;
    sheet("Пресеты эквалайзера", [
      { label: "Эквалайзер включён", checked: !!st.on, keep: true, onClick: () => { waDispatch({ type: st.on ? "SET_EQ_OFF" : "SET_EQ_ON" }); eqMenu(); } },
      { label: "AUTO — пресет по жанру трека", checked: eqAutoOn(), keep: true, onClick: () => { setEqAuto(!eqAutoOn()); eqMenu(); } },
      { label: "Ровно (сбросить в 0 дБ)", onClick: () => { applyEq(EQ_BANDS.map(() => 50)); toast("Эквалайзер: ровно"); } },
      "-",
      ...Object.keys(EQ_PRESETS).map(n => ({ label: n, onClick: () => { applyEq(EQ_PRESETS[n].map(dbToSlider)); toast("Эквалайзер: " + n); } })),
      names.length ? "-" : null,
      ...names.map(n => ({ label: n, hint: "мой", onClick: () => { applyEq(mine[n].bands, mine[n].preamp); toast("Эквалайзер: " + n); } })),
      "-",
      { label: "Сохранить текущие настройки…", onClick: () => {
        modal("Сохранить пресет", `<div class="form"><label>Название</label><input id="eq-name" value="Мой пресет"></div>`, [
          { text: "Отмена" },
          { text: "Сохранить", cls: "primary", onClick: () => {
            const n = ($("#eq-name").value || "").trim() || "Мой пресет", sl = waState().equalizer.sliders;
            const all = userEq(); all[n] = { bands: EQ_BANDS.map(b => sl[b]), preamp: sl.preamp };
            localStorage.setItem("eqPresets", JSON.stringify(all)); toast("Пресет «" + n + "» сохранён");
          } }]);
      } },
      names.length ? { label: "Удалить мой пресет…", sub: () => names.map(n => ({ label: n, danger: true, onClick: () => { const a = userEq(); delete a[n]; localStorage.setItem("eqPresets", JSON.stringify(a)); toast("Удалён: «" + n + "»"); } })) } : null,
    ]);
  }

  // ---- перехват: кнопки меню Webamp открывают наши меню
  const MENU_TARGETS = [
    ["#option-context", mainMenu],
    ["#presets-context", eqMenu],
    ["#equalizer-window #auto", () => setEqAuto(!eqAutoOn())],
    ["#playlist-add-menu", () => sheet("Добавить", addItems())],
    ["#playlist-remove-menu", () => sheet("Удалить", remItems())],
    ["#playlist-selection-menu", () => sheet("Выделение", selItems())],
    ["#playlist-misc-menu", () => sheet("Разное", miscItems())],
    ["#playlist-list-menu", () => sheet("Плейлисты", listItems())],
  ];
  const menuTarget = e => {
    if (!e.target || !e.target.closest || !e.target.closest("#webamp")) return null;
    for (const [sel, fn] of MENU_TARGETS) if (e.target.closest("#webamp " + sel)) return fn;
    return null;
  };
  ["pointerdown", "mousedown", "touchstart", "mouseup", "pointerup"].forEach(t =>
    document.addEventListener(t, e => { if (menuTarget(e)) e.stopPropagation(); }, true));
  document.addEventListener("click", e => {
    const fn = menuTarget(e);
    if (!fn) return;
    e.stopPropagation(); e.preventDefault();
    fn();
  }, true);
  // долгое нажатие (правая кнопка) на окнах Winamp — тоже наше меню
  document.addEventListener("contextmenu", e => {
    if (!e.target.closest || !e.target.closest("#webamp")) return;
    e.stopPropagation(); e.preventDefault();
    mainMenu();
  }, true);

  // Окна Webamp складываем столбиком на ширину экрана: главное, эквалайзер (если открыт), плейлист до низа.
  let arranging = false;
  const AWAY = 5000; // окна, которые сейчас не нужны, уезжают за край
  function setWindowOpen(id, open) {
    const w = state().windows.genWindows[id];
    if (w && w.open !== open) wa.store.dispatch({ type: "TOGGLE_WINDOW", windowId: id });
  }
  function arrange(avail, availW) {
    const g = state().windows.genWindows;
    arranging = true;
    if (S.mode === "viz" && S.land && !S.immersive && availW >= 275 * 2) {
      // Альбомный экран (планшет, магнитола): слева плеер столбиком, справа Milkdrop на всю высоту
      setWindowOpen("milkdrop", true);
      const eqOpen = g.equalizer && g.equalizer.open;
      const plTop = eqOpen ? 232 : 116;
      const plExtra = Math.max(0, Math.floor((avail - plTop - 116) / 29));
      wa.store.dispatch({ type: "UPDATE_WINDOW_POSITIONS", absolute: true, positions: {
        main: { x: 0, y: 0 }, equalizer: { x: 0, y: 116 }, playlist: { x: 0, y: plTop }, milkdrop: { x: 275, y: 0 } } });
      if (g.playlist && g.playlist.size[1] !== plExtra) wa.store.dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "playlist", size: [0, plExtra] });
      const m = state().windows.genWindows.milkdrop;
      const mw = Math.max(0, Math.floor((availW - 275 - 275) / 25)), mh = Math.max(0, Math.floor((avail - 116) / 29));
      if (m && (m.size[0] !== mw || m.size[1] !== mh)) wa.store.dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [mw, mh] });
    } else if (S.mode === "viz") {
      // Milkdrop: под главным окном до низа экрана (или весь экран в режиме ⛶)
      setWindowOpen("milkdrop", true);
      const top = S.immersive ? 0 : 116;
      const extra = Math.max(0, Math.floor((avail - top - 116) / 29));
      wa.store.dispatch({ type: "UPDATE_WINDOW_POSITIONS", absolute: true, positions: {
        main: { x: 0, y: S.immersive ? AWAY : 0 }, equalizer: { x: 0, y: AWAY }, playlist: { x: 0, y: AWAY }, milkdrop: { x: 0, y: top } } });
      const m = state().windows.genWindows.milkdrop;
      const extraW = availW ? Math.max(0, Math.floor((availW - 275) / 25)) : 0; // на широком экране магнитолы — во всю ширину
      if (m && (m.size[1] !== extra || m.size[0] !== extraW)) wa.store.dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [extraW, extra] });
    } else {
      setWindowOpen("milkdrop", false); // не тратим батарею на скрытую визуализацию
      const eqOpen = g.equalizer && g.equalizer.open;
      const plTop = eqOpen ? 232 : 116;
      const extra = Math.max(0, Math.floor((avail - plTop - 116) / 29));
      wa.store.dispatch({ type: "UPDATE_WINDOW_POSITIONS", absolute: true, positions: {
        main: { x: 0, y: 0 }, equalizer: { x: 0, y: 116 }, playlist: { x: 0, y: plTop }, milkdrop: { x: 0, y: AWAY } } });
      if (g.playlist && g.playlist.size[1] !== extra) wa.store.dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "playlist", size: [0, extra] });
    }
    // Сворачивание окна в полоску (shade) на телефоне только мешает — разворачиваем обратно
    for (const id of ["main", "playlist", "equalizer"]) {
      const w = state().windows.genWindows[id];
      if (w && w.shade) wa.store.dispatch({ type: "TOGGLE_WINDOW_SHADE_MODE", windowId: id });
    }
    arranging = false;
  }
  // Высота контейнера Webamp = нижний край самого низкого открытого окна.
  // Иначе Webamp при изменении размера экрана (клавиатура, поворот) решит, что окна «не влезают»,
  // и сам перецентрирует их — главное окно уезжает вверх.
  function coverAllWindows(el, minH) {
    let bottom = minH;
    el.querySelectorAll("#wa .window, #wa .gen-window, #wa [id$='-window']").forEach(w => {
      const z = parseFloat(el.style.zoom) || 1;
      const r = w.getBoundingClientRect(), base = el.getBoundingClientRect();
      bottom = Math.max(bottom, (r.bottom - base.top) / z);
    });
    const g = state().windows.genWindows;
    for (const id in g) if (g[id].open) bottom = Math.max(bottom, g[id].position.y + 116 + 29 * ((g[id].size && g[id].size[1]) || 0) + 30);
    el.style.height = Math.ceil(bottom) + "px";
  }
  function layout() {
    const wrap = $("#wa-wrap"), el = $("#wa");
    // Горизонтальный экран (магнитола Teyes, планшет): Winamp слева на всю высоту, медиатека справа
    const land = window.innerWidth > window.innerHeight * 1.15;
    if (land !== S.land) { S.land = land; app.classList.toggle("land", land); if (land && S.mode === "player") return setMode("lib"); }
    if (land) {
      const H = app.clientHeight - (S.mode === "viz" && !S.immersive ? $("#modebar").offsetHeight : 0);
      const z = Math.max(1, Math.min(H / 348, window.innerWidth * 0.5 / 275, 3));
      el.style.zoom = z;
      wrap.style.height = "";
      wrap.style.width = S.mode === "viz" ? "" : Math.round(275 * z) + "px";
      wrap.scrollTop = 0;
      const avail = wrap.clientHeight / z;
      arrange(avail, S.mode === "viz" ? wrap.clientWidth / z : 0);
      coverAllWindows(el, avail);
      // кнопки визуализации — под картинкой Milkdrop, а не поверх плейлиста
      const split = S.mode === "viz" && !S.immersive && wrap.clientWidth / z >= 275 * 2;
      $("#vizbar").style.left = split ? Math.round(275 * z) + "px" : "";
      return;
    }
    wrap.style.width = "";
    $("#vizbar").style.left = "";
    const z = Math.min(window.innerWidth / 275, 3);
    el.style.zoom = z;
    wrap.scrollTop = 0;
    if (S.mode === "player" || S.mode === "viz") {
      wrap.style.height = "";
      const avail = wrap.clientHeight / z;
      arrange(avail);
      coverAllWindows(el, avail);
    } else {
      wrap.style.height = Math.round(116 * z) + "px";
      arrange(116 + 116 + 29 * 4);
      coverAllWindows(el, 116);
    }
  }
  let lastEq = null;
  wa.store.subscribe(() => {
    if (arranging || !S.ready) return;
    const g = state().windows.genWindows;
    const eq = g.equalizer && g.equalizer.open;
    if (lastEq !== null && eq !== lastEq) relayout();
    lastEq = eq;
    // окно сдвинул сам Webamp (или палец) — возвращаем на место
    const mainY = S.mode === "viz" && S.immersive ? AWAY : 0;
    if (g.main && (g.main.position.x !== 0 || g.main.position.y !== mainY || g.main.shade || (g.playlist && g.playlist.shade))) relayout();
  });
  function setMode(m) {
    if (S.land && m === "player") m = "lib"; // на широком экране Winamp и так виден целиком
    S.mode = m;
    if (m !== "viz" && S.immersive) { S.immersive = false; if (native && native.setImmersive) native.setImmersive(false); }
    if (native && native.keepScreenOn) native.keepScreenOn(m === "viz");
    app.classList.toggle("mode-player", m === "player");
    app.classList.toggle("mode-viz", m === "viz");
    app.classList.toggle("immersive", !!S.immersive);
    $("#mode-player").classList.toggle("on", m === "player");
    $("#mode-viz").classList.toggle("on", m === "viz");
    $("#mode-lib").classList.toggle("on", m === "lib");
    $("#vizbar").hidden = m !== "viz";
    if (m !== "viz") $("#presets").hidden = true;
    else setTimeout(syncVizButtons, 300);
    if (m !== "lib") $("#wa-wrap").style.height = "";
    else refocus();
    layout();
    requestAnimationFrame(() => { layout(); centerWinampPlaylist(); requestAnimationFrame(centerPlaying); });
  }
  $("#mode-player").onclick = () => setMode("player");
  $("#mode-lib").onclick = () => setMode("lib");
  $("#mode-viz").onclick = () => setMode("viz");

  // ---- кнопка качества: MP3 192 → MP3 320 → FLAC, применяется сразу к текущему треку
  const QLABEL = { nq: "MP3 192", hq: "MP3 320", lossless: "FLAC" };
  const QNEXT = { nq: "hq", hq: "lossless", lossless: "nq" };
  S.quality = "hq";
  // что сейчас играет: не Яндекс — кнопка показывает формат самого файла/источника
  function nowKind() {
    const id = state().playlist.currentTrack, tr = id != null ? state().tracks[id] : null;
    const u = tr && tr.url ? String(tr.url) : "";
    if (u.startsWith("/nas/file")) return "nas";
    if (u.startsWith("/radio")) return "radio";
    if (u.startsWith("/stream/")) return "ym";
    return u ? "other" : (S.source && S.source.kind) || "ym";
  }
  function paintQuality() {
    const d = S.qInfo || {}, b = $("#qbtn"), lcd = $("#qbtn .lcd") || b;
    const eff = S.quality === "lossless" && d.losslessWifiOnly && d.metered ? "hq" : S.quality;
    const k = nowKind();
    let text = QLABEL[S.quality] + (eff !== S.quality ? "*" : ""), flac = S.quality === "lossless";
    let title = eff !== S.quality ? "FLAC включится на Wi-Fi, сейчас MP3 320" : "Качество звука Яндекса — нажмите, чтобы выбрать";
    if (k === "nas") { text = S.nowFmt ? S.nowFmt.short : "NAS"; flac = !!(S.nowFmt && S.nowFmt.lossless); title = S.nowFmt ? "Файл с NAS: " + S.nowFmt.long : "Файл с NAS"; }
    else if (k === "radio") { text = "РАДИО"; flac = false; title = "Радио: качество задаёт станция"; }
    else if (k === "other") { text = S.source && S.source.kind === "jamendo" ? "MP3" : "ФАЙЛ"; flac = false; title = "Качество задаёт источник"; }
    lcd.textContent = text;
    b.title = title;
    b.classList.toggle("flac", flac);
  }
  // ответы могут прийти не по порядку: берём только самый свежий запрос, иначе на кнопке «залипало» прошлое качество
  let qSeq = 0;
  async function refreshQuality() {
    const my = ++qSeq;
    const d = await fetch("/api/diag/info").then(x => x.json()).catch(() => null);
    if (d && my === qSeq) { S.quality = d.quality; S.qInfo = d; paintQuality(); }
  }
  async function setQuality(q) {
    S.quality = q;
    qSeq++; // ответы, отправленные до выбора, больше не перекрасят кнопку
    paintQuality(); // кнопка меняется сразу, не дожидаясь программы
    await post("/api/pref", { k: "quality", v: q });
    await refreshQuality();
    const note = q === "lossless" ? "FLAC без потерь (нужен Плюс; если у трека нет FLAC — MP3 320)" : QLABEL[q];
    toast("Качество: " + note, 3500);
    // пересобираем плейлист Winamp с новым качеством и продолжаем текущий трек с того же места
    const t = currentYm();
    if (t && t.title && S.queue.length) {
      const idx = currentIndex(), pos = state().media.timeElapsed || 0, playing = wa.getMediaStatus() === "PLAYING";
      wa.setTracksToPlay(S.queue.map(toWebamp));
      setTimeout(() => playIndex(idx), 0);
      const seekWhenReady = n => setTimeout(() => {
        const m = state().media;
        const loaded = currentIndex() === idx && wa.getMediaStatus() === "PLAYING" && m.timeElapsed > 0.2; // новый файл начал играть
        if (loaded || n > 40) {
          if (pos > 1) wa.seekToTime(pos);
          if (!playing) wa.pause();
          lastTrackKey = currentUrl();
          showQuality(t);
        } else seekWhenReady(n + 1);
      }, 250);
      seekWhenReady(0);
    }
  }
  // выпадающее меню качества над кнопкой (в стиле Winamp)
  function closeQMenu() { const m = $("#qmenu"); if (m) m.remove(); $("#qbtn").classList.remove("open"); }
  function qMenu() {
    if ($("#qmenu")) return closeQMenu();
    const d = S.qInfo || {}, k = nowKind();
    const m = document.createElement("div");
    m.id = "qmenu";
    const opt = (q, label, hint) => `<button data-q="${q}" class="${S.quality === q ? "on" : ""}"><i></i><span>${label}</span><em>${hint}</em></button>`;
    m.innerHTML = `<div class="qh">Качество Яндекса</div>` +
      opt("nq", "MP3 192", "экономно") + opt("hq", "MP3 320", "обычно") + opt("lossless", "FLAC", "без потерь, Плюс") +
      (!DESKTOP && native ? `<label class="qw"><input type="checkbox" ${d.losslessWifiOnly ? "checked" : ""}> FLAC только по Wi-Fi</label>` : "") +
      (k === "nas" ? `<div class="qn">Сейчас NAS: ${esc(S.nowFmt ? S.nowFmt.long : "формат определяется…")}<br>Качество задаёт сам файл</div>`
        : k === "radio" ? `<div class="qn">Сейчас радио: качество задаёт станция</div>` : "");
    m.querySelectorAll("button[data-q]").forEach(btn => btn.onclick = e => { e.stopPropagation(); closeQMenu(); if (btn.dataset.q !== S.quality) setQuality(btn.dataset.q); });
    const cb = m.querySelector(".qw input");
    if (cb) cb.onchange = async () => { await post("/api/pref", { k: "losslessWifiOnly", v: cb.checked ? "1" : "0" }); refreshQuality(); };
    m.onclick = e => e.stopPropagation();
    document.body.appendChild(m);
    const r = $("#qbtn").getBoundingClientRect();
    m.style.right = Math.max(4, innerWidth - r.right) + "px";
    m.style.bottom = (innerHeight - r.top + 4) + "px";
    $("#qbtn").classList.add("open");
  }
  $("#qbtn").onclick = e => { e.stopPropagation(); qMenu(); };

  // ===== Таймер сна: через N минут или в конце трека плавно приглушает звук и ставит паузу =====
  const SLEEP_FADE = 30; // секунд плавного затухания
  S.sleep = { at: 0, endTrack: false, vol: null };
  const sleepCloses = () => { try { return localStorage.getItem("sleepClose") !== "0"; } catch (e) { return true; } };
  function sleepLeft() { return S.sleep.at ? Math.max(0, (S.sleep.at - Date.now()) / 1000) : 0; }
  const sleepCurTrack = () => { const st = state(); return st.tracks[st.playlist.currentTrack] || null; };
  function sleepTrackLeft() { const t = sleepCurTrack(); return t && t.duration ? Math.max(0, t.duration - (state().media.timeElapsed || 0)) : Infinity; }
  function sleepPaint() {
    const b = $("#sleepbtn"), on = !!(S.sleep.at || S.sleep.endTrack);
    b.classList.toggle("on", on);
    b.textContent = !on ? "☾" : S.sleep.endTrack ? "☾♪" : String(Math.ceil(sleepLeft() / 60));
    b.title = !on ? "Таймер сна" : S.sleep.endTrack ? "Таймер сна: пауза в конце трека" : "Таймер сна: пауза через " + Math.ceil(sleepLeft() / 60) + " мин";
  }
  function sleepRestoreVol() {
    if (S.sleep.vol != null) { wa.store.dispatch({ type: "SET_VOLUME", volume: S.sleep.vol }); S.sleep.vol = null; }
  }
  function sleepSet(min, endTrack) {
    sleepRestoreVol();
    S.sleep.at = min ? Date.now() + min * 60000 : 0;
    S.sleep.endTrack = !!endTrack;
    S.sleep.trackId = endTrack && sleepCurTrack() ? sleepCurTrack().id : null;
    sleepPaint();
    if (min) toast("☾ Таймер сна: пауза через " + (min >= 60 && min % 60 === 0 ? min / 60 + " ч" : min + " мин"));
    else if (endTrack) toast("☾ Пауза в конце этого трека");
    else toast("Таймер сна выключен");
  }
  function sleepTick() {
    if (!S.sleep.at && !S.sleep.endTrack) return;
    const playing = wa.getMediaStatus() === "PLAYING";
    // «в конце трека»: если трек уже сменился (проскочили конец между проверками) — останавливаем сразу
    const left = S.sleep.endTrack ? (S.sleep.trackId != null && sleepCurTrack() && sleepCurTrack().id !== S.sleep.trackId ? 0 : playing ? sleepTrackLeft() : Infinity) : sleepLeft();
    if (left <= 0.7) {
      try { wa.stop(); } catch (e) { }
      sleepRestoreVol();   // громкость возвращаем, чтобы утром не включилось тихо
      S.sleep.at = 0; S.sleep.endTrack = false; sleepPaint();
      if (sleepCloses()) {
        toast("☾ Спокойной ночи — Qwidamp закрывается", 3000);
        setTimeout(() => { if (native && native.exitApp) native.exitApp(); else window.close(); }, 1200);
      } else toast("☾ Спокойной ночи — воспроизведение остановлено", 4000);
      return;
    }
    if (left <= SLEEP_FADE && playing) {
      if (S.sleep.vol == null) S.sleep.vol = state().media.volume;
      wa.store.dispatch({ type: "SET_VOLUME", volume: Math.round(S.sleep.vol * left / SLEEP_FADE) });
    } else if (left > SLEEP_FADE + 1) sleepRestoreVol();
    if (!S.sleep.endTrack) sleepPaint();
  }
  setInterval(sleepTick, 500);
  function closeSMenu() { const m = $("#smenu"); if (m) m.remove(); $("#sleepbtn").classList.remove("open"); }
  function sMenu() {
    if ($("#smenu")) return closeSMenu();
    closeQMenu();
    const m = document.createElement("div");
    m.id = "smenu";
    const cur = S.sleep.at ? Math.round((S.sleep.at - Date.now()) / 60000) : 0;
    const mins = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180];
    m.innerHTML = `<div class="qh">Таймер сна</div>` +
      (S.sleep.at || S.sleep.endTrack ? `<div class="sn">${S.sleep.endTrack ? "Пауза в конце текущего трека" : "Пауза через " + Math.ceil(sleepLeft() / 60) + " мин"} · звук плавно затихает</div>` : "") +
      `<div class="sg">${mins.map(n => `<button data-m="${n}">${n >= 60 ? n / 60 + " ч" : n}</button>`).join("")}` +
      `<button data-m="+15" title="Добавить 15 минут">+15</button><button data-m="+30" title="Добавить 30 минут">+30</button>` +
      `<button class="wide${S.sleep.endTrack ? " on" : ""}" data-m="track">♪ В конце этого трека</button>` +
      `<button class="wide" data-m="0">✕ Выключить таймер</button></div>` +
      `<label class="sc"><input type="checkbox" ${sleepCloses() ? "checked" : ""}> Закрыть приложение, когда сработает</label>`;
    const sc = m.querySelector(".sc input");
    sc.onchange = () => { try { localStorage.setItem("sleepClose", sc.checked ? "1" : "0"); } catch (e) { } };
    m.querySelectorAll("button").forEach(btn => btn.onclick = e => {
      e.stopPropagation(); closeSMenu();
      const v = btn.dataset.m;
      if (v === "track") sleepSet(0, true);
      else if (v[0] === "+") sleepSet(Math.max(0, cur) + +v.slice(1));
      else sleepSet(+v);
    });
    m.onclick = e => e.stopPropagation();
    document.body.appendChild(m);
    const r = $("#sleepbtn").getBoundingClientRect();
    m.style.right = Math.max(4, innerWidth - r.right - 60) + "px";
    m.style.bottom = (innerHeight - r.top + 4) + "px";
    $("#sleepbtn").classList.add("open");
  }
  $("#sleepbtn").onclick = e => { e.stopPropagation(); sMenu(); };
  document.addEventListener("pointerdown", e => { if ($("#smenu") && !e.target.closest("#smenu, #sleepbtn")) closeSMenu(); }, true);
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeSMenu(); });
  addEventListener("resize", closeSMenu);
  document.addEventListener("pointerdown", e => { if ($("#qmenu") && !e.target.closest("#qmenu, #qbtn")) closeQMenu(); }, true);
  document.addEventListener("keydown", e => { if (e.key === "Escape") closeQMenu(); });
  addEventListener("resize", closeQMenu);

  // ---- трек не играет: Webamp при ошибке молча переходит к следующему и так пролистывает весь список.
  // После трёх ошибок подряд останавливаемся и объясняем, что делать (чаще всего мешает антивирус на Windows).
  let failStreak = 0, failHelpShown = 0;
  mediaErrHandlers.push(e => {
    const a = e.target;
    if (!(a instanceof HTMLMediaElement) || !a.error) return;
    const cur = state().tracks[state().playlist.currentTrack];
    if (!cur || !String(a.currentSrc || a.src || "").endsWith(String(cur.url).replace(/^\//, ""))) return; // не основной плеер
    const src = String(a.currentSrc || a.src || "");
    if (!src) return;
    let where = src;
    try { const u = new URL(src, location.href); where = u.origin === location.origin ? u.pathname + (u.pathname.startsWith("/stream/") ? "" : u.search) : u.host; } catch (err) {}
    const msg = "код " + a.error.code + " (" + (["", "прервано", "сеть", "не декодируется", "формат не поддерживается"][a.error.code] || "?") + ")" +
      (a.error.message ? " — " + a.error.message : "") + ": " + decodeURIComponent(where).slice(0, 120) + " · " + navigator.userAgent.replace(/^.*\)\s*/, "").slice(0, 80);
    const sid = (where.match(/^\/stream\/([^?]+)/) || [])[1];
    if (sid) fetch("/api/trackinfo?id=" + sid).then(x => x.json()).catch(() => ({}))
      .then(i => logError("воспроизведение", msg + (i && i.codec ? " · формат " + i.codec + " " + (i.bitrate || "") + " кбит/с" : "")));
    else logError("воспроизведение", msg);
    if (++failStreak >= 3) { failStreak = 0; setTimeout(() => wa.stop(), 0); setTimeout(() => wa.stop(), 300); playFailHelp(); }
  });
  wa.store.subscribe(() => { if (failStreak && state().media.timeElapsed > 2) failStreak = 0; });
  async function playFailHelp() {
    if (Date.now() - failHelpShown < 60000) return;
    failHelpShown = Date.now();
    const d = await fetch("/api/diag/info").then(x => x.json()).catch(() => ({}));
    const av = d.interceptor || "";
    const kasp = /kaspersky|касперск/i.test(av);
    const steps = kasp ? `<ol>
        <li>Откройте Касперский → ⚙ <b>Настройки</b> → <b>Параметры безопасности</b> → <b>Угрозы и исключения</b>.</li>
        <li><b>Указать доверенные программы</b> → <b>Добавить</b> → выберите<br><code>%LOCALAPPDATA%\\Programs\\Qwidamp\\Qwidamp.exe</code></li>
        <li>Отметьте <b>«Не проверять весь трафик»</b> (или «Не проверять зашифрованный трафик») → <b>Добавить</b>.</li>
        <li>Перезапустите Qwidamp.</li></ol>`
      : `<p>Добавьте Qwidamp в доверенные программы (исключения) антивируса и отключите для него проверку защищённых соединений. Программа: <code>%LOCALAPPDATA%\\Programs\\Qwidamp\\Qwidamp.exe</code></p>`;
    const body = `<p>Три трека подряд не удалось воспроизвести — остановил, чтобы не пролистывать весь список.</p>` +
      (av ? `<p>Защищённые соединения Qwidamp проверяет антивирус: <b>${esc(av)}</b>. Он может мешать загрузке музыки.</p>${steps}`
          : DESKTOP ? `<p>На Windows так бывает, когда мешает антивирус (Касперский, ESET и др.) или прокси.</p>${steps}`
          : `<p>Проверьте интернет. Если не поможет — запустите самодиагностику и пришлите отчёт.</p>`);
    modal("Музыка не воспроизводится", body, [
      { text: "Закрыть" },
      { text: "Самодиагностика", cls: "primary", onClick: () => { runDiag(); return true; } }]);
  }

  // ---- настоящий формат файла с NAS: читаем заголовок (FLAC STREAMINFO / кадр MP3) — Webamp сам всегда пишет «128 kbps 44 kHz»
  const fmtCache = new Map();
  // теги файла: ID3v2 (MP3) и Vorbis comment (FLAC) — исполнитель, название, альбом
  function readTags(b) {
    const tags = {};
    const dec = (bytes, enc) => {
      try {
        if (enc === 1 || enc === 2) return new TextDecoder(enc === 2 ? "utf-16be" : "utf-16").decode(bytes);
        if (enc === 3 || enc === "utf8") return new TextDecoder("utf-8").decode(bytes);
        // ISO-8859-1 по стандарту, но в русских файлах там обычно Windows-1251
        return new TextDecoder(bytes.some(x => x > 0x7f) ? "windows-1251" : "latin1").decode(bytes);
      } catch (e) { return ""; }
    };
    const put = (k, v) => { v = String(v || "").replace(/\0+$/g, "").replace(/\0/g, " / ").trim(); if (v && !tags[k]) tags[k] = v; };
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) { // ID3v2
      const ver = b[3], end = Math.min(b.length, 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127)));
      let i = 10 + ((b[5] & 0x40) && ver >= 3 ? (ver === 4 ? ((b[10] & 127) << 21 | (b[11] & 127) << 14 | (b[12] & 127) << 7 | (b[13] & 127)) : ((b[10] << 24) | (b[11] << 16) | (b[12] << 8) | b[13]) + 4) : 0);
      while (ver >= 3 && i + 10 < end) {
        const id = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
        if (!/^[A-Z0-9]{4}$/.test(id)) break;
        const sz = ver === 4 ? ((b[i + 4] & 127) << 21) | ((b[i + 5] & 127) << 14) | ((b[i + 6] & 127) << 7) | (b[i + 7] & 127) : ((b[i + 4] << 24) | (b[i + 5] << 16) | (b[i + 6] << 8) | b[i + 7]) >>> 0;
        const body = b.subarray(i + 10, Math.min(end, i + 10 + sz));
        if (id === "TIT2" || id === "TPE1" || id === "TALB") put(id === "TIT2" ? "title" : id === "TPE1" ? "artist" : "album", dec(body.subarray(1), body[0]));
        i += 10 + sz;
      }
    }
    let f = 0;
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) f = 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127));
    if (b[f] === 0x66 && b[f + 1] === 0x4c && b[f + 2] === 0x61 && b[f + 3] === 0x43) { // FLAC: блоки метаданных
      let i = f + 4;
      for (let n = 0; n < 64 && i + 4 <= b.length; n++) {
        const last = b[i] & 0x80, type = b[i] & 0x7f, len = (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3];
        if (type === 4 && i + 4 + len <= b.length) {
          const dv = new DataView(b.buffer, b.byteOffset + i + 4, len);
          let p = 4 + dv.getUint32(0, true);
          const cnt = dv.getUint32(p, true); p += 4;
          for (let k = 0; k < cnt && p + 4 <= len; k++) {
            const l = dv.getUint32(p, true); p += 4;
            const s = dec(b.subarray(i + 4 + p, i + 4 + p + l), "utf8"); p += l;
            const eq = s.indexOf("="), key = s.slice(0, eq).toUpperCase(), val = s.slice(eq + 1);
            if (key === "TITLE") put("title", val); else if (key === "ARTIST") put("artist", val); else if (key === "ALBUM") put("album", val);
          }
          break;
        }
        if (last) break;
        i += 4 + len;
      }
    }
    return tags;
  }
  function parseAudioHead(b, total, name) {
    const ext = ((name.match(/\.([a-z0-9]{2,5})$/i) || [])[1] || "").toUpperCase();
    let i = 0;
    if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) i = 10 + (((b[6] & 127) << 21) | ((b[7] & 127) << 14) | ((b[8] & 127) << 7) | (b[9] & 127)) + ((b[5] & 0x10) ? 10 : 0);
    if (b[i] === 0x66 && b[i + 1] === 0x4c && b[i + 2] === 0x61 && b[i + 3] === 0x43) { // fLaC
      const s = i + 8;
      const sr = (b[s + 10] << 12) | (b[s + 11] << 4) | (b[s + 12] >> 4);
      const ch = ((b[s + 12] >> 1) & 7) + 1, bits = (((b[s + 12] & 1) << 4) | (b[s + 13] >> 4)) + 1;
      const samples = (b[s + 13] & 15) * 4294967296 + ((b[s + 14] << 24) >>> 0) + (b[s + 15] << 16) + (b[s + 16] << 8) + b[s + 17];
      const dur = samples && sr ? samples / sr : 0;
      return { codec: "FLAC", lossless: true, sr, ch, bits, kbps: dur && total ? Math.round(total * 8 / dur / 1000) : 0 };
    }
    const BR1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], BR2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
    for (let j = i; j < b.length - 40; j++) {
      if (b[j] !== 0xFF || (b[j + 1] & 0xE0) !== 0xE0) continue;
      const ver = (b[j + 1] >> 3) & 3, layer = (b[j + 1] >> 1) & 3, bri = b[j + 2] >> 4, sri = (b[j + 2] >> 2) & 3, mode = b[j + 3] >> 6;
      if (ver === 1 || layer !== 1 || bri === 0 || bri === 15 || sri === 3) continue;
      const head = String.fromCharCode(...b.subarray(j + 4, j + 40));
      return { codec: "MP3", sr: SR[ver][sri], ch: mode === 3 ? 1 : 2, kbps: (ver === 3 ? BR1 : BR2)[bri], vbr: /Xing|VBRI/.test(head) };
    }
    if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46) { // WAV
      const ch = b[22] | (b[23] << 8), sr = b[24] | (b[25] << 8) | (b[26] << 16), bits = b[34] | (b[35] << 8);
      return { codec: "WAV", lossless: true, sr, ch, bits, kbps: Math.round(sr * ch * bits / 1000) };
    }
    return { codec: ext === "M4A" ? "AAC" : ext || "?", lossless: /^(ALAC|APE|WV|AIFF?)$/.test(ext), avg: true };
  }
  function fmtLabels(f) {
    const khz = f.sr ? (f.sr / 1000).toFixed(f.sr % 1000 ? 1 : 0).replace(".", ",") + " кГц" : "";
    const long = [f.codec, f.bits ? f.bits + " бит" : "", khz, f.kbps ? f.kbps + " кбит/с" + (f.vbr || f.avg ? " (средн.)" : "") : ""].filter(Boolean).join(" · ");
    const short = f.codec === "FLAC" || f.codec === "WAV" ? f.codec + (f.bits && f.sr ? " " + f.bits + "/" + Math.round(f.sr / 1000) : "") : f.codec + (f.kbps ? " " + f.kbps : "");
    return { short, long, lossless: !!f.lossless };
  }
  async function nasFormat() {
    const id = state().playlist.currentTrack, tr = id != null ? state().tracks[id] : null;
    if (!tr || !String(tr.url).startsWith("/nas/file")) return;
    const url = String(tr.url), name = decodeURIComponent((url.match(/[?&]p=([^&]*)/) || [])[1] || "");
    S.nowFmt = null; paintQuality();
    let f = fmtCache.get(url);
    if (!f) {
      try {
        const r = await fetch(url, { headers: { Range: "bytes=0-131071" } });
        const total = +((r.headers.get("Content-Range") || "").split("/")[1]) || +r.headers.get("Content-Length") || 0;
        const head = new Uint8Array(await r.arrayBuffer());
        f = parseAudioHead(head, total, name);
        try { f.tags = readTags(head); } catch (e) { f.tags = {}; }
        f.total = total;
        fmtCache.set(url, f);
      } catch (e) { return; }
    }
    // ждём, пока Webamp загрузит файл (он в этот момент ставит свои «128 kbps / 44 kHz»), и пишем настоящие цифры
    for (let n = 0; n < 60; n++) {
      if (state().playlist.currentTrack !== id) return;
      const t = state().tracks[id];
      if (t && t.duration > 0) {
        if ((f.vbr || f.avg || !f.kbps) && f.total) f.kbps = Math.round(f.total * 8 / t.duration / 1000);
        const tg = f.tags || {};
        pinFormat(id, Object.assign({ bitrate: f.kbps ? f.kbps * 1000 : null, sampleRate: f.sr || null, numberOfChannels: f.ch || null },
          tg.title ? { title: tg.title } : {}, tg.artist ? { artist: tg.artist } : {}, tg.album ? { album: tg.album } : {}));
        S.nowFmt = fmtLabels(f);
        paintQuality();
        sendInfo();
        return;
      }
      await new Promise(r => setTimeout(r, 250));
    }
  }

  // ---------------------------------------------------------------- Milkdrop
  // Webamp управляет Milkdrop клавишами (пробел — следующий пресет, Backspace — предыдущий,
  // R — случайный порядок, L — список, Scroll Lock — автосмена). Кнопки шлют те же клавиши.
  function milkKey(code) {
    const canvas = $("#wa canvas.milkdrop, #wa #milkdrop-window canvas") || [...document.querySelectorAll("#wa canvas")].find(c => c.closest("[tabindex]") && c.width > 0 && c.closest("#webamp-milkdrop, .gen-window"));
    const target = canvas ? canvas.closest("[tabindex]") : null;
    if (!target) return toast("Визуализация ещё загружается");
    const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "keyCode", { get: () => code });
    Object.defineProperty(e, "which", { get: () => code });
    target.dispatchEvent(e);
    setTimeout(syncVizButtons, 50);
  }
  function syncVizButtons() {
    const md = state().milkdrop || {};
    $("#viz-rand").classList.toggle("on", !!md.randomize);
    $("#viz-cycle").classList.toggle("on", !!md.cycling);
  }
  // ◀ ▶ — перелистываем пресеты прямо через Webamp (раньше эмулировали клавиши, а без фокуса на окне они терялись)
  function stepPreset(dir) {
    const md = state().milkdrop || {}, n = (md.presets || []).length;
    if (!n) return toast("Визуализация ещё загружается");
    const cur = md.currentPresetIndex == null ? 0 : md.currentPresetIndex;
    let i;
    if (dir > 0 && md.randomize) { i = Math.floor(Math.random() * n); if (i === cur) i = (i + 1) % n; }
    else i = (cur + dir + n) % n;
    wa.store.dispatch({ type: "SELECT_PRESET_AT_INDEX", index: i, transitionType: 1 });
    const p = md.presets[i];
    if (p && p.name) toast(p.name.replace(/\.milk$/i, ""));
    setTimeout(syncVizButtons, 50);
  }
  document.querySelectorAll("#vizbar [data-k]").forEach(b => b.onclick = e => { e.stopPropagation(); stepPreset(+b.dataset.k === 8 ? -1 : 1); });
  $("#viz-list").onclick = e => {
    e.stopPropagation();
    const md = state().milkdrop;
    const box = $("#preset-list");
    box.innerHTML = "";
    md.presets.forEach((p, i) => {
      const r = document.createElement("div");
      r.className = "row" + (i === md.currentPresetIndex ? " playing" : "");
      r.innerHTML = `<div class="meta"><div class="t">${esc(p.name)}</div></div>`;
      r.onclick = () => {
        // базовые пресеты уже загружены, поэтому выбираем напрямую (плавный переход)
        wa.store.dispatch({ type: "SELECT_PRESET_AT_INDEX", index: i, transitionType: 1 });
        $("#presets").hidden = true;
      };
      box.appendChild(r);
    });
    $("#presets").hidden = false;
    const cur = box.querySelector(".playing");
    if (cur) box.scrollTop = cur.offsetTop - box.clientHeight / 2;
    $("#wa-wrap").scrollTop = 0;
  };
  $("#presets-close").onclick = e => { e.stopPropagation(); $("#presets").hidden = true; };
  $("#viz-rand").onclick = e => { e.stopPropagation(); milkKey(82); };
  $("#viz-cycle").onclick = e => { e.stopPropagation(); milkKey(145); };
  $("#viz-full").onclick = e => {
    e.stopPropagation();
    S.immersive = !S.immersive;
    app.classList.toggle("immersive", S.immersive);
    if (native && native.setImmersive) native.setImmersive(S.immersive);
    requestAnimationFrame(layout);
    flashVizbar();
  };
  function flashVizbar() {
    const bar = $("#vizbar");
    bar.classList.add("show");
    clearTimeout(flashVizbar.t);
    flashVizbar.t = setTimeout(() => bar.classList.remove("show"), 3000);
  }
  $("#wa-wrap").addEventListener("click", () => { if (S.immersive) flashVizbar(); });
  let relayoutT = null;
  const relayout = () => { clearTimeout(relayoutT); relayoutT = setTimeout(layout, 80); };
  window.addEventListener("resize", relayout);
  $("#wa-wrap").addEventListener("scroll", () => { $("#wa-wrap").scrollTop = 0; });

  const state = () => wa.store.getState();
  function currentIndex() {
    const st = state().playlist;
    return st.currentTrack == null ? -1 : st.trackOrder.indexOf(st.currentTrack);
  }
  function playIndex(i) {
    const id = state().playlist.trackOrder[i];
    if (id != null) wa.store.dispatch({ type: "PLAY_TRACK", id });
  }

  // ---- метки ИИ Яндекса («О треке» → «Использование ИИ»)
  const AI_NAME = { full: "полностью создан ИИ", partial: "частично создан ИИ", maybe: "возможно, создан ИИ" };
  const aiSkipping = () => S.aiMode === "skip" || S.aiMode === "skipSure";
  function aiBlocked(t) {
    const l = t && S.ai.get(String(t.id));
    if (!l || l === "?") return false;
    return S.aiMode === "skip" || (S.aiMode === "skipSure" && l !== "maybe");
  }
  // узнать метки (кеш у сервера и здесь); waitMs — сколько готовы ждать ответа
  async function aiCheck(tracks, waitMs) {
    if (S.aiMode === "off") return;
    const ids = [...new Set(tracks.filter(t => t && /^\d+$/.test(String(t.id))).map(t => String(t.id)))].filter(id => !S.ai.has(id));
    if (!ids.length) return;
    const job = (async () => {
      for (let i = 0; i < ids.length; i += 40) {
        const r = await fetch("/api/ai?ids=" + ids.slice(i, i + 40).join(",")).then(x => x.json()).catch(() => ({}));
        for (const [id, l] of Object.entries(r)) if (l !== "?") S.ai.set(id, l);
      }
    })();
    if (waitMs) await Promise.race([job, new Promise(r => setTimeout(r, waitMs))]);
    else await job;
  }
  function paintAi(root) {
    (root || list).querySelectorAll(".row[data-id]").forEach(row => {
      const l = S.ai.get(row.dataset.id);
      if (S.aiMode === "off" || !l || l === "?") return;
      row.classList.toggle("aiblk", aiBlocked({ id: row.dataset.id }));
      if (row.querySelector(".aitag")) return;
      const tag = document.createElement("span");
      tag.className = "aitag ai-" + l;
      tag.textContent = l === "maybe" ? "ИИ?" : "ИИ";
      tag.title = "Яндекс: " + AI_NAME[l];
      row.querySelector(".t").prepend(tag);
    });
  }
  // метки для строк, которые видно на экране (длинные списки не опрашиваем целиком)
  const aiSeen = new Set();
  let aiObsT = null;
  const aiObs = "IntersectionObserver" in window ? new IntersectionObserver(es => {
    es.forEach(e => { if (e.isIntersecting) { aiSeen.add(e.target.dataset.id); aiObs.unobserve(e.target); } });
    clearTimeout(aiObsT);
    aiObsT = setTimeout(async () => {
      const ids = [...aiSeen]; aiSeen.clear();
      await aiCheck(ids.map(id => ({ id })));
      paintAi();
    }, 250);
  }, { root: null, rootMargin: "400px 0px" }) : null;

  async function playList(tracks, startAt, source) {
    const clicked = tracks[startAt];
    if (aiSkipping()) {
      // ждём метки для ближайших треков, остальные проверим по ходу
      await aiCheck(tracks.slice(startAt || 0, (startAt || 0) + 25), 4000);
      if (clicked && aiBlocked(clicked)) toast("«" + titleOf(clicked) + "» — " + AI_NAME[S.ai.get(String(clicked.id))] + ", пропускаю");
    }
    const ok = tracks.filter(t => playable(t) && !aiBlocked(t));
    if (!ok.length) return toast(tracks.some(aiBlocked) ? "Все треки помечены как ИИ — не играю (⚙ → ИИ-музыка)" : "Нет доступных треков");
    let start = ok.indexOf(clicked);
    if (start < 0) { const after = tracks.slice(startAt || 0).find(t => ok.includes(t)); start = Math.max(0, ok.indexOf(after)); }
    S.queue = ok.slice();
    S.source = Object.assign({ kind: "list" }, source || {});
    if (!S.source.from) S.source.from = S.source.kind === "wave" ? (S.wave.name || "Моя волна") : ctxLabel();
    if (S.source.kind !== "wave") remember({ kind: "list", from: S.source.from });
    wa.setTracksToPlay(ok.map(toWebamp));
    srcPaint();
    if (start > 0) setTimeout(() => playIndex(start), 0);
  }
  async function appendToQueue(tracks) {
    if (aiSkipping()) await aiCheck(tracks, 5000);
    const ok = tracks.filter(t => playable(t) && !aiBlocked(t));
    S.queue.push(...ok);
    wa.appendTracks(ok.map(toWebamp));
  }

  // какой трек Яндекса сейчас играет
  function currentYm() {
    const st = state();
    const id = st.playlist.currentTrack;
    if (id == null) return null;
    const url = st.tracks[id] && st.tracks[id].url;
    const m = url && url.match(/^\/stream\/([^?]+)/);
    if (!m) return null;
    const ymId = decodeURIComponent(m[1]);
    return S.queue.find(t => String(t.id) === ymId) || { id: ymId };
  }

  function currentUrl() {
    const st = state(), id = st.playlist.currentTrack;
    return id == null || !st.tracks[id] ? null : st.tracks[id].url;
  }
  // Название для уведомления: у треков Яндекса — из API, у NAS и радио — из тегов Webamp
  function notifyNative(extraTitle) {
    if (!native || !native.onTrack) return;
    const t = currentYm();
    if (t && t.title) return native.onTrack(JSON.stringify({ title: titleOf(t), artist: artistsOf(t), cover: cover(t, "400x400") }));
    const st = state(), id = st.playlist.currentTrack, tr = id != null && st.tracks[id];
    if (!tr) return;
    native.onTrack(JSON.stringify({ title: extraTitle || tr.title || tr.defaultName || "", artist: tr.artist || "", cover: (S.extCovers && S.extCovers[tr.url]) || S.nasCover || null }));
  }
  // Для виджетов: лайк, качество, откуда играет
  // ♥ в нижней панели — для текущего трека Яндекса
  function paintLikeBtn() {
    const b = $("#likebtn");
    if (!b) return;
    const t = currentYm(), ym = !!(t && t.title && S.uid);
    const any = state().playlist.currentTrack != null;
    b.disabled = !any; // кнопка работает всегда, когда что-то играет: не Яндекс — найдём трек в Яндекс Музыке
    b.classList.toggle("na", !ym);
    b.classList.toggle("on", ym && S.likes.has(String(t.id)));
    b.title = !ym ? "Найти этот трек в Яндекс Музыке и поставить ♥" : S.likes.has(String(t.id)) ? "Убрать из «Мне нравится»" : "Добавить в «Мне нравится»";
  }
  function sendInfo(realQ) {
    paintLikeBtn();
    if (!native || !native.onInfo) return;
    const t = currentYm(), k = S.source && S.source.kind;
    const ym = !!(t && t.title);
    const source = k === "wave" ? "Моя волна" : k === "radio" ? "Радио" : k === "nas" ? "NAS" : k === "jamendo" ? "Jamendo" : ym ? "Яндекс Музыка" : "";
    const quality = ym ? (realQ || QLABEL[S.quality] || "") : k === "jamendo" ? "MP3" : k === "nas" && S.nowFmt ? S.nowFmt.short : "";
    native.onInfo(JSON.stringify({ liked: ym && S.likes.has(String(t.id)), quality, source }));
  }
  // ---- окошко kbps/kHz: наши цифры «закрепляются» за треком — Webamp при загрузке файла ставит «128»
  // или свои из заголовка, и раньше перетирал правильное значение
  let pin = null;
  function pinFormat(id, tags) {
    const t = state().tracks[id];
    if (!t) return;
    pin = null;
    const a = { type: "SET_MEDIA_TAGS", id, title: t.title, artist: t.artist, album: t.album, albumArtUrl: t.albumArtUrl };
    for (const k in tags) if (tags[k] !== undefined) a[k] = tags[k];
    wa.store.dispatch(a);
    const n = state().tracks[id];
    pin = { id, tags, kbps: n.kbps, khz: n.khz };
  }
  wa.store.subscribe(() => {
    if (!pin) return;
    const s = state(), t = s.tracks[pin.id];
    if (!t || s.playlist.currentTrack !== pin.id) return;
    if (t.kbps !== pin.kbps || t.khz !== pin.khz) {
      const p = pin;
      setTimeout(() => { if (pin === p) pinFormat(p.id, p.tags); }, 0);
    }
  });
  // Реальный формат трека Яндекса: сразу — выбранное качество, затем уточняем по ссылке, которую получил сервер
  function showQuality(t) {
    const id = state().playlist.currentTrack;
    const tr = state().tracks[id];
    const q = (String(tr && tr.url || "").match(/[?&]q=(\w+)/) || [, S.quality])[1];
    const guess = { nq: 192, hq: 320 }[q];
    const base = { artist: artistsOf(t), album: t.albums && t.albums[0] ? t.albums[0].title : "", sampleRate: 44100, numberOfChannels: 2 };
    if (guess) pinFormat(id, Object.assign({ title: titleOf(t), bitrate: guess * 1000 }, base));
    (async () => {
      for (let n = 0; n < 25; n++) {
        await new Promise(r => setTimeout(r, n ? 800 : 500));
        if (state().playlist.currentTrack !== id) return;
        const i = await fetch("/api/trackinfo?id=" + encodeURIComponent(t.id) + "&q=" + q).then(x => x.json()).catch(() => ({}));
        if (!i.codec) continue; // сервер ещё не получил ссылку — спросим снова
        if (state().playlist.currentTrack !== id) return;
        const flac = i.codec.startsWith("flac");
        const kbps = +i.bitrate > 0 ? +i.bitrate : flac ? 1411 : guess || 192;
        S.lastRealQ = flac ? "FLAC" : "MP3 " + kbps;
        sendInfo(S.lastRealQ);
        pinFormat(id, Object.assign({ title: titleOf(t) + (flac ? " [FLAC]" : ""), bitrate: kbps * 1000 }, base));
        return;
      }
    })();
  }
  let lastTrackKey = null, lastStatus = null;
  setInterval(() => {
    if (!S.repeatOne || wa.getMediaStatus() !== "PLAYING") return;
    const m = state().media;
    if (isFinite(m.length) && m.length > 2 && m.length - (m.timeElapsed || 0) < 0.7) wa.seekToTime(0);
  }, 250);
  wa.onTrackDidChange(() => {
    const t = currentYm();
    const key = currentUrl();
    if (key === lastTrackKey) return;
    if (lastTrackKey && S.repeatOne) { S.repeatOne = false; toast("Повтор трека выключен — играет другой трек"); }
    lastTrackKey = key;
    S.lastRealQ = null;
    markPlaying();
    centerWinampPlaylist();
    notifyNative();
    sendInfo();
    eqAutoApply(t);
    S.nowFmt = null;
    paintQuality();
    if (nowKind() === "nas") nasFormat();
    radioWatch();
    if (t && t.title) showQuality(t);
    refreshQuality();
    if (t && t.title && aiSkipping()) {
      const url = key;
      aiCheck([t], 6000).then(() => {
        if (aiBlocked(t) && currentUrl() === url) {
          toast("Пропускаю: «" + titleOf(t) + "» — " + AI_NAME[S.ai.get(String(t.id))]);
          if (currentIndex() < state().playlist.trackOrder.length - 1) wa.nextTrack();
          else if (S.source && S.source.kind === "wave") waveMore().then(() => { if (currentUrl() === url) wa.nextTrack(); });
          else wa.stop();
        }
      });
      // заранее узнаём метки следующих треков
      const i = S.queue.indexOf(t);
      if (i >= 0) aiCheck(S.queue.slice(i + 1, i + 11));
    }
    if (S.source && S.source.kind === "wave" && t) {
      waveFeedback("trackStarted", { trackId: waveTrackId(t) });
      if (currentIndex() >= S.queue.length - 2) waveMore();
    }
  });
  function sendPosition() {
    if (!native || !native.onPosition) return;
    const m = state().media;
    native.onPosition(m.timeElapsed || 0, isFinite(m.length) && m.length > 0 ? m.length : -1);
  }
  wa.store.subscribe(() => {
    const st = wa.getMediaStatus();
    if (st !== lastStatus) {
      lastStatus = st;
      sendPosition();
      if (native && native.onState) native.onState(String(st));
    }
  });
  // позиция для виджета магнитолы и экрана блокировки (между отсылками система досчитывает сама)
  setInterval(() => { if (lastStatus === "PLAYING") sendPosition(); }, 5000);

  // ===== Своя полоса прокрутки медиатеки: широкая зона захвата (22 px), тянется пальцем и мышью,
  // нажатие на дорожку сразу переносит список в это место. Родная полоса Android почти не хватается.
  (function fastScroll() {
    const lib = $("#lib");
    const tr = document.createElement("div"); tr.className = "fs-track"; tr.hidden = true;
    const th = document.createElement("div"); th.className = "fs-thumb"; tr.appendChild(th);
    lib.appendChild(tr);
    let drag = null;
    const geo = () => {
      const h = list.clientHeight, sh = list.scrollHeight;
      const th_h = Math.max(44, Math.round(h * h / Math.max(sh, 1)));
      return { h, sh, th_h, room: Math.max(1, h - th_h), max: Math.max(1, sh - h) };
    };
    const paint = () => {
      const g = geo();
      tr.hidden = g.sh <= g.h + 4;
      if (tr.hidden) return;
      tr.style.top = list.offsetTop + "px"; tr.style.height = g.h + "px";
      th.style.height = g.th_h + "px";
      th.style.transform = `translateY(${Math.round(list.scrollTop / g.max * g.room)}px)`;
    };
    const toY = (clientY, grab) => {
      const g = geo(), r = tr.getBoundingClientRect();
      const y = Math.min(g.room, Math.max(0, clientY - r.top - grab));
      list.scrollTop = y / g.room * g.max;
    };
    tr.addEventListener("pointerdown", e => {
      e.preventDefault(); e.stopPropagation(); noteUser();
      const tb = th.getBoundingClientRect();
      // за бегунок — держим за то место, где взяли; по дорожке — центр бегунка прыгает под палец
      const grab = e.clientY >= tb.top && e.clientY <= tb.bottom ? e.clientY - tb.top : tb.height / 2;
      drag = { grab, id: e.pointerId };
      tr.classList.add("drag");
      try { tr.setPointerCapture(e.pointerId); } catch (x) { }
      list.style.scrollBehavior = "auto";
      toY(e.clientY, grab);
    });
    tr.addEventListener("pointermove", e => { if (drag) { e.preventDefault(); toY(e.clientY, drag.grab); } });
    const end = () => { drag = null; tr.classList.remove("drag"); list.style.scrollBehavior = ""; };
    tr.addEventListener("pointerup", end); tr.addEventListener("pointercancel", end);
    list.addEventListener("scroll", () => requestAnimationFrame(paint), { passive: true });
    new ResizeObserver(paint).observe(list);
    new MutationObserver(() => requestAnimationFrame(paint)).observe(list, { childList: true, subtree: false });
    addEventListener("resize", paint);
    setInterval(paint, 1500); // подгрузка картинок и длинных списков меняет высоту
  })();

  // ===== Откуда играет текущий трек: полоса над вкладками + «Сведения о файле» =====
  function srcLabel() {
    const st = state(), id = st.playlist.currentTrack, tr = id != null ? st.tracks[id] : null;
    if (!tr) return "";
    const u = String(tr.url || ""), src = S.source || {};
    if (u.startsWith("/radio")) return "Радио · " + (src.station ? src.station.name + (src.station.group ? " (" + src.station.group + ")" : "") : "станция");
    if (u.startsWith("/nas/file")) {
      const p = new URLSearchParams(u.split("?")[1] || "").get("p") || "", dir = p.split("/").slice(0, -1).join("/");
      return "NAS «" + ((S.nasNames && S.nasNames[src.id]) || src.from || "сетевая папка") + "»" + (dir ? " · " + dir : "");
    }
    if (u.startsWith("/stream/")) {
      const f = src.kind === "wave" ? (src.from || S.wave.name || "Моя волна") : src.from;
      return "Яндекс Музыка" + (f ? " · " + f : "");
    }
    if (src.kind === "jamendo" || u.startsWith("/ext?")) return "Jamendo" + (src.from && src.from !== "Jamendo" ? " · " + src.from : "");
    if (src.kind === "saved") return "Сохранённый плейлист «" + src.from + "»";
    return DESKTOP ? "Файл с компьютера" : "Файл с устройства";
  }
  // Источник показываем на табло Winamp (бегущая строка) — только на вертикальном экране:
  // на альбомном и так видна медиатека. Длинный текст прокручиваем сами, как Winamp.
  let srcMsgTimer = null, srcMsgText = null;
  function srcPaint(force) {
    const l = srcLabel();
    if (!l || S.land || (!force && wa.getMediaStatus() !== "PLAYING")) return;
    const full = "ИЗ: " + l.toUpperCase(), W = 30;
    clearInterval(srcMsgTimer);
    const show = t => { srcMsgText = t; wa.store.dispatch({ type: "SET_USER_MESSAGE", message: t }); };
    const done = () => { clearInterval(srcMsgTimer); if (state().userInput.userMessage === srcMsgText) wa.store.dispatch({ type: "UNSET_USER_MESSAGE" }); };
    show(full.slice(0, W));
    if (full.length <= W) { srcMsgTimer = setTimeout(done, 5000); return; }
    let pos = 0, hold = 8; // постоять в начале, потом ехать, в конце постоять и убрать
    srcMsgTimer = setInterval(() => {
      if (state().userInput.userMessage !== srcMsgText) return clearInterval(srcMsgTimer); // пользователь крутит громкость и т. п.
      if (hold > 0) return hold--;
      if (pos < full.length - W) return show(full.slice(++pos, pos + W));
      if (hold === 0) { hold = -12; return; }
      if (++hold >= 0) done();
    }, 220);
  }
  function fileInfo() {
    const st = state(), id = st.playlist.currentTrack, tr = id != null ? st.tracks[id] : null;
    if (!tr) return toast("Сейчас ничего не играет");
    const u = String(tr.url || ""), ym = u.startsWith("/stream/") ? currentYm() : null, k = nowKind();
    const len = tr.duration ? Math.floor(tr.duration / 60) + ":" + String(Math.floor(tr.duration % 60)).padStart(2, "0") : "";
    let fmt = "";
    if (k === "nas") fmt = S.nowFmt ? S.nowFmt.long : "";
    else if (k === "ym") fmt = (S.quality === "lossless" ? "FLAC (без потерь)" : S.quality === "nq" ? "MP3 192 кбит/с" : "MP3 320 кбит/с") + (tr.kbps ? " · сейчас " + tr.kbps + " кбит/с" : "");
    else if (tr.kbps) fmt = tr.kbps + " кбит/с" + (tr.khz ? " · " + tr.khz + " кГц" : "");
    let where = "";
    if (u.startsWith("/nas/file")) where = new URLSearchParams(u.split("?")[1] || "").get("p") || "";
    else if (u.startsWith("/radio?u=")) where = decodeURIComponent(u.slice(9));
    else if (u.startsWith("/ext?u=")) where = decodeURIComponent(u.slice(7));
    const al = ym ? albumIdOf(ym) : null;
    const link = ym ? (al ? `https://music.yandex.ru/album/${al}/track/${ym.id}` : `https://music.yandex.ru/track/${ym.id}`) : "";
    const yr = ym && ym.albums && ym.albums[0] ? (ym.albums[0].year || "") : "";
    const row = (a, b) => b ? `<tr><td>${a}</td><td>${esc(b)}</td></tr>` : "";
    modal("Сведения о файле", `<table class="finfo">` +
      row("Название", tr.title || tr.defaultName) + row("Исполнитель", tr.artist) + row("Альбом", (tr.album || "") + (yr ? " (" + yr + ")" : "")) +
      row("Длительность", len) + row("Источник", srcLabel()) + row("Формат", fmt) +
      row(k === "nas" ? "Путь" : "Адрес", where) + row("Ссылка", link) + `</table>`,
      [link ? { text: "Скопировать ссылку", onClick: () => { copyText(link); toast("Ссылка скопирована"); } } : null, { text: "Закрыть", cls: "primary" }].filter(Boolean));
  }
  // …и постоянно — в заголовке окна плейлиста (вместо «WINAMP PLAYLIST») в режиме «Плеер» на вертикальном экране
  function srcTitle() {
    const top = document.querySelector("#playlist-window .playlist-top");
    if (!top) return;
    let el = top.querySelector(".qw-plsrc");
    const l = S.land ? "" : srcLabel();
    if (!l) { if (el) el.remove(); top.classList.remove("has-src"); return; }
    if (!el) { el = document.createElement("div"); el.className = "qw-plsrc"; top.appendChild(el); }
    el.textContent = l;
    el.title = "Откуда играет — нажмите, чтобы открыть сведения о файле";
    el.onpointerdown = e => e.stopPropagation(); // не перетаскивать окно
    el.onclick = e => { e.stopPropagation(); fileInfo(); };
    top.classList.add("has-src");
  }
  wa.onTrackDidChange(() => { setTimeout(() => srcPaint(true), 1500); setTimeout(srcTitle, 100); });
  setInterval(srcTitle, 2000); // окно плейлиста может перерисоваться (смена скина, размера)
  document.addEventListener("keydown", e => { if (e.altKey && e.key === "3") { e.preventDefault(); fileInfo(); } });

  // Что играло последним — чтобы ▶ на виджете/руле или автозапуск могли продолжить
  function remember(src) { try { localStorage.setItem("lastSource", JSON.stringify(src)); } catch (e) { } }
  async function resumeLast() {
    let src = null;
    try { src = JSON.parse(localStorage.getItem("lastSource") || "null"); } catch (e) { }
    setTimeout(() => { const l = srcLabel(); if (l) toast("▶ Продолжаю: " + l, 4000); }, 2500);
    if (src && src.kind === "radio" && src.station) return playStation(src.station);
    if (src && src.kind === "nas" && src.files && src.files.length) return playNas(src.id, src.files, src.index || 0);
    if (src && src.kind === "jamendo" && src.tracks && src.tracks.length) return playJamendo(src.tracks, src.index || 0);
    if (S.uid) return src && src.kind === "wave" && src.station && src.station !== WAVE ? waveStart(src.station, src.name) : waveStart();
    toast("Выберите, что слушать");
  }

  // команды из уведомления / наушников (вызывает Android)
  window.qwidamp = {
    cmd(c) {
      const empty = !wa.getPlaylistTracks().length;
      if (c.startsWith("seek:")) wa.seekToTime(parseFloat(c.slice(5)) || 0);
      else if ((c === "play" || c === "toggle") && empty) resumeLast();
      else if (c === "play") wa.play();
      else if (c === "pause") wa.pause();
      else if (c === "toggle") (wa.getMediaStatus() === "PLAYING" ? wa.pause() : wa.play());
      else if (c === "next") wa.nextTrack();
      else if (c === "prev") wa.previousTrack();
      else if (c === "stop") wa.stop();
      else if (c === "wave") { if (S.uid) waveStart(); else resumeLast(); }
      else if (c === "like") { const t = currentYm(); if (t && t.title && S.uid) toggleLike(t); else toast("♥ — только для треков Яндекса"); }
      else if (c === "quality") setQuality(QNEXT[S.quality] || "hq");
      else if (c === "donate") showDonate();
      else if (c === "settings") switchTab("settings");
      else if (c.startsWith("vol:")) { const v = parseInt(c.slice(4), 10); if (v >= 0 && v <= 100) wa.store.dispatch({ type: "SET_VOLUME", volume: v }); }
      else if (c === "dlok") modal("Скачано", `<p>Трек сохранён в папку «Музыка\\Qwidamp».</p>`, [{ text: "OK" }, { text: "Открыть папку", cls: "primary", onClick: () => { native.openMusicDir(); } }]);
      else if (c === "dlfail") toast("Не скачалось — подробности в ⚙ → «Самодиагностика»", 4000);
      else if (c.startsWith("radio:")) radioFav(parseInt(c.slice(6), 10) || 0);
      else if (c === "unimmersive") { if (S.immersive) { S.immersive = false; app.classList.remove("immersive"); requestAnimationFrame(layout); } }
    },
  };

  // ---------------------------------------------------------------- лайки
  async function loadLikeIds() {
    const r = await api(`users/${S.uid}/likes/tracks`);
    const ids = ((r && r.library && r.library.tracks) || []).map(x => String(x.id));
    S.likes = new Set(ids);
    return ids;
  }
  async function toggleLike(t, btn) {
    const id = String(t.id);
    const on = S.likes.has(id);
    try {
      await api(`users/${S.uid}/likes/tracks/${on ? "remove" : "add-multiple"}`, { form: { "track-ids": id } });
      on ? S.likes.delete(id) : S.likes.add(id);
      sendInfo(S.lastRealQ);
      if (btn) btn.classList.toggle("on", !on);
      document.querySelectorAll(`.like[data-id="${CSS.escape(id)}"]`).forEach(b => b.classList.toggle("on", !on));
      toast(on ? "Убрано из «Мне нравится»" : "Добавлено в «Мне нравится» ♥");
    } catch (e) { toast(e.message); }
  }

  // ---------------------------------------------------------------- список
  function setHead(html) { head.innerHTML = html || ""; }
  // Где пользователь нажал «играть»: вкладка + заголовок списка (например «Плейлисты · Для бега»)
  function ctxLabel() {
    const tb = $("#tabs button.on"), tab = tb ? tb.textContent.trim() : "";
    const g = head.querySelector(".grow"), q = head.querySelector("input[type=search]");
    let h = g ? g.textContent.replace(/\s·\s\d+$/, "").trim() : "";
    if (!h && q && q.value.trim()) h = "«" + q.value.trim() + "»";
    if (S.tab === "search" && $("#q") && $("#q").value.trim()) h = "«" + $("#q").value.trim() + "»";
    if (!h) return tab;
    return h.toLowerCase().includes(tab.toLowerCase()) ? h : tab + " · " + h;
  }
  function msg(text) { list.innerHTML = `<div class="msg">${text}</div>`; }
  const esc = s => String(s == null ? "" : s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  function renderTracks(tracks, opts = {}) {
    S.shown = tracks;
    const frag = document.createDocumentFragment();
    tracks.forEach((t, i) => {
      const row = document.createElement("div");
      row.className = "row" + (playable(t) ? "" : " na");
      row.dataset.id = t.id;
      const c = cover(t);
      row.innerHTML = (c ? `<img loading="lazy" src="${esc(c)}" alt="">` : `<div class="ph"></div>`) +
        `<div class="meta"><div class="t">${esc(titleOf(t))}</div><div class="a">${esc(artistsOf(t))}</div></div>` +
        `<span class="d">${fmt(t.durationMs)}</span>` +
        `<button class="like${S.likes.has(String(t.id)) ? " on" : ""}" data-id="${esc(t.id)}" aria-label="Нравится">♥</button>` +
        `<button class="like kebab" data-more="1" aria-label="Ещё">⋮</button>`;
      const ctx = Object.assign({ index: i }, opts.ctx || {});
      row.oncontextmenu = e => { e.preventDefault(); trackMenu(t, ctx); };
      row.onclick = e => {
        if (e.target.dataset.more) { e.stopPropagation(); return trackMenu(t, ctx); }
        if (e.target.classList.contains("like")) { e.stopPropagation(); return toggleLike(t, e.target); }
        if (!playable(t)) return toast("Трек недоступен");
        playList(tracks, i, opts.source);
      };
      frag.appendChild(row);
    });
    if (!opts.append) { list.innerHTML = ""; newList(); }
    list.appendChild(frag);
    markPlaying();
    if (S.aiMode !== "off") {
      paintAi();
      if (aiObs) list.querySelectorAll(".row[data-id]").forEach(r => { if (!S.ai.has(r.dataset.id)) aiObs.observe(r); });
      else aiCheck(tracks.slice(0, 100)).then(() => paintAi());
    }
  }
  // ---- играющий трек всегда виден: по центру списка медиатеки и плейлиста Winamp
  // Если пользователь сам листает список — не мешаем 30 секунд: успеть прочитать и выбрать.
  const FOLLOW_PAUSE = 30000;
  let userScrollAt = 0;
  // пользователя узнаём по свайпу/колесу (не по scroll — его вызывает и наша плавная прокрутка, и не по нажатию на трек)
  const noteUser = () => { userScrollAt = Date.now(); };
  ["touchmove", "wheel"].forEach(ev => list.addEventListener(ev, noteUser, { passive: true }));
  // полоса прокрутки Windows (щелчок правее содержимого) и клавиши листания — тоже пользователь
  list.addEventListener("pointerdown", e => { if (e.offsetX >= list.clientWidth) noteUser(); }, { passive: true });
  addEventListener("keydown", e => { if (/^(PageUp|PageDown|ArrowUp|ArrowDown|Home|End)$/.test(e.key) && !/^(INPUT|TEXTAREA)$/.test((e.target && e.target.tagName) || "")) noteUser(); });
  function centerPlaying() {
    const row = list.querySelector(".row.playing");
    if (!row || Date.now() - userScrollAt < FOLLOW_PAUSE) return;
    // трек уже на экране — список не двигаем (иначе на «Волне» и «Жанрах» уезжают кнопки)
    const pin = list.querySelector(".wave-start"), off = pin ? pin.offsetHeight : 0; // закреплённые кнопки «Волны»/«Жанров»
    const rt = row.offsetTop - list.scrollTop;
    if (rt >= off && rt + row.offsetHeight <= list.clientHeight) return;
    if (pin && row.offsetTop + row.offsetHeight <= list.clientHeight) return list.scrollTo({ top: 0, behavior: "smooth" });
    const top = row.offsetTop - off - (list.clientHeight - off) / 2 + row.offsetHeight / 2;
    if (Math.abs(list.scrollTop - top) < 4) return;
    list.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }
  function centerWinampPlaylist() {
    const st = state(), idx = currentIndex();
    const pl = st.windows.genWindows.playlist;
    if (idx < 0 || !pl) return;
    const visible = Math.floor((58 + 29 * pl.size[1]) / 13);
    const overflow = Math.max(0, st.playlist.trackOrder.length - visible);
    if (!overflow) return;
    const offset = Math.min(overflow, Math.max(0, idx - Math.floor(visible / 2)));
    wa.store.dispatch({ type: "SET_PLAYLIST_SCROLL_POSITION", position: offset / overflow * 100 });
  }
  const newList = () => { userScrollAt = 0; };
  function markPlaying() {
    const t = currentYm(), u = currentUrl();
    list.querySelectorAll(".row.playing").forEach(r => r.classList.remove("playing"));
    if (t && t.title) list.querySelectorAll(`.row[data-id="${CSS.escape(String(t.id))}"]`).forEach(r => r.classList.add("playing"));
    if (u) list.querySelectorAll(".row[data-url]").forEach(r => { if (r.dataset.url === u) r.classList.add("playing"); });
    requestAnimationFrame(centerPlaying);
  }
  function headActions(title, tracks, extra = "") {
    setHead(`<span class="grow">${esc(title)}</span>${extra}<button class="btn" id="h-shuffle">⤮</button><button class="btn" id="h-play">▶ Всё</button><button class="btn" id="h-add">+ В очередь</button>`);
    $("#h-play").onclick = () => playList(tracks, 0);
    $("#h-shuffle").onclick = () => {
      const a = tracks.filter(playable).slice();
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
      playList(a, 0);
    };
    $("#h-add").onclick = () => { appendToQueue(tracks); toast("Добавлено в плейлист Winamp"); };
  }

  // ---------------------------------------------------------------- настройки «Моей волны» — как в Яндекс Музыке
  const WAVE_SET = [
    { key: "activity", label: "Занятие", items: [["", "Любое"], ["activity:wake-up", "Просыпаюсь"], ["activity:road-trip", "В дороге"], ["activity:work-background", "Работаю"], ["activity:workout", "Тренируюсь"], ["activity:fall-asleep", "Засыпаю"]] },
    { key: "diversity", label: "Характер", items: [["default", "Любой"], ["favorite", "Любимое"], ["discover", "Незнакомое"], ["popular", "Популярное"]] },
    { key: "mood", label: "Настроение", items: [["all", "Любое"], ["active", "Бодрое"], ["fun", "Весёлое"], ["calm", "Спокойное"], ["sad", "Грустное"]] },
    { key: "language", label: "Язык", items: [["any", "Любой"], ["russian", "Русский"], ["not-russian", "Иностранный"], ["without-words", "Без слов"]] },
  ];
  const WAVE_STORE = { activity: "waveAct", diversity: "waveDiv", mood: "waveMood", language: "waveLang" };
  // строка с прокруткой вбок: стрелки по краям, колесо мыши
  function hscrollBind(box) {
    const wrap = box.parentElement, hl = wrap.querySelector(".hs-l"), hr = wrap.querySelector(".hs-r");
    const upd = () => { hl.disabled = box.scrollLeft < 4; hr.disabled = box.scrollLeft + box.clientWidth >= box.scrollWidth - 4; };
    hl.onclick = () => box.scrollBy({ left: -box.clientWidth * 0.7, behavior: "smooth" });
    hr.onclick = () => box.scrollBy({ left: box.clientWidth * 0.7, behavior: "smooth" });
    box.addEventListener("scroll", upd, { passive: true });
    box.addEventListener("wheel", e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { box.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
    upd(); setTimeout(upd, 300);
  }

  // ---------------------------------------------------------------- вкладки
  const tabs = {
    async wave() {
      setHead("");
      list.innerHTML = ""; newList();
      const on = S.source && S.source.kind === "wave" && (S.wave.station === WAVE || String(S.wave.station).startsWith("activity:"));
      const chips = WAVE_SET.map(g => `<span class="ws-lab">${g.label}</span>` +
        g.items.map(([k, n]) => `<button data-g="${g.key}" data-v="${k}" class="${S.wave[g.key] === k ? "on" : ""}">${n}</button>`).join("")).join(`<span class="ws-sep"></span>`);
      list.insertAdjacentHTML("beforeend", `<div class="wave-start"><button class="wave-btn${on ? " on" : ""}" id="wave-go">▶ Моя волна</button>
        <div class="hscroll"><button class="hs-arr hs-l" aria-label="Назад">‹</button><div class="genre-list wave-set">${chips}</div><button class="hs-arr hs-r" aria-label="Дальше">›</button></div></div>`);
      $("#wave-go").onclick = () => waveStart();
      const box = list.querySelector(".wave-set");
      hscrollBind(box);
      box.querySelectorAll("button").forEach(b => b.onclick = () => {
        const g = b.dataset.g, v = b.dataset.v;
        S.wave[g] = v; localStorage.setItem(WAVE_STORE[g], v);
        box.querySelectorAll(`button[data-g="${g}"]`).forEach(x => x.classList.toggle("on", x === b));
        b.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
        if (S.source && S.source.kind === "wave" && (S.wave.station === WAVE || String(S.wave.station).startsWith("activity:"))) waveStart();
      });
      const first = box.querySelector("button.on[data-g='activity']:not([data-v=''])") || null;
      if (first) first.scrollIntoView({ inline: "center", block: "nearest" });
      waveList(true);
    },
    async genres() {
      setHead("");
      list.innerHTML = ""; newList();
      // жанры — одной строкой с прокруткой и стрелками по бокам
      list.insertAdjacentHTML("beforeend", `<div class="wave-start genre-start" title="Волна по жанру — бесконечный поток Яндекс Музыки"><div class="hscroll"><button class="hs-arr hs-l" aria-label="Назад">‹</button><div class="genre-list">Загрузка жанров…</div><button class="hs-arr hs-r" aria-label="Дальше">›</button></div></div>`);
      const box = list.querySelector(".genre-list");
      const hl = list.querySelector(".hs-l"), hr = list.querySelector(".hs-r");
      const upd = () => { hl.disabled = box.scrollLeft < 4; hr.disabled = box.scrollLeft + box.clientWidth >= box.scrollWidth - 4; };
      hl.onclick = () => box.scrollBy({ left: -box.clientWidth * 0.7, behavior: "smooth" });
      hr.onclick = () => box.scrollBy({ left: box.clientWidth * 0.7, behavior: "smooth" });
      box.addEventListener("scroll", upd, { passive: true });
      box.addEventListener("wheel", e => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { box.scrollLeft += e.deltaY; e.preventDefault(); } }, { passive: false });
      const gs = await loadGenres();
      if (S.tab !== "genres") return;
      box.innerHTML = gs.map(g => `<button data-g="${esc(g.id)}" class="${S.source && S.source.kind === "wave" && S.wave.station === g.id ? "on" : ""}">${esc(g.name)}</button>`).join("");
      box.querySelectorAll("button").forEach(b => b.onclick = () => {
        if (!S.uid) return toast("Нужен вход в Яндекс Музыку (⚙ → Войти)");
        box.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
        b.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
        waveStart(b.dataset.g, b.textContent);
      });
      const on = box.querySelector("button.on"); if (on) box.scrollLeft = on.offsetLeft - box.clientWidth / 2 + on.offsetWidth / 2;
      upd(); setTimeout(upd, 300);
      waveList(false);
    },
    async likes() {
      msg("Загрузка…");
      const ids = await loadLikeIds();
      if (!ids.length) return msg("В «Мне нравится» пока пусто");
      let shown = 0;
      const all = [];
      const more = async () => {
        const part = await fetchTracks(ids.slice(shown, shown + 200));
        shown += 200;
        all.push(...part);
        renderTracks(all);
        headActions(`Мне нравится · ${ids.length}`, all);
        if (shown < ids.length) {
          const b = document.createElement("button");
          b.className = "btn more"; b.textContent = `Загрузить ещё (${ids.length - shown})`;
          b.onclick = () => { b.textContent = "Загрузка…"; more().catch(e => toast(e.message)); };
          list.appendChild(b);
        }
      };
      await more();
    },
    async playlists() {
      setHead("");
      msg("Загрузка…");
      const pls = await api(`users/${S.uid}/playlists/list`);
      ownPlaylists = pls || [];
      setHead(`<span class="grow">Плейлисты · ${(pls || []).length}</span><button class="btn" id="h-newpl">+ Новый плейлист</button>`);
      $("#h-newpl").onclick = () => newPlaylist([]);
      list.innerHTML = "";
      const items = [{ title: "Мне нравится", trackCount: S.likes.size || "", _likes: true }, ...(pls || [])];
      items.forEach(p => {
        const row = document.createElement("div");
        row.className = "row";
        const c = p.cover && p.cover.uri ? "https://" + p.cover.uri.replace("%%", "100x100") : (p.cover && p.cover.itemsUri ? "https://" + p.cover.itemsUri[0].replace("%%", "100x100") : null);
        row.innerHTML = (c ? `<img loading="lazy" src="${esc(c)}" alt="">` : `<div class="ph"></div>`) +
          `<div class="meta"><div class="t">${esc(p.title)}</div><div class="a">${p.trackCount != null ? esc(p.trackCount) + " треков" : ""}</div></div>` +
          (p._likes ? `<span class="d">›</span>` : `<button class="like kebab" data-more="1" aria-label="Действия с плейлистом">⋮</button>`);
        row.oncontextmenu = e => { if (!p._likes) { e.preventDefault(); playlistMenu(p); } };
        row.onclick = e => {
          if (e.target.dataset.more) { e.stopPropagation(); return playlistMenu(p); }
          p._likes ? switchTab("likes") : openPlaylist(p);
        };
        list.appendChild(row);
      });
    },
    async chart() {
      msg("Загрузка…");
      const r = await api("landing3/chart");
      const tracks = unwrap(r && r.chart && r.chart.tracks);
      renderTracks(tracks);
      headActions((r && r.chart && r.chart.title) || "Чарт", tracks);
    },
    async search() {
      $("#searchbar").hidden = false;
      setHead("");
      if (S.lastSearch) return renderTracks(S.lastSearch);
      msg("Введите запрос");
      setTimeout(() => $("#q").focus(), 50);
    },
    async picks() {
      if (!S.uid) { setHead(""); return msg("Подборки Яндекса доступны после входа (⚙ → Войти)"); }
      await picksRoot();
    },
    async jamendo() { await jamendoRoot(); },
    async radio() {
      checkGen++;
      S.radioSearch = "";
      msg("Загрузка каталога…");
      await loadCatalog();
      const all = allStations();
      const e = edits();
      const groups = new Map();
      all.forEach(st => { if (!groups.has(st.group)) groups.set(st.group, []); groups.get(st.group).push(st); });
      const favs = all.filter(st => e.fav.includes(st.url));
      setHead(`<input id="rq" type="search" placeholder="Поиск по ${all.length} станциям" style="flex:1;min-width:0;background:#000;color:#00ff3c;border:1px solid #3a3a52;padding:7px;font:inherit">` +
        `<button class="btn" id="h-addst">+</button><button class="btn" id="h-rmenu">⋯</button>`);
      $("#h-addst").onclick = addStationDialog;
      $("#h-rmenu").onclick = radioMenu;
      let tmo = null;
      $("#rq").oninput = ev => {
        clearTimeout(tmo);
        tmo = setTimeout(() => {
          const q = ev.target.value.trim().toLowerCase();
          if (!q) return tabs.radio();
          S.radioSearch = q;
          const found = allStations().filter(st => (st.name + " " + st.group).toLowerCase().includes(q));
          list.innerHTML = "";
          const frag = document.createDocumentFragment();
          found.slice(0, 300).forEach(st => frag.appendChild(stationRow(st)));
          list.appendChild(frag);
          if (!found.length) list.innerHTML = `<div class="msg">Ничего не найдено</div>`;
          markPlaying();
          checkStations(found.slice(0, 30));
        }, 250);
      };
      list.innerHTML = "";
      const groupRow = (name, items, icon) => {
        const row = document.createElement("div");
        row.className = "row";
        row.innerHTML = `<div class="ico">${icon}</div><div class="meta"><div class="t">${esc(name)}</div><div class="a">${items.length} станций</div></div><span class="d">›</span>`;
        row.onclick = () => showStations(name, items, () => tabs.radio());
        list.appendChild(row);
      };
      if (favs.length) groupRow("★ Избранное", favs, "⭐");
      for (const [name, items] of groups) groupRow(name, items, name === "Мои станции" ? "🎙" : "📻");
      const b = document.createElement("button");
      b.className = "btn more"; b.textContent = "+ Добавить станцию по ссылке";
      b.onclick = addStationDialog;
      list.appendChild(b);
    },
    async nas() {
      if (native && native.noNas) {
        setHead(`<span class="grow">Сетевые папки</span>`);
        return msg("Браузер не умеет открывать сетевые папки (SMB), поэтому в расширении NAS недоступен.<br><br>Музыку с NAS слушайте в Qwidamp для Windows или на Android — там всё работает.");
      }
      if (S.nasPath) {
        const conns = await nasApi("list").catch(() => []);
        const c = conns.find(x => x.id === S.nasPath.id);
        if (c) return nasBrowse(c, S.nasPath.p);
        S.nasPath = null;
      }
      setHead(`<span class="grow">Сетевые папки</span><button class="btn" id="h-addnas">+ Подключить</button>`);
      $("#h-addnas").onclick = () => nasForm();
      msg("Загрузка…");
      let conns = [];
      try { conns = await nasApi("list"); } catch (e) { return msg(esc(e.message)); }
      list.innerHTML = "";
      if (!conns.length) {
        list.innerHTML = `<div class="msg">Подключите общую папку с музыкой на NAS или компьютере — например <b>\\\\192.168.1.57\\music</b>.<br><br>${DESKTOP ? "Компьютер" : "Телефон"} должен быть в той же сети, что и NAS.</div>`;
        const b = document.createElement("button"); b.className = "btn more primary"; b.textContent = "+ Подключить сетевую папку"; b.onclick = () => nasForm(); list.appendChild(b);
        return;
      }
      conns.forEach(c => {
        const row = document.createElement("div");
        row.className = "row";
        row.innerHTML = `<div class="ico">🗄</div><div class="meta"><div class="t">${esc(c.name)}</div><div class="a">${esc(c.addr)}${c.user ? " · " + esc(c.user) : " · гость"}</div></div><button class="like" aria-label="Настройки">⚙</button>`;
        row.onclick = e => { if (e.target.classList.contains("like")) { e.stopPropagation(); return nasForm(c); } nasBrowse(c, ""); };
        list.appendChild(row);
      });
    },
    async settings() {
      setHead("");
      // страницу рисуем сразу, данные аккаунта подставляем, когда ответит Яндекс
      let a = null;
      list.innerHTML = `<div class="settings">
        <h3>АККАУНТ</h3>
        <p id="s-acc">${S.uid ? "Загрузка…" : "Вход не выполнен"}</p>
        <p id="s-plus"></p>
        <button class="btn" id="s-logout">${S.uid ? "Выйти" : "Войти"}</button>
        <h3>КАЧЕСТВО ЗВУКА (ЯНДЕКС)</h3>
        <label><input type="radio" name="q" value="nq"> Обычное — MP3 до 192 кбит/с, экономит трафик</label>
        <label><input type="radio" name="q" value="hq"> Высокое — MP3 320 кбит/с</label>
        <label><input type="radio" name="q" value="lossless"> Без потерь — FLAC (нужен Плюс, ~30–40 МБ на трек)</label>
        <label><input type="checkbox" id="s-lwifi"> FLAC только по Wi-Fi, на мобильном интернете — MP3 320</label>
        <p class="muted" id="s-qnote"></p>
        <h3>ВОСПРОИЗВЕДЕНИЕ</h3>
        <label><input type="checkbox" id="s-autoplay"> Продолжать музыку при запуске приложения (удобно в машине)</label>
        <h3>ИИ-МУЗЫКА</h3>
        <p class="muted">Яндекс помечает треки: «полностью создан ИИ», «частично создан ИИ» (со слов правообладателя) и «возможно, создан ИИ» (по своему детектору).</p>
        <label><input type="radio" name="ai" value="skip"> Не играть ничего с метками ИИ, включая «возможно»</label>
        <label><input type="radio" name="ai" value="skipSure"> Не играть «полностью» и «частично» ИИ, «возможно» — только значок</label>
        <label><input type="radio" name="ai" value="mark"> Играть всё, но показывать значок ИИ</label>
        <label><input type="radio" name="ai" value="off"> Не проверять</label>
        ${DESKTOP ? `<h3>ОКНО</h3>
        ${S.wv2Missing ? `<div class="wv2">
        <p><b>Своё окно Qwidamp не запущено — нет компонента Microsoft Edge WebView2.</b> Сейчас плеер открыт в запасном окне Edge: с серым заголовком, без кнопок ⏮ ⏯ ⏭ на панели задач и без своего значка.</p>
        <p class="muted">WebView2 — бесплатный компонент Windows от Microsoft (на нём работают Teams, Office и многие программы). С ним Qwidamp открывается в своём окне в стиле Winamp: без лишней рамки, с кнопками на панели задач, запоминает размер и место. Установка — около минуты: скачайте установщик, запустите его и перезапустите Qwidamp.</p>
        <button class="btn primary" id="s-wv2">Скачать WebView2 с сайта Microsoft</button></div>` : ""}
        <label><input type="checkbox" id="s-tray"> Сворачивать в трей: кнопка «_» убирает окно к значку у часов, музыка играет дальше</label>
        <label><input type="checkbox" id="s-frame"> Показывать заголовок Windows (серая полоса сверху). Без него окно двигается за заголовок Winamp, двойной щелчок по нему — развернуть</label>` : ""}
        <h3>ОБНОВЛЕНИЯ</h3>
        <p id="s-ver">Версия: …</p>
        ${FDROID ? `<p class="muted">Эта версия установлена из F-Droid — обновления приходят через F-Droid.</p>` : `
        <label><input type="checkbox" id="s-auto"> Проверять обновления автоматически (раз в сутки)</label>
        <label><input type="checkbox" id="s-beta"> Получать бета-версии — новое раньше всех, но возможны ошибки (для тестирования)</label>
        <button class="btn" id="s-upd">Проверить обновления</button>
        <p id="upd-status" class="muted"></p>`}
        <h3>САМОДИАГНОСТИКА</h3>
        <p id="s-log">Журнал ошибок: …</p>
        <button class="btn" id="s-diag">Самодиагностика и отчёт об ошибке</button>
        <button class="btn" id="s-journal">Журнал ошибок</button>
        <p class="muted">Сообщения об ошибках и пожелания: <a href="#" id="s-issues">github.com/anridro/qwidamp/issues</a></p>
        <h3>СКИН WINAMP</h3>
        <p>Подходят классические скины Winamp 2 (.wsz). Тысячи скинов — на skins.webamp.org: скачайте файл, затем выберите его здесь.</p>
        <button class="btn" id="s-skin">Загрузить скин…</button>
        <button class="btn" id="s-skin-reset">Стандартный</button>
        <button class="btn" id="s-museum">Открыть skins.webamp.org</button>
        <h3>О ПРОГРАММЕ</h3>
        <p>Qwidamp — неофициальный клиент Яндекс Музыки. Интерфейс — Webamp (captbaritone/webamp, MIT).
        Протокол API — по MarshalX/yandex-music-api и acherkashin/yandex-music-open-api. Не связан с Яндексом.</p>
        <h3>ПОДДЕРЖАТЬ</h3>
        <div id="s-don">${donateHtml()}</div>
      </div>`;
      if (S.uid) {
        Promise.race([api("account/status"), new Promise((_, rej) => setTimeout(() => rej(new Error("Яндекс не ответил")), 10000))]).then(acc => {
          if (S.tab !== "settings" || !$("#s-acc")) return;
          a = acc && acc.account;
          $("#s-acc").textContent = a ? (a.displayName || a.login || "") + (a.login ? " (" + a.login + ")" : "") : "—";
          $("#s-plus").textContent = "Плюс: " + (acc && acc.plus && acc.plus.hasPlus ? "есть — полные треки" : "нет — Яндекс может отдавать только отрывки");
        }).catch(e => { if ($("#s-acc")) $("#s-acc").textContent = "Не удалось узнать данные аккаунта: " + e.message; });
      }
      $("#s-logout").onclick = async () => { if (S.uid) { await post("/api/logout"); location.reload(); } else { S.guest = false; showLogin(); } };
      fetch("/api/diag/info").then(x => x.json()).then(d => {
        $("#s-ver").textContent = "Версия: " + d.version + (updInfo && updInfo.newer ? " · доступна " + updInfo.latest : "") +
          (+d.updateChecked ? " · проверено " + new Date(+d.updateChecked).toLocaleString("ru") : "");
        if ($("#s-auto")) { $("#s-auto").checked = d.autoUpdate; $("#s-beta").checked = !!d.betaUpdates; }
        if ($("#s-tray")) { $("#s-tray").checked = d.trayMinimize !== false; $("#s-frame").checked = native.hostWindow ? !!d.hostFrame : !!d.nativeFrame; }
        document.querySelectorAll("input[name=q]").forEach(r => { r.checked = r.value === d.quality; });
        $("#s-lwifi").checked = d.losslessWifiOnly;
        $("#s-qnote").textContent = d.quality === "lossless" && d.losslessWifiOnly && d.metered ? "Сейчас мобильный интернет — играет MP3 320." : "Если у трека нет FLAC, играет MP3 320. Быстро переключать — кнопкой качества внизу экрана.";
        $("#s-log").textContent = "Журнал ошибок: " + d.log + (d.lastCrash ? " · был сбой приложения" : "");

      }).catch(() => { });
      document.querySelectorAll("input[name=ai]").forEach(r => {
        r.checked = r.value === S.aiMode;
        r.onchange = () => { S.aiMode = r.value; localStorage.setItem("aiMode", r.value); toast("ИИ-музыка: " + r.parentNode.textContent.trim()); };
      });
      $("#s-autoplay").checked = localStorage.getItem("autoplay") === "1";
      $("#s-autoplay").onchange = e => localStorage.setItem("autoplay", e.target.checked ? "1" : "0");
      document.querySelectorAll("input[name=q]").forEach(r => r.onchange = () => setQuality(r.value));
      $("#s-lwifi").onchange = async e => { await post("/api/pref", { k: "losslessWifiOnly", v: e.target.checked ? "1" : "0" }); refreshQuality(); };
      if ($("#s-auto")) $("#s-auto").onchange = e => post("/api/pref", { k: "autoUpdate", v: e.target.checked ? "1" : "0" });
      if ($("#s-tray")) {
        $("#s-tray").onchange = e => post("/api/pref", { k: "trayMinimize", v: e.target.checked ? "1" : "0" });
        $("#s-frame").onchange = async e => {
          await post("/api/pref", { k: "nativeFrame", v: e.target.checked ? "1" : "0" });
          if (native.setFrame) native.setFrame(e.target.checked);
          applyFrame(!e.target.checked);
        };
      }
      if ($("#s-beta")) $("#s-beta").onchange = async e => {
        await post("/api/pref", { k: "betaUpdates", v: e.target.checked ? "1" : "0" });
        toast(e.target.checked ? "Бета-версии включены — проверяю, есть ли новая" : "Только стабильные версии. Бета останется до выхода следующей стабильной", 4500);
        if (e.target.checked) checkUpdate(true);
      };
      if ($("#s-upd")) $("#s-upd").onclick = async () => {
        const r = await checkUpdate(true);
        if (r && r.newer) return;
        if (r) $("#upd-status").textContent = "Последняя версия: " + r.latest;
      };
      bindDonate($("#s-don"));
      if ($("#s-wv2")) $("#s-wv2").onclick = () => openExternal("https://go.microsoft.com/fwlink/p/?LinkId=2124703");
      $("#s-diag").onclick = runDiag;
      $("#s-journal").onclick = showJournal;
      $("#s-issues").onclick = e => { e.preventDefault(); openExternal("https://github.com/anridro/qwidamp/issues"); };
      $("#s-skin").onclick = () => $("#skinfile").click();
      $("#s-skin-reset").onclick = async () => { await fetch("/api/skin", { method: "DELETE" }); location.reload(); };
      $("#s-museum").onclick = () => openExternal("https://skins.webamp.org/");
    },
  };

  async function openPlaylist(p) {
    msg("Загрузка…");
    const owner = (p.owner && p.owner.uid) || p.uid || S.uid;
    const full = await api(`users/${owner}/playlists/${p.kind}`);
    let items = (full && full.tracks) || [];
    let tracks = unwrap(items).filter(t => t && t.title);
    if (tracks.length < items.length) tracks = await fetchTracks(items.map(x => x.id || (x.track && x.track.id)).filter(Boolean));
    const own = String(owner) === String(S.uid);
    const pl = Object.assign({}, p, { kind: p.kind, revision: full && full.revision, title: (full && full.title) || p.title });
    renderTracks(tracks, { ctx: own ? { playlist: pl, own: true, reload: () => openPlaylist(pl) } : {} });
    headActions(pl.title, tracks, `<button class="btn" id="h-back">‹</button>` + (own ? `<button class="btn" id="h-plmenu" title="Плейлист">⋮</button>` : ""));
    $("#h-back").onclick = () => switchTab("playlists");
    if (own) $("#h-plmenu").onclick = () => playlistMenu(pl, true);
  }

  // ---------------------------------------------------------------- правка медиатеки
  let ownPlaylists = null;
  async function myPlaylists(force) {
    if (!ownPlaylists || force) ownPlaylists = (await api(`users/${S.uid}/playlists/list`)) || [];
    return ownPlaylists;
  }
  const albumIdOf = t => (t && t.albums && t.albums[0] && t.albums[0].id) || (t && t.albumId) || null;
  const needLogin = () => { if (!S.uid) { toast("Нужен вход в Яндекс Музыку (⚙ → Войти)"); return true; } return false; };
  async function changePlaylist(p, diff) {
    const fresh = await api(`users/${S.uid}/playlists/${p.kind}`); // свежая ревизия: иначе Яндекс отклонит правку
    const r = await api(`users/${S.uid}/playlists/${p.kind}/change`, { form: { kind: p.kind, revision: fresh.revision, diff: JSON.stringify(diff) } });
    ownPlaylists = null;
    return { fresh, r };
  }
  async function addToPlaylist(p, tracks) {
    const items = tracks.filter(albumIdOf).map(t => ({ id: String(t.id), albumId: String(albumIdOf(t)) }));
    if (!items.length) throw new Error("У трека нет альбома — Яндекс не даёт добавить его в плейлист");
    const fresh = await api(`users/${S.uid}/playlists/${p.kind}`);
    const at = fresh.trackCount != null ? fresh.trackCount : (fresh.tracks || []).length;
    await api(`users/${S.uid}/playlists/${p.kind}/change`, { form: { kind: p.kind, revision: fresh.revision, diff: JSON.stringify([{ op: "insert", at, tracks: items }]) } });
    ownPlaylists = null;
    toast(`Добавлено в «${fresh.title || p.title}»`);
  }
  async function removeFromPlaylist(p, index, t, reload) {
    const { fresh } = await changePlaylist(p, [{ op: "delete", from: index, to: index + 1, tracks: [{ id: String(t.id), albumId: String(albumIdOf(t) || "") }] }]);
    toast(`Удалено из «${fresh.title || p.title}»: ${titleOf(t)}`);
    if (reload) reload();
  }
  function newPlaylist(tracks) {
    if (needLogin()) return;
    modal("Новый плейлист", `<div class="form"><label>Название</label><input id="pl-name" value="Мой плейлист" autocomplete="off"></div>
      <label class="chk"><input type="checkbox" id="pl-public"> Виден всем (публичный)</label>${tracks.length ? `<p class="muted">Сразу добавить: ${esc(titleOf(tracks[0]))}${tracks.length > 1 ? " и ещё " + (tracks.length - 1) : ""}</p>` : ""}`, [
      { text: "Отмена" },
      { text: "Создать", cls: "primary", onClick: async () => {
        const title = ($("#pl-name").value || "").trim() || "Мой плейлист";
        try {
          const p = await api(`users/${S.uid}/playlists/create`, { form: { title, visibility: $("#pl-public").checked ? "public" : "private" } });
          ownPlaylists = null;
          if (tracks.length && p) await addToPlaylist(p, tracks);
          else toast(`Плейлист «${title}» создан`);
          if (S.tab === "playlists") tabs.playlists();
        } catch (e) { toast(e.message); }
      } }]);
    setTimeout(() => { const i = $("#pl-name"); if (i) { i.focus(); i.select(); } }, 50);
  }
  function renamePlaylist(p, after) {
    modal("Переименовать плейлист", `<div class="form"><label>Название</label><input id="pl-name" value="${esc(p.title || "")}" autocomplete="off"></div>`, [
      { text: "Отмена" },
      { text: "Сохранить", cls: "primary", onClick: async () => {
        const value = ($("#pl-name").value || "").trim();
        if (!value) return true;
        try {
          await api(`users/${S.uid}/playlists/${p.kind}/name`, { form: { value } });
          p.title = value; ownPlaylists = null;
          toast("Переименовано: «" + value + "»");
          if (after) after(); else if (S.tab === "playlists") tabs.playlists();
        } catch (e) { toast(e.message); }
      } }]);
    setTimeout(() => { const i = $("#pl-name"); if (i) { i.focus(); i.select(); } }, 50);
  }
  function deletePlaylist(p) {
    modal("Удалить плейлист?", `<p>«${esc(p.title)}» будет удалён из вашей медиатеки Яндекс Музыки. Сами треки останутся в Яндексе.</p>`, [
      { text: "Отмена" },
      { text: "Удалить", cls: "danger", onClick: async () => {
        try {
          await api(`users/${S.uid}/playlists/${p.kind}/delete`, { method: "POST" });
          ownPlaylists = null;
          toast("Плейлист удалён");
          switchTab("playlists");
        } catch (e) { toast(e.message); }
      } }]);
  }
  async function playlistTracks(p) {
    const full = await api(`users/${S.uid}/playlists/${p.kind}`);
    const items = (full && full.tracks) || [];
    let tracks = unwrap(items).filter(t => t && t.title);
    if (tracks.length < items.length) tracks = await fetchTracks(items.map(x => x.id || (x.track && x.track.id)).filter(Boolean));
    return tracks;
  }
  function playlistMenu(p, inside) {
    sheet(p.title || "Плейлист", [
      inside ? null : { label: "Открыть", onClick: () => openPlaylist(p) },
      { label: "Играть", onClick: async () => { const t = await playlistTracks(p); if (!t.length) return toast("Плейлист пуст"); playList(t, 0, { kind: "list" }); } },
      { label: "Перемешать и играть", onClick: async () => { const t = (await playlistTracks(p)).filter(playable); for (let i = t.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [t[i], t[j]] = [t[j], t[i]]; } if (!t.length) return toast("Плейлист пуст"); playList(t, 0, { kind: "list" }); } },
      { label: "Добавить в очередь", onClick: async () => { const t = await playlistTracks(p); await appendToQueue(t); toast("В очереди: " + t.length + " тр."); } },
      "-",
      { label: "Переименовать…", onClick: () => renamePlaylist(p, inside ? () => openPlaylist(p) : null) },
      { label: "Удалить плейлист…", danger: true, onClick: () => deletePlaylist(p) },
    ]);
  }
  async function playlistPicker(tracks, back) {
    if (needLogin()) return;
    let pls;
    try { pls = await myPlaylists(); } catch (e) { return toast(e.message); }
    sheet("Добавить в плейлист", [
      { label: "Новый плейлист…", hint: "создать", onClick: () => newPlaylist(tracks) },
      pls.length ? "-" : null,
      ...pls.map(p => ({ label: p.title, hint: p.trackCount != null ? p.trackCount + " тр." : "", onClick: async () => { try { await addToPlaylist(p, tracks); } catch (e) { toast(e.message); } } })),
    ], back);
  }
  async function insertNext(tracks) {
    if (aiSkipping()) await aiCheck(tracks, 5000);
    const ok = tracks.filter(t => playable(t) && !aiBlocked(t));
    if (!ok.length) return toast(tracks.some(aiBlocked) ? "Трек скрыт фильтром ИИ-контента (⚙ → Настройки)" : "Трек недоступен");
    const st = state().playlist, before = new Set(st.trackOrder), cur = currentIndex();
    S.queue.push(...ok);
    wa.appendTracks(ok.map(toWebamp));
    const order = state().playlist.trackOrder;
    const added = order.filter(id => !before.has(id)), rest = order.filter(id => before.has(id));
    if (cur >= 0 && added.length) {
      rest.splice(cur + 1, 0, ...added);
      wa.store.dispatch({ type: "SET_TRACK_ORDER", trackOrder: rest });
      toast("Следующим: " + titleOf(ok[0]));
    } else if (added.length) {
      wa.store.dispatch({ type: "PLAY_TRACK", id: added[0] });
    }
  }
  async function dislike(t) {
    if (needLogin()) return;
    try {
      await api(`users/${S.uid}/dislikes/tracks/add-multiple`, { form: { "track-ids": String(t.id) } });
      toast("Яндекс больше не будет предлагать: " + titleOf(t));
      const cur = currentYm();
      if (cur && String(cur.id) === String(t.id)) wa.nextTrack();
    } catch (e) { toast(e.message); }
  }
  // Меню трека — как в Яндекс Музыке: волна по треку, повтор, очередь, звук, плейлист, поделиться, переходы.
  // ctx.playing — меню играющего трека (кнопка ⋮ рядом с ♥ внизу).
  function trackLink(t) { const al = albumIdOf(t); return al ? `https://music.yandex.ru/album/${al}/track/${t.id}` : `https://music.yandex.ru/track/${t.id}`; }
  function shareTrack(t) {
    const text = titleOf(t) + (artistsOf(t) ? " — " + artistsOf(t) : "") + "\n" + trackLink(t);
    if (native && native.share) return native.share(text);
    if (navigator.share) return navigator.share({ title: titleOf(t), text, url: trackLink(t) }).catch(() => { });
    copyText(text); toast("Ссылка скопирована");
  }
  function trackMenu(t, ctx = {}) {
    if (!t || !t.id) return;
    const liked = S.likes.has(String(t.id)), al = albumIdOf(t);
    const self = () => trackMenu(t, ctx);
    const back = () => { const tab = S.tab; return () => switchTab(tab); };
    const goLib = () => { if (S.mode !== "lib") setMode("lib"); };
    const eqOpen = !!(waState().windows.genWindows.equalizer || {}).open;
    sheet(titleOf(t) + (artistsOf(t) ? " — " + artistsOf(t) : ""), [
      { label: "Текст песни", hint: ctx.playing ? "с прокруткой" : "", onClick: () => showLyrics(t, !!ctx.playing) },
      { label: "Моя волна по треку", hint: "похожая музыка", onClick: () => { if (!needLogin()) waveStart("track:" + t.id, "Волна по треку «" + titleOf(t) + "»"); } },
      "-",
      ctx.playing ? { label: "Повторять трек", checked: !!S.repeatOne, onClick: () => { S.repeatOne = !S.repeatOne; toast(S.repeatOne ? "Трек будет повторяться" : "Повтор трека выключен"); } } : null,
      ctx.playing ? { label: "Открыть очередь", hint: "плейлист Winamp", onClick: () => setMode("player") } : null,
      { label: "Настройки звука", sub: () => [
        ...["nq", "hq", "lossless"].map(q => ({ label: "Качество: " + QLABEL[q], checked: S.quality === q, onClick: () => setQuality(q) })),
        "-",
        { label: "Эквалайзер", checked: eqOpen, onClick: () => { if (S.mode !== "player") setMode("player"); waDispatch({ type: "TOGGLE_WINDOW", windowId: "equalizer" }); setTimeout(layout, 50); } },
      ] },
      "-",
      ctx.playing ? null : { label: "Играть следующим", onClick: () => insertNext([t]) },
      ctx.playing ? null : { label: "Добавить в очередь", onClick: async () => { await appendToQueue([t]); toast("В очереди: " + titleOf(t)); } },
      { label: "Добавить в плейлист", keep: true, onClick: () => playlistPicker([t], self) },
      { label: "Поделиться", sub: [
        { label: "Скопировать ссылку", onClick: () => { copyText(trackLink(t)); toast("Ссылка скопирована"); } },
        { label: "Отправить…", hint: "в мессенджер, почту", onClick: () => shareTrack(t) },
      ] },
      "-",
      { label: liked ? "Убрать из «Мне нравится»" : "Мне нравится ♥", onClick: () => { if (!needLogin()) toggleLike(t); } },
      { label: "Не рекомендовать", hint: "дизлайк", onClick: () => dislike(t) },
      ctx.own && ctx.playlist ? { label: "Удалить из этого плейлиста", danger: true, onClick: async () => { try { await removeFromPlaylist(ctx.playlist, ctx.index, t, ctx.reload); } catch (e) { toast(e.message); } } } : null,
      "-",
      al ? { label: "Перейти к треку", hint: "в альбоме", onClick: async () => { goLib(); const b = back(); await openAlbum({ id: al, title: (t.albums && t.albums[0] && t.albums[0].title) || "" }, b); flashTrack(t.id); } } : null,
      al ? { label: "Перейти к альбому", onClick: () => { goLib(); openAlbum({ id: al, title: (t.albums && t.albums[0] && t.albums[0].title) || "" }, back()); } } : null,
      ...(t.artists || []).filter(a => a && a.id && !a.various).slice(0, 4).map((a, i, arr) => ({ label: arr.length > 1 ? "Перейти к исполнителю: " + a.name : "Перейти к исполнителю", onClick: () => { goLib(); openArtist(a, back()); } })),
    ]);
  }
  // ---- текст песни (из Яндекс Музыки). У играющего трека — синхронный (LRC): строка подсвечивается, щелчок — перемотка
  async function showLyrics(t, playing) {
    const title = titleOf(t) + (artistsOf(t) ? " — " + artistsOf(t) : "");
    const li = t.lyricsInfo;
    if (li && !li.hasAvailableTextLyrics && !li.hasAvailableSyncLyrics) return toast("У этого трека в Яндекс Музыке нет текста");
    modal(title, `<div class="lyrics"><p class="muted">Загружаю текст…</p></div>`, [{ text: "Закрыть" }]);
    const box = $("#modal .lyrics");
    const get = f => fetch("/api/lyrics?" + new URLSearchParams({ id: String(t.id), format: f })).then(r => r.json()).catch(e => ({ error: e.message }));
    let r = playing && (!li || li.hasAvailableSyncLyrics) ? await get("LRC") : null;
    if (!r || r.none || r.error || !r.text) r = await get("TEXT");
    if (!box.isConnected || $("#modal").hidden) return;
    if (r.error) { box.innerHTML = `<p class="err">${esc(r.error)}</p>`; return; }
    if (r.none || !r.text || !r.text.trim()) { box.innerHTML = `<p class="muted">У этого трека в Яндекс Музыке нет текста.</p>`; return; }
    if (r.format !== "LRC") { box.innerHTML = `<div class="ly-text">${esc(r.text.trim())}</div><p class="muted ly-src">Текст: Яндекс Музыка</p>`; return; }
    // [мм:сс.сс] строка
    const lines = [];
    r.text.split(/\r?\n/).forEach(l => {
      const m = l.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
      if (m) lines.push({ at: +m[1] * 60 + +m[2], text: m[3] });
    });
    if (!lines.length) { box.innerHTML = `<div class="ly-text">${esc(r.text.trim())}</div>`; return; }
    box.innerHTML = lines.map((l, i) => `<div class="ly" data-i="${i}">${esc(l.text) || "♪"}</div>`).join("") + `<p class="muted ly-src">Текст: Яндекс Музыка · щёлкните строку — перемотка</p>`;
    box.querySelectorAll(".ly").forEach(el => el.onclick = () => wa.seekToTime(lines[+el.dataset.i].at));
    const key = currentUrl();
    let cur = -1, userAt = 0;
    box.addEventListener("wheel", () => { userAt = Date.now(); }, { passive: true });
    box.addEventListener("touchmove", () => { userAt = Date.now(); }, { passive: true });
    const tick = () => {
      if ($("#modal").hidden || !box.isConnected || currentUrl() !== key) return clearInterval(timer);
      const pos = state().media.timeElapsed || 0;
      let i = -1;
      for (let k = 0; k < lines.length && lines[k].at <= pos + 0.15; k++) i = k;
      if (i === cur) return;
      const old = box.querySelector(".ly.on"); if (old) old.classList.remove("on");
      cur = i;
      const el = i >= 0 && box.querySelector(`.ly[data-i="${i}"]`);
      if (el) { el.classList.add("on"); if (Date.now() - userAt > 4000) box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2, behavior: "smooth" }); }
    };
    const timer = setInterval(tick, 250);
    tick();
  }
  // «Перейти к треку»: строка трека в альбоме — по центру и подсвечена
  function flashTrack(id) {
    const row = list.querySelector(`.row[data-id="${CSS.escape(String(id))}"]`);
    if (!row) return;
    noteUser();
    row.scrollIntoView({ block: "center" });
    row.classList.add("flash");
    setTimeout(() => row.classList.remove("flash"), 2500);
  }
  // ⋮ внизу рядом с ♥ — меню играющего трека
  $("#morebtn").onclick = async () => {
    let t = currentYm();
    if (!t) return toast("Меню трека — для музыки из Яндекса");
    if (!t.artists) { try { const r = await api("tracks/" + t.id); if (r && r[0]) t = r[0]; } catch (e) { } }
    trackMenu(t, { playing: true });
  };

  $("#searchform").onsubmit = async e => {
    e.preventDefault();
    const q = $("#q").value.trim();
    if (!q) return;
    $("#q").blur();
    msg("Ищу…");
    try {
      const r = await api("search?" + new URLSearchParams({ text: q, type: "track", page: "0", nocorrect: "false" }));
      const tracks = (r && r.tracks && r.tracks.results) || [];
      S.lastSearch = tracks;
      if (!tracks.length) return msg("Ничего не найдено");
      renderTracks(tracks);
      headActions(`«${q}»`, tracks);
    } catch (err) { msg(esc(err.message)); }
  };

  // Активная вкладка — посередине полосы (с учётом закреплённой ⚙), чтобы её было видно; заодно активный жанр.
  // Только после поворота телефона / заметной смены ширины окна и при возврате в медиатеку, с паузой 1,5 с —
  // и не трогаем полосу, если её листали последние 20 с (пусть стоит там, куда её сдвинули).
  let tabsUserAt = 0;
  function focusTab(smooth) {
    const t = $("#tabs"), btn = t && t.querySelector("button.on");
    if (!btn || !t.clientWidth || Date.now() - tabsUserAt < 20000) return;
    const gear = t.querySelector('button[data-tab="settings"]'), gw = gear && btn !== gear ? gear.offsetWidth : 0;
    const at = (box, el) => box.scrollLeft + el.getBoundingClientRect().left - box.getBoundingClientRect().left; // позиция внутри прокрутки
    const left = at(t, btn) - (t.clientWidth - gw - btn.offsetWidth) / 2;
    t.scrollTo({ left: Math.max(0, left), behavior: smooth ? "smooth" : "auto" });
    const g = list.querySelector(".genre-list"), gon = g && g.querySelector("button.on");
    if (gon) g.scrollLeft = at(g, gon) - g.clientWidth / 2 + gon.offsetWidth / 2;
  }
  // нажатая вкладка: только докрутить, если она видна не целиком (без прыжка в центр)
  function revealTab() {
    const t = $("#tabs"), btn = t && t.querySelector("button.on");
    if (!btn || !t.clientWidth) return;
    const gear = t.querySelector('button[data-tab="settings"]'), gw = gear && btn !== gear ? gear.offsetWidth : 0;
    const tr = t.getBoundingClientRect(), br = btn.getBoundingClientRect();
    if (br.left < tr.left) t.scrollBy({ left: br.left - tr.left - 8, behavior: "smooth" });
    else if (br.right > tr.right - gw) t.scrollBy({ left: br.right - (tr.right - gw) + 8, behavior: "smooth" });
  }
  let focusT = null, lastTabsW = innerWidth;
  const refocus = (delay = 1500) => { clearTimeout(focusT); focusT = setTimeout(() => focusTab(true), delay); };
  addEventListener("resize", () => {
    if (Math.abs(innerWidth - lastTabsW) < 40) return; // клавиатура, мелкие изменения — не трогаем
    lastTabsW = innerWidth; refocus();
  });
  if (screen.orientation) screen.orientation.addEventListener("change", () => refocus());
  else addEventListener("orientationchange", () => refocus());
  async function switchTab(name) {
    S.tab = name;
    document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
    $("#searchbar").hidden = name !== "search";
    revealTab();
    try { await tabs[name](); } catch (e) { logError("вкладка " + name, e && (e.stack || e.message)); msg("Ошибка: " + esc(e.message)); }
  }
  document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => switchTab(b.dataset.tab));
  $("#likebtn").onclick = () => {
    const t = currentYm();
    if (t && t.title && S.uid) return toggleLike(t);
    if (!S.uid) return toast("♥ ставится в Яндекс Музыке — нужен вход (⚙ → Войти)");
    likeElsewhere();
  };
  // NAS, радио, Jamendo: ищем тот же трек в Яндекс Музыке и предлагаем поставить ♥ найденному
  async function likeElsewhere() {
    const tr = state().tracks[state().playlist.currentTrack];
    if (!tr) return;
    const clean = x => String(x || "").replace(/\.(mp3|flac|m4a|ogg|wav|ape|wv|opus)$/i, "").replace(/^\d{1,3}[\s.\-_]+/, "").replace(/[_]+/g, " ").trim();
    let artist = clean(tr.artist), title = clean(tr.title || tr.defaultName);
    if (/^(в эфире|радио)$/i.test(title)) return toast("Название песни ещё не пришло от радиостанции — попробуйте через несколько секунд");
    // имя файла «Исполнитель - Название» точнее, чем имя папки, которое стоит вместо исполнителя
    if (/ - /.test(title) && (!artist || String(tr.url || "").startsWith("/nas/"))) [artist, title] = [title.split(" - ")[0], title.split(" - ").slice(1).join(" - ")];
    if (/^(nas|радио|jamendo|музыка|music)$/i.test(artist)) artist = "";
    const q = (artist ? artist + " " : "") + title;
    if (!title) return toast("Не знаю, как называется этот трек");
    toast("Ищу «" + q + "» в Яндекс Музыке…");
    let found = [];
    try {
      const r = await api("search?" + new URLSearchParams({ text: q, type: "track", page: "0", nocorrect: "false" }));
      found = ((r && r.tracks && r.tracks.results) || []).filter(playable).slice(0, 5);
    } catch (e) { return toast(e.message); }
    if (!found.length) return toast("В Яндекс Музыке не нашёл: " + q);
    sheet("♥ — найдено в Яндекс Музыке", [
      ...found.map(f => ({ label: titleOf(f), hint: artistsOf(f), checked: S.likes.has(String(f.id)),
        onClick: () => { if (S.likes.has(String(f.id))) toast("Уже в «Мне нравится»"); else toggleLike(f); } })),
      "-",
      { label: "Показать результаты поиска", onClick: () => { setMode("lib"); switchTab("search"); const i = $("#q"); if (i) { i.value = q; i.form ? i.form.requestSubmit() : null; } } },
    ]);
  }
  // полоса вкладок: колесо мыши листает её вбок, стрелки по бокам — когда вкладки не помещаются
  (() => {
    const t = $("#tabs"), l = $("#tabs-l"), r = $("#tabs-r");
    const upd = () => {
      const more = t.scrollWidth - t.clientWidth > 2;
      l.hidden = !more || t.scrollLeft <= 2;
      r.hidden = !more || t.scrollLeft >= t.scrollWidth - t.clientWidth - 2;
    };
    const touched = () => { tabsUserAt = Date.now(); };
    // колесо и тачпад: ровно на сколько прокрутили, без рывков по 60 точек
    t.addEventListener("wheel", e => {
      const d = Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (!d || t.scrollWidth <= t.clientWidth) return;
      e.preventDefault(); touched();
      t.scrollLeft += e.deltaMode === 1 ? d * 30 : d;
    }, { passive: false });
    t.addEventListener("touchstart", touched, { passive: true });
    t.addEventListener("touchmove", touched, { passive: true });
    // мышью полосу можно тянуть, как пальцем; если тянули — это не нажатие на вкладку
    let drag = null;
    t.addEventListener("pointerdown", e => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      drag = { x: e.clientX, left: t.scrollLeft, moved: false };
    });
    addEventListener("pointermove", e => {
      if (!drag) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved && Math.abs(dx) < 6) return;
      drag.moved = true; touched();
      t.style.scrollBehavior = "auto";
      t.scrollLeft = drag.left - dx;
    });
    addEventListener("pointerup", () => { if (drag && drag.moved) setTimeout(() => { drag = null; t.style.scrollBehavior = ""; }, 0); else drag = null; });
    t.addEventListener("click", e => { if (drag && drag.moved) { e.stopPropagation(); e.preventDefault(); } }, true);
    t.addEventListener("scroll", upd, { passive: true });
    window.addEventListener("resize", upd);
    l.onclick = () => t.scrollBy({ left: -Math.max(120, t.clientWidth * 0.6), behavior: "smooth" });
    r.onclick = () => t.scrollBy({ left: Math.max(120, t.clientWidth * 0.6), behavior: "smooth" });
    setTimeout(upd, 300);
    setInterval(upd, 1500);
  })();

  // ---------------------------------------------------------------- Моя волна
  const WAVE = "user:onyourwave";
  const waveTrackId = t => t.albums && t.albums[0] ? `${t.id}:${t.albums[0].id}` : String(t.id);
  async function waveFeedback(type, extra) {
    try {
      const q = S.wave.batchId ? "?batch-id=" + encodeURIComponent(S.wave.batchId) : "";
      await api(`rotor/station/${S.wave.station}/feedback${q}`, { json: Object.assign({ type, timestamp: new Date().toISOString(), from: "Qwidamp" }, extra || {}) });
    } catch (e) { /* не критично */ }
  }
  async function waveBatch(lastId) {
    const p = new URLSearchParams({ settings2: "true" });
    if (lastId) p.set("queue", lastId);
    const r = await api(`rotor/station/${S.wave.station}/tracks?` + p);
    S.wave.batchId = r && r.batchId;
    return unwrap(r && r.sequence);
  }
  // station — «user:onyourwave» (Моя волна) или жанровая станция «genre:rock» и т. п.
  async function waveStart(station, name) {
    if (typeof station !== "string") station = null;
    // «Моя волна» с выбранным занятием — это отдельная волна Яндекса (activity:…)
    if (!station && S.wave.activity) { station = S.wave.activity; name = "Моя волна · " + ((WAVE_SET[0].items.find(x => x[0] === S.wave.activity) || [])[1] || "занятие"); }
    S.wave.station = station || WAVE;
    S.wave.name = station ? (name || station) : "Моя волна";
    S.wave.batchId = null;
    try {
      toast("Запускаю «" + S.wave.name + "»…");
      if (S.wave.station === WAVE) try {
        await api(`rotor/station/${WAVE}/settings3`, { json: { moodEnergy: S.wave.mood, diversity: S.wave.diversity || "default", language: S.wave.language || "any" } });
      } catch (e) { /* настройки не обязательны */ }
      let tracks = await waveBatch();
      for (let tries = 0; aiSkipping() && tracks.length && tries < 3; tries++) {
        await aiCheck(tracks, 5000);
        if (tracks.some(t => !aiBlocked(t))) break;
        tracks = await waveBatch(waveTrackId(tracks[tracks.length - 1]));
      }
      if (!tracks.length) return toast("Волна не вернула треков");
      await playList(tracks, 0, { kind: "wave", station: S.wave.station });
      remember({ kind: "wave", station: S.wave.station, name: S.wave.name, from: S.wave.name || "Моя волна" });
      waveFeedback("radioStarted", { from: "Qwidamp" });
      refreshWaveTab();
    } catch (e) { toast(e.message); }
  }
  // Список играющей волны — под кнопками, а не вместо них
  function waveList(isMyWave) {
    if (!(S.source && S.source.kind === "wave" && S.queue.length)) return;
    if ((S.wave.station === WAVE) !== isMyWave) return;
    list.querySelectorAll(".row, .wave-now").forEach(x => x.remove());
    list.insertAdjacentHTML("beforeend", `<div class="crumbs wave-now">Сейчас играет: ${esc(S.wave.name)} · ${S.queue.length}</div>`);
    renderTracks(S.queue, { source: { kind: "wave", station: S.wave.station }, append: true });
  }
  function refreshWaveTab() {
    if (S.tab === "wave") { waveList(true); const b = $("#wave-go"); if (b) b.classList.toggle("on", S.wave.station === WAVE); }
    else if (S.tab === "genres") { waveList(false); list.querySelectorAll(".genre-list button").forEach(x => x.classList.toggle("on", x.dataset.g === S.wave.station)); }
  }
  const GENRES_FALLBACK = [["pop", "Поп"], ["rock", "Рок"], ["electronics", "Электроника"], ["rap", "Рэп и хип-хоп"], ["indie", "Инди"], ["alternative", "Альтернатива"],
    ["metal", "Метал"], ["dance", "Танцевальная"], ["rnb", "R&B"], ["jazz", "Джаз"], ["classicalmusic", "Классика"], ["folk", "Фолк"], ["soundtrack", "Саундтреки"],
    ["relax", "Для отдыха"], ["estrada", "Эстрада"], ["shanson", "Шансон"], ["reggae", "Регги"], ["blues", "Блюз"], ["country", "Кантри"], ["children", "Детская"]]
    .map(([t, n]) => ({ id: "genre:" + t, name: n }));
  let genresCache = null;
  async function loadGenres() {
    if (genresCache) return genresCache;
    try {
      const r = await api("rotor/stations/list?language=ru");
      const g = (r || []).map(x => x && x.station).filter(st => st && st.id && st.id.type === "genre" && !st.parentId)
        .map(st => ({ id: st.id.type + ":" + st.id.tag, name: st.name }));
      if (g.length >= 5) return (genresCache = g);
    } catch (e) { /* без входа или сеть — берём встроенный список */ }
    return GENRES_FALLBACK;
  }
  async function waveMore() {
    if (S.wave.loading) return;
    S.wave.loading = true;
    try {
      // если вся пачка оказалась ИИ-треками — берём следующую (до 3 раз)
      let last = S.queue[S.queue.length - 1];
      for (let tries = 0, before = S.queue.length; tries < 3 && S.queue.length === before; tries++) {
        const tracks = await waveBatch(last ? waveTrackId(last) : null);
        if (!tracks.length) break;
        last = tracks[tracks.length - 1];
        const have = new Set(S.queue.map(t => String(t.id)));
        await appendToQueue(tracks.filter(t => !have.has(String(t.id))));
      }
      refreshWaveTab();
    } catch (e) { /* попробуем на следующем треке */ }
    S.wave.loading = false;
  }

  // ---------------------------------------------------------------- кириллица в бегущей строке
  // У скинов Winamp 2 растровый шрифт (text.bmp) только латинский — русские буквы рисуем сами
  // в той же сетке 5×6, цветами текущего скина (берём их из латинской «a»).
  const CYR = {
    "а": [".##.", "#..#", "####", "#..#", "#..#", "#..#"], "б": ["####", "#...", "###.", "#..#", "#..#", "###."],
    "в": ["###.", "#..#", "###.", "#..#", "#..#", "###."], "г": ["####", "#...", "#...", "#...", "#...", "#..."],
    "д": ["..##", ".#.#", ".#.#", ".#.#", "####", "#..#"], "е": ["####", "#...", "###.", "#...", "#...", "####"],
    "ё": [".#.#", "####", "#...", "###.", "#...", "####"], "ж": ["#.#.#", "#.#.#", ".###.", "#.#.#", "#.#.#", "#.#.#"],
    "з": ["###.", "...#", ".##.", "...#", "...#", "###."], "и": ["#..#", "#..#", "#.##", "##.#", "#..#", "#..#"],
    "й": [".##.", "#..#", "#.##", "##.#", "#..#", "#..#"], "к": ["#..#", "#.#.", "##..", "##..", "#.#.", "#..#"],
    "л": [".###", ".#.#", ".#.#", ".#.#", ".#.#", "#..#"], "м": ["#..#", "####", "####", "#..#", "#..#", "#..#"],
    "н": ["#..#", "#..#", "####", "#..#", "#..#", "#..#"], "о": [".##.", "#..#", "#..#", "#..#", "#..#", ".##."],
    "п": ["####", "#..#", "#..#", "#..#", "#..#", "#..#"], "р": ["###.", "#..#", "###.", "#...", "#...", "#..."],
    "с": [".###", "#...", "#...", "#...", "#...", ".###"], "т": ["###.", ".#..", ".#..", ".#..", ".#..", ".#.."],
    "у": ["#..#", "#..#", "#..#", ".###", "...#", "###."], "ф": [".#..", "###.", "#.#.", "#.#.", "###.", ".#.."],
    "х": ["#..#", "#..#", ".##.", ".##.", "#..#", "#..#"], "ц": ["#.#.", "#.#.", "#.#.", "#.#.", "####", "...#"],
    "ч": ["#..#", "#..#", "#..#", ".###", "...#", "...#"], "ш": ["#.#.#", "#.#.#", "#.#.#", "#.#.#", "#.#.#", "#####"],
    "щ": ["#.#.#", "#.#.#", "#.#.#", "#.#.#", "#####", "....#"], "ъ": ["##..", ".#..", ".##.", ".#.#", ".#.#", ".##."],
    "ы": ["#...#", "#...#", "###.#", "#.#.#", "#.#.#", "###.#"], "ь": ["#...", "#...", "###.", "#..#", "#..#", "###."],
    "э": ["###.", "...#", ".###", "...#", "...#", "###."], "ю": ["#..#.", "#.#.#", "###.#", "#.#.#", "#.#.#", "#..#."],
    "я": [".###", "#..#", ".###", ".#.#", "#..#", "#..#"],
  };
  async function installCyrillicFont() {
    const probe = document.createElement("span");
    probe.className = "character character-97";
    probe.style.cssText = "position:absolute;left:-99px;top:0;width:5px;height:6px";
    const host = document.getElementById("webamp") || $("#wa");
    host.appendChild(probe);
    const bg = getComputedStyle(probe).backgroundImage;
    probe.remove();
    const m = bg && bg.match(/url\("?(.*?)"?\)$/);
    let fg = [0, 226, 0, 255], back = [0, 0, 0, 255];
    if (m) {
      try {
        const img = new Image();
        img.src = m[1];
        await img.decode();
        const c = document.createElement("canvas"); c.width = 5; c.height = 6;
        const g = c.getContext("2d"); g.drawImage(img, 0, 0);
        back = Array.from(g.getImageData(0, 0, 1, 1).data);   // угол «a» — фон
        fg = Array.from(g.getImageData(0, 2, 1, 1).data);     // левая палочка «a» — цвет текста
      } catch (e) { /* остаются цвета по умолчанию */ }
    }
    const c = document.createElement("canvas"); c.width = 5; c.height = 6;
    const g = c.getContext("2d");
    let css = "";
    for (const [ch, rows] of Object.entries(CYR)) {
      const d = g.createImageData(5, 6);
      for (let y = 0; y < 6; y++) for (let x = 0; x < 5; x++) {
        const on = rows[y][x] === "#";
        d.data.set(on ? fg : back, (y * 5 + x) * 4);
      }
      g.putImageData(d, 0, 0);
      css += `#webamp .character-${ch.charCodeAt(0)}{background-image:url(${c.toDataURL()})}\n`;
    }
    let st = document.getElementById("cyr-font");
    if (!st) { st = document.createElement("style"); st.id = "cyr-font"; document.head.appendChild(st); }
    st.textContent = css;
  }


  // ---- «QWIDAMP» вместо «WINAMP» в заголовке главного окна (у любого скина)
  // Находим надпись в картинке заголовка (столбцы, не похожие на полоски слева), закрашиваем полосками
  // и пишем QWIDAMP своим пиксельным шрифтом цветами исходной надписи.
  const TITLE_FONT = { // 6 строк, двойные штрихи — как у надписи Winamp
    Q: [".####.", "##..##", "##..##", "##.###", "##..##", ".###.#"], W: ["##...##", "##...##", "##.#.##", "##.#.##", "#######", ".##.##."],
    I: ["##", "##", "##", "##", "##", "##"], D: ["#####.", "##..##", "##..##", "##..##", "##..##", "#####."],
    A: [".####.", "##..##", "##..##", "######", "##..##", "##..##"], M: ["##...##", "###.###", "#######", "##.#.##", "##...##", "##...##"],
    P: ["#####.", "##..##", "##..##", "#####.", "##....", "##...."],
  };
  async function retitle(url) {
    const img = new Image(); img.src = url; await img.decode();
    const W = img.naturalWidth, H = img.naturalHeight;
    if (W < 200 || H < 8) return null;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, W, H), px = (x, y) => (y * W + x) * 4;
    const lum = (x, y) => { const i = px(x, y); return d.data[i] * .3 + d.data[i + 1] * .59 + d.data[i + 2] * .11; };
    const diff = (a, b) => { let s = 0; for (let y = 0; y < H; y++) for (let k = 0; k < 3; k++) s += Math.abs(d.data[px(a, y) + k] - d.data[px(b, y) + k]); return s / H; };
    // надпись — столбцы, резко отличающиеся от соседей (полоски вдоль строки плавные); кластер около центра
    const busy = x => diff(x, x - 1) > 25 || diff(x, x + 1) > 25;
    let lo = -1, hi = -1, gap = 0;
    for (let x = Math.round(W / 2); x > 60; x--) { if (busy(x)) { lo = x; gap = 0; } else if (lo > 0 && ++gap > 5) break; }
    gap = 0;
    for (let x = Math.round(W / 2); x < W - 50; x++) { if (busy(x)) { hi = x; gap = 0; } else if (hi > 0 && ++gap > 5) break; }
    if (lo < 0 || hi < 0 || hi - lo < 15 || hi - lo > 130) return null;
    // яркость букв и фона, строки с буквами
    let bl = 0, dl = 255;
    for (let y = 0; y < H; y++) for (let x = lo; x <= hi; x++) { const l = lum(x, y); bl = Math.max(bl, l); dl = Math.min(dl, l); }
    if (bl - dl < 50) return null;
    const mostFreq = test => {
      const f = new Map(); let best = null, bn = 0;
      for (let y = 0; y < H; y++) for (let x = lo; x <= hi; x++) {
        if (!test(lum(x, y))) continue;
        const i = px(x, y), k = d.data[i] + "," + d.data[i + 1] + "," + d.data[i + 2], n = (f.get(k) || 0) + 1;
        f.set(k, n); if (n > bn) { bn = n; best = [d.data[i], d.data[i + 1], d.data[i + 2], 255]; }
      }
      return best;
    };
    const ink = mostFreq(l => l > bl - (bl - dl) * .25), plain = mostFreq(l => l < dl + (bl - dl) * .25);
    let top = H, bot = -1;
    for (let y = 0; y < H; y++) {
      let n = 0; for (let x = lo; x <= hi; x++) if (lum(x, y) > bl - (bl - dl) * .35) n++;
      if (n >= 3) { top = Math.min(top, y); bot = Math.max(bot, y); }
    }
    if (bot < 0 || !ink || !plain) return null;
    const gh = bot - top + 1;
    if (gh < 4) return null;
    const text = "QWIDAMP";
    const tw = [...text].reduce((s, ch) => s + TITLE_FONT[ch][0].length + 1, -1);
    if (tw > hi - lo + 16) return null; // не влезает — оставляем как есть
    const x0 = Math.round((lo + hi + 1 - tw) / 2);
    // стираем старую надпись фоном и пишем новую
    for (let y = Math.max(0, top - 1); y <= Math.min(H - 1, bot + 1); y++)
      for (let x = Math.min(lo, x0 - 1); x <= Math.max(hi, x0 + tw); x++) d.data.set(plain, px(x, y));
    let cx = x0;
    for (const ch of text) {
      const rows = TITLE_FONT[ch];
      for (let yy = 0; yy < gh; yy++) {
        const row = rows[Math.min(5, Math.floor(yy * 6 / gh))];
        for (let xx = 0; xx < row.length; xx++) if (row[xx] === "#") d.data.set(ink, px(cx + xx, top + yy));
      }
      cx += rows[0].length + 1;
    }
    g.putImageData(d, 0, 0);
    return c.toDataURL();
  }
  async function installTitle() {
    const rules = [];
    for (const sh of document.styleSheets) {
      let list; try { list = sh.cssRules; } catch (e) { continue; }
      for (const r of list || []) {
        if (r.selectorText && /#title-bar$/.test(r.selectorText.trim()) && !/shade/.test(r.selectorText) && r.style && /url\(/.test(r.style.backgroundImage)) rules.push(r);
      }
    }
    let css = "";
    for (const r of rules) {
      const m = r.style.backgroundImage.match(/url\("?(.*?)"?\)$/);
      if (!m) continue;
      const out = await retitle(m[1]).catch(() => null);
      if (!out) continue;
      const sel = r.selectorText.split(",").map(x => "html body " + x.trim()).join(",");
      css += `${sel}{background-image:url(${out}) !important}\n`;
    }
    let st = document.getElementById("qw-title");
    if (!st) { st = document.createElement("style"); st.id = "qw-title"; document.head.appendChild(st); }
    st.textContent = css;
  }

  // ---------------------------------------------------------------- скины
  $("#m3ufile").onchange = async e => {
    const f = e.target.files[0];
    if (f) importText(await f.text());
    e.target.value = "";
    closeModal();
  };
  $("#skinfile").onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    await fetch("/api/skin", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
    wa.setSkinFromUrl("/skin.wsz?" + Date.now());
    wa.skinIsLoaded().then(() => setTimeout(() => { installCyrillicFont().catch(() => { }); installTitle().catch(() => { }); }, 300));
    toast("Скин установлен");
    e.target.value = "";
  };

  // ---------------------------------------------------------------- поддержать автора
  // Те же данные — в browser/common/options.js (страница настроек расширения): меняете здесь — поменяйте и там.
  const DONATE = {
    boosty: "https://boosty.to/anridro",
    aimp: "https://github.com/anridro/aimp-yandex-music",
    boostyQr: { n: 25, qr: "M0 0h7v1h-7zM8 0h2v1h-2zM14 0h1v1h-1zM16 0h1v1h-1zM18 0h7v1h-7zM0 1h1v1h-1zM6 1h1v1h-1zM8 1h1v1h-1zM10 1h1v1h-1zM12 1h1v1h-1zM16 1h1v1h-1zM18 1h1v1h-1zM24 1h1v1h-1zM0 2h1v1h-1zM2 2h3v1h-3zM6 2h1v1h-1zM8 2h2v1h-2zM11 2h4v1h-4zM18 2h1v1h-1zM20 2h3v1h-3zM24 2h1v1h-1zM0 3h1v1h-1zM2 3h3v1h-3zM6 3h1v1h-1zM9 3h3v1h-3zM13 3h1v1h-1zM15 3h2v1h-2zM18 3h1v1h-1zM20 3h3v1h-3zM24 3h1v1h-1zM0 4h1v1h-1zM2 4h3v1h-3zM6 4h1v1h-1zM8 4h1v1h-1zM10 4h1v1h-1zM14 4h1v1h-1zM16 4h1v1h-1zM18 4h1v1h-1zM20 4h3v1h-3zM24 4h1v1h-1zM0 5h1v1h-1zM6 5h1v1h-1zM9 5h1v1h-1zM16 5h1v1h-1zM18 5h1v1h-1zM24 5h1v1h-1zM0 6h7v1h-7zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h1v1h-1zM16 6h1v1h-1zM18 6h7v1h-7zM9 7h5v1h-5zM16 7h1v1h-1zM0 8h1v1h-1zM3 8h7v1h-7zM11 8h1v1h-1zM14 8h2v1h-2zM17 8h1v1h-1zM20 8h1v1h-1zM22 8h3v1h-3zM0 9h1v1h-1zM3 9h2v1h-2zM8 9h2v1h-2zM11 9h1v1h-1zM13 9h3v1h-3zM19 9h5v1h-5zM0 10h1v1h-1zM2 10h1v1h-1zM6 10h1v1h-1zM8 10h1v1h-1zM12 10h2v1h-2zM15 10h1v1h-1zM21 10h1v1h-1zM24 10h1v1h-1zM1 11h1v1h-1zM3 11h1v1h-1zM5 11h1v1h-1zM7 11h3v1h-3zM11 11h1v1h-1zM15 11h1v1h-1zM21 11h4v1h-4zM0 12h2v1h-2zM3 12h2v1h-2zM6 12h2v1h-2zM9 12h4v1h-4zM16 12h1v1h-1zM18 12h2v1h-2zM24 12h1v1h-1zM0 13h1v1h-1zM4 13h2v1h-2zM7 13h2v1h-2zM13 13h1v1h-1zM15 13h1v1h-1zM20 13h1v1h-1zM23 13h1v1h-1zM0 14h4v1h-4zM5 14h5v1h-5zM11 14h2v1h-2zM15 14h1v1h-1zM17 14h1v1h-1zM20 14h5v1h-5zM0 15h1v1h-1zM2 15h1v1h-1zM5 15h1v1h-1zM7 15h2v1h-2zM11 15h1v1h-1zM14 15h1v1h-1zM16 15h2v1h-2zM19 15h1v1h-1zM21 15h2v1h-2zM24 15h1v1h-1zM0 16h1v1h-1zM3 16h1v1h-1zM6 16h1v1h-1zM12 16h2v1h-2zM16 16h5v1h-5zM22 16h2v1h-2zM8 17h2v1h-2zM11 17h3v1h-3zM15 17h2v1h-2zM20 17h1v1h-1zM22 17h2v1h-2zM0 18h7v1h-7zM8 18h2v1h-2zM11 18h1v1h-1zM13 18h2v1h-2zM16 18h1v1h-1zM18 18h1v1h-1zM20 18h1v1h-1zM24 18h1v1h-1zM0 19h1v1h-1zM6 19h1v1h-1zM8 19h1v1h-1zM10 19h2v1h-2zM13 19h1v1h-1zM15 19h2v1h-2zM20 19h1v1h-1zM23 19h2v1h-2zM0 20h1v1h-1zM2 20h3v1h-3zM6 20h1v1h-1zM8 20h1v1h-1zM10 20h3v1h-3zM14 20h7v1h-7zM0 21h1v1h-1zM2 21h3v1h-3zM6 21h1v1h-1zM8 21h4v1h-4zM14 21h1v1h-1zM16 21h3v1h-3zM23 21h2v1h-2zM0 22h1v1h-1zM2 22h3v1h-3zM6 22h1v1h-1zM10 22h3v1h-3zM20 22h5v1h-5zM0 23h1v1h-1zM6 23h1v1h-1zM9 23h1v1h-1zM12 23h1v1h-1zM15 23h1v1h-1zM17 23h4v1h-4zM22 23h3v1h-3zM0 24h7v1h-7zM8 24h1v1h-1zM10 24h2v1h-2zM16 24h1v1h-1zM21 24h1v1h-1zM24 24h1v1h-1z" },
    why: "Qwidamp бесплатный, без рекламы и с открытым кодом. Поддержка идёт на развитие: время на новые функции и исправления.",
    wallets: [
      { id: "trc", net: "TRON (TRC20)", note: "комиссия ниже", addr: "TWLUGt7f2NdEBPqYKy3gFzkmZN5Cr1ubnq", n: 29, qr: "M0 0h7v1h-7zM8 0h1v1h-1zM11 0h1v1h-1zM17 0h2v1h-2zM22 0h7v1h-7zM0 1h1v1h-1zM6 1h1v1h-1zM9 1h2v1h-2zM16 1h5v1h-5zM22 1h1v1h-1zM28 1h1v1h-1zM0 2h1v1h-1zM2 2h3v1h-3zM6 2h1v1h-1zM10 2h1v1h-1zM12 2h2v1h-2zM15 2h5v1h-5zM22 2h1v1h-1zM24 2h3v1h-3zM28 2h1v1h-1zM0 3h1v1h-1zM2 3h3v1h-3zM6 3h1v1h-1zM8 3h2v1h-2zM14 3h3v1h-3zM18 3h3v1h-3zM22 3h1v1h-1zM24 3h3v1h-3zM28 3h1v1h-1zM0 4h1v1h-1zM2 4h3v1h-3zM6 4h1v1h-1zM8 4h3v1h-3zM12 4h3v1h-3zM16 4h3v1h-3zM22 4h1v1h-1zM24 4h3v1h-3zM28 4h1v1h-1zM0 5h1v1h-1zM6 5h1v1h-1zM8 5h1v1h-1zM11 5h5v1h-5zM19 5h2v1h-2zM22 5h1v1h-1zM28 5h1v1h-1zM0 6h7v1h-7zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h1v1h-1zM16 6h1v1h-1zM18 6h1v1h-1zM20 6h1v1h-1zM22 6h7v1h-7zM8 7h1v1h-1zM10 7h1v1h-1zM12 7h1v1h-1zM14 7h1v1h-1zM17 7h4v1h-4zM0 8h1v1h-1zM4 8h1v1h-1zM6 8h4v1h-4zM11 8h1v1h-1zM13 8h3v1h-3zM19 8h7v1h-7zM28 8h1v1h-1zM0 9h1v1h-1zM4 9h2v1h-2zM7 9h4v1h-4zM12 9h1v1h-1zM17 9h1v1h-1zM19 9h1v1h-1zM23 9h2v1h-2zM26 9h2v1h-2zM0 10h1v1h-1zM3 10h1v1h-1zM6 10h1v1h-1zM9 10h2v1h-2zM13 10h3v1h-3zM20 10h3v1h-3zM25 10h1v1h-1zM28 10h1v1h-1zM4 11h2v1h-2zM8 11h1v1h-1zM13 11h1v1h-1zM15 11h3v1h-3zM19 11h3v1h-3zM25 11h1v1h-1zM27 11h2v1h-2zM1 12h6v1h-6zM9 12h1v1h-1zM11 12h3v1h-3zM16 12h1v1h-1zM19 12h3v1h-3zM24 12h5v1h-5zM0 13h1v1h-1zM7 13h1v1h-1zM9 13h2v1h-2zM13 13h6v1h-6zM21 13h1v1h-1zM23 13h2v1h-2zM26 13h1v1h-1zM1 14h2v1h-2zM5 14h2v1h-2zM8 14h1v1h-1zM12 14h1v1h-1zM15 14h2v1h-2zM18 14h1v1h-1zM20 14h4v1h-4zM25 14h2v1h-2zM28 14h1v1h-1zM1 15h2v1h-2zM5 15h1v1h-1zM7 15h1v1h-1zM9 15h3v1h-3zM14 15h1v1h-1zM17 15h1v1h-1zM19 15h1v1h-1zM21 15h2v1h-2zM25 15h1v1h-1zM1 16h4v1h-4zM6 16h3v1h-3zM11 16h5v1h-5zM17 16h3v1h-3zM21 16h1v1h-1zM27 16h1v1h-1zM0 17h5v1h-5zM9 17h1v1h-1zM12 17h1v1h-1zM15 17h2v1h-2zM20 17h5v1h-5zM26 17h2v1h-2zM2 18h1v1h-1zM4 18h4v1h-4zM9 18h3v1h-3zM13 18h6v1h-6zM20 18h5v1h-5zM28 18h1v1h-1zM2 19h2v1h-2zM8 19h2v1h-2zM11 19h1v1h-1zM13 19h1v1h-1zM16 19h3v1h-3zM22 19h1v1h-1zM24 19h1v1h-1zM27 19h2v1h-2zM0 20h2v1h-2zM5 20h2v1h-2zM8 20h1v1h-1zM10 20h2v1h-2zM13 20h1v1h-1zM20 20h5v1h-5zM27 20h1v1h-1zM8 21h1v1h-1zM11 21h6v1h-6zM18 21h1v1h-1zM20 21h1v1h-1zM24 21h1v1h-1zM26 21h2v1h-2zM0 22h7v1h-7zM8 22h1v1h-1zM12 22h1v1h-1zM15 22h1v1h-1zM19 22h2v1h-2zM22 22h1v1h-1zM24 22h3v1h-3zM28 22h1v1h-1zM0 23h1v1h-1zM6 23h1v1h-1zM11 23h2v1h-2zM14 23h2v1h-2zM17 23h4v1h-4zM24 23h2v1h-2zM27 23h1v1h-1zM0 24h1v1h-1zM2 24h3v1h-3zM6 24h1v1h-1zM8 24h1v1h-1zM10 24h1v1h-1zM13 24h2v1h-2zM16 24h2v1h-2zM19 24h7v1h-7zM0 25h1v1h-1zM2 25h3v1h-3zM6 25h1v1h-1zM9 25h1v1h-1zM11 25h1v1h-1zM15 25h2v1h-2zM21 25h1v1h-1zM24 25h1v1h-1zM26 25h1v1h-1zM28 25h1v1h-1zM0 26h1v1h-1zM2 26h3v1h-3zM6 26h1v1h-1zM9 26h1v1h-1zM11 26h1v1h-1zM14 26h2v1h-2zM20 26h1v1h-1zM22 26h1v1h-1zM26 26h3v1h-3zM0 27h1v1h-1zM6 27h1v1h-1zM10 27h3v1h-3zM14 27h4v1h-4zM21 27h1v1h-1zM23 27h2v1h-2zM27 27h2v1h-2zM0 28h7v1h-7zM8 28h1v1h-1zM11 28h4v1h-4zM16 28h3v1h-3zM20 28h2v1h-2zM24 28h1v1h-1zM27 28h1v1h-1z" },
      { id: "erc", net: "Ethereum (ERC20)", note: "", addr: "0xa881797747289d781ef745b22053cbe34f732e60", n: 29, qr: "M0 0h7v1h-7zM11 0h2v1h-2zM14 0h1v1h-1zM19 0h1v1h-1zM22 0h7v1h-7zM0 1h1v1h-1zM6 1h1v1h-1zM9 1h1v1h-1zM11 1h1v1h-1zM13 1h3v1h-3zM20 1h1v1h-1zM22 1h1v1h-1zM28 1h1v1h-1zM0 2h1v1h-1zM2 2h3v1h-3zM6 2h1v1h-1zM8 2h5v1h-5zM14 2h1v1h-1zM16 2h1v1h-1zM18 2h3v1h-3zM22 2h1v1h-1zM24 2h3v1h-3zM28 2h1v1h-1zM0 3h1v1h-1zM2 3h3v1h-3zM6 3h1v1h-1zM8 3h4v1h-4zM13 3h1v1h-1zM15 3h1v1h-1zM17 3h2v1h-2zM20 3h1v1h-1zM22 3h1v1h-1zM24 3h3v1h-3zM28 3h1v1h-1zM0 4h1v1h-1zM2 4h3v1h-3zM6 4h1v1h-1zM8 4h2v1h-2zM11 4h2v1h-2zM14 4h1v1h-1zM16 4h1v1h-1zM19 4h1v1h-1zM22 4h1v1h-1zM24 4h3v1h-3zM28 4h1v1h-1zM0 5h1v1h-1zM6 5h1v1h-1zM8 5h1v1h-1zM11 5h1v1h-1zM13 5h1v1h-1zM15 5h1v1h-1zM22 5h1v1h-1zM28 5h1v1h-1zM0 6h7v1h-7zM8 6h1v1h-1zM10 6h1v1h-1zM12 6h1v1h-1zM14 6h1v1h-1zM16 6h1v1h-1zM18 6h1v1h-1zM20 6h1v1h-1zM22 6h7v1h-7zM8 7h4v1h-4zM14 7h3v1h-3zM19 7h2v1h-2zM0 8h1v1h-1zM2 8h5v1h-5zM9 8h2v1h-2zM12 8h2v1h-2zM15 8h3v1h-3zM22 8h5v1h-5zM4 9h1v1h-1zM7 9h1v1h-1zM10 9h1v1h-1zM14 9h1v1h-1zM18 9h3v1h-3zM22 9h1v1h-1zM24 9h1v1h-1zM26 9h1v1h-1zM28 9h1v1h-1zM0 10h1v1h-1zM5 10h3v1h-3zM13 10h1v1h-1zM15 10h4v1h-4zM20 10h2v1h-2zM23 10h1v1h-1zM27 10h1v1h-1zM3 11h3v1h-3zM8 11h2v1h-2zM11 11h1v1h-1zM18 11h1v1h-1zM20 11h5v1h-5zM0 12h2v1h-2zM4 12h3v1h-3zM8 12h3v1h-3zM12 12h7v1h-7zM21 12h1v1h-1zM23 12h1v1h-1zM25 12h3v1h-3zM0 13h1v1h-1zM2 13h3v1h-3zM7 13h4v1h-4zM19 13h2v1h-2zM22 13h1v1h-1zM24 13h1v1h-1zM26 13h3v1h-3zM0 14h2v1h-2zM6 14h3v1h-3zM10 14h1v1h-1zM12 14h1v1h-1zM14 14h5v1h-5zM20 14h3v1h-3zM24 14h1v1h-1zM0 15h1v1h-1zM2 15h1v1h-1zM5 15h1v1h-1zM9 15h1v1h-1zM11 15h1v1h-1zM14 15h3v1h-3zM18 15h1v1h-1zM21 15h1v1h-1zM23 15h2v1h-2zM27 15h1v1h-1zM1 16h3v1h-3zM6 16h2v1h-2zM9 16h1v1h-1zM11 16h3v1h-3zM15 16h1v1h-1zM17 16h2v1h-2zM20 16h2v1h-2zM23 16h1v1h-1zM25 16h4v1h-4zM0 17h3v1h-3zM4 17h2v1h-2zM7 17h4v1h-4zM12 17h1v1h-1zM14 17h1v1h-1zM16 17h1v1h-1zM19 17h1v1h-1zM22 17h1v1h-1zM24 17h1v1h-1zM28 17h1v1h-1zM0 18h1v1h-1zM4 18h6v1h-6zM11 18h1v1h-1zM13 18h3v1h-3zM17 18h2v1h-2zM21 18h3v1h-3zM25 18h1v1h-1zM0 19h1v1h-1zM3 19h1v1h-1zM12 19h1v1h-1zM18 19h1v1h-1zM23 19h2v1h-2zM27 19h1v1h-1zM0 20h1v1h-1zM2 20h1v1h-1zM5 20h3v1h-3zM9 20h1v1h-1zM13 20h1v1h-1zM15 20h1v1h-1zM17 20h11v1h-11zM8 21h1v1h-1zM12 21h1v1h-1zM14 21h1v1h-1zM16 21h1v1h-1zM19 21h2v1h-2zM24 21h2v1h-2zM28 21h1v1h-1zM0 22h7v1h-7zM9 22h1v1h-1zM11 22h1v1h-1zM15 22h2v1h-2zM18 22h3v1h-3zM22 22h1v1h-1zM24 22h4v1h-4zM0 23h1v1h-1zM6 23h1v1h-1zM8 23h3v1h-3zM12 23h1v1h-1zM18 23h1v1h-1zM20 23h1v1h-1zM24 23h1v1h-1zM27 23h2v1h-2zM0 24h1v1h-1zM2 24h3v1h-3zM6 24h1v1h-1zM8 24h2v1h-2zM11 24h1v1h-1zM15 24h1v1h-1zM17 24h2v1h-2zM20 24h9v1h-9zM0 25h1v1h-1zM2 25h3v1h-3zM6 25h1v1h-1zM8 25h1v1h-1zM11 25h1v1h-1zM16 25h1v1h-1zM19 25h2v1h-2zM23 25h1v1h-1zM26 25h3v1h-3zM0 26h1v1h-1zM2 26h3v1h-3zM6 26h1v1h-1zM8 26h3v1h-3zM12 26h1v1h-1zM15 26h2v1h-2zM19 26h1v1h-1zM21 26h2v1h-2zM24 26h2v1h-2zM27 26h1v1h-1zM0 27h1v1h-1zM6 27h1v1h-1zM9 27h2v1h-2zM12 27h1v1h-1zM14 27h1v1h-1zM19 27h2v1h-2zM23 27h1v1h-1zM27 27h1v1h-1zM0 28h7v1h-7zM8 28h1v1h-1zM10 28h2v1h-2zM15 28h4v1h-4zM21 28h1v1h-1zM23 28h4v1h-4z" },
    ],
  };
  const qrSvg = w => `<svg class="qr" viewBox="-2 -2 ${w.n + 4} ${w.n + 4}" shape-rendering="crispEdges" role="img" aria-label="QR-код: ${w.net}"><rect x="-2" y="-2" width="${w.n + 4}" height="${w.n + 4}" fill="#fff"/><path d="${w.qr}" fill="#000"/></svg>`;
  function donateHtml() {
    return `<p>${DONATE.why}</p>
      <div class="don-wallets"><div class="don-w">${qrSvg(Object.assign({ net: "Boosty" }, DONATE.boostyQr))}
        <div><b>Boosty</b> <span class="muted">(разово или подпиской, картой)</span><div class="don-addr">boosty.to/anridro</div>
        <button class="btn primary" data-don="boosty">♥ Поддержать на Boosty</button></div></div></div>
      <p class="muted">Или переводом USDT — наведите камеру кошелька на QR-код или скопируйте адрес:</p>
      <div class="don-wallets">${DONATE.wallets.map(w => `<div class="don-w">${qrSvg(w)}
        <div><b>USDT · ${w.net}</b>${w.note ? ` <span class="muted">(${w.note})</span>` : ""}<div class="don-addr">${w.addr}</div>
        <button class="btn" data-don="${w.id}">Скопировать адрес</button></div></div>`).join("")}</div>
      <p class="muted">Отправляйте только USDT и только в той сети, чей адрес выбрали, — иначе перевод потеряется.</p>
      <div class="don-more"><b>Ещё от автора:</b> «Яндекс Музыка для AIMP» — плагин, с которым Яндекс Музыка играет прямо в плеере AIMP для Windows.
        <p><button class="btn" data-don="aimp">Плагин для AIMP на GitHub</button></p></div>`;
  }
  function bindDonate(root) {
    root.querySelectorAll("[data-don]").forEach(b => b.onclick = () => {
      const k = b.dataset.don;
      if (k === "boosty") return openExternal(DONATE.boosty);
      if (k === "aimp") return openExternal(DONATE.aimp);
      const w = DONATE.wallets.find(x => x.id === k);
      copyText(w.addr); toast("Адрес USDT (" + w.net + ") скопирован");
    });
  }
  function showDonate() {
    const m = modal("♥ Поддержать Qwidamp", donateHtml(), [{ text: "Закрыть" }]);
    bindDonate(m);
  }
  // Один раз через месяц пользования — без повторов
  function donateReminder() {
    try {
      const first = +localStorage.getItem("firstUse") || 0;
      if (!first) return localStorage.setItem("firstUse", String(Date.now()));
      if (localStorage.getItem("donateAsked") === "1" || Date.now() - first < 30 * 24 * 3600e3) return;
      setTimeout(() => {
        if (!$("#modal").hidden) return; // занято другим окном — спросим при следующем запуске
        localStorage.setItem("donateAsked", "1");
        modal("Нравится Qwidamp?", `<p>Вы пользуетесь Qwidamp уже месяц — спасибо! ${DONATE.why}</p><p class="muted">Это окно больше не появится. Поддержать можно в любой момент: меню плеера или ⚙ → «Поддержать».</p>`, [
          { text: "Не сейчас" },
          { text: "♥ Поддержать", cls: "primary", onClick: () => { setTimeout(showDonate, 0); } }]);
      }, 20000);
    } catch (e) { }
  }

  function openExternal(url) {
    if (native && native.openUrl) native.openUrl(url); else window.open(url, "_blank");
  }

  // ---------------------------------------------------------------- вход
  let pollTimer = null;
  function showLogin() {
    $("#login").hidden = false;
    $("#login-step1").hidden = false;
    $("#login-step2").hidden = true;
  }
  $("#login-start").onclick = async () => {
    $("#login-err").textContent = "";
    try {
      const r = await fetch("/api/login/start", { method: "POST" }).then(x => x.json());
      if (!r.user_code) throw new Error(r.error_description || r.error || "Яндекс не выдал код");
      $("#usercode").textContent = r.user_code;
      const vurl = r.verification_url || "https://ya.ru/device";
      $("#verify-url").textContent = vurl.replace(/^https?:\/\//, "");
      $("#open-verify").onclick = () => openExternal(vurl);
      $("#login-step1").hidden = true;
      $("#login-step2").hidden = false;
      openExternal(vurl);
      const until = Date.now() + (r.expires_in || 300) * 1000;
      clearInterval(pollTimer);
      pollTimer = setInterval(async () => {
        if (Date.now() > until) { clearInterval(pollTimer); $("#login-err").textContent = "Код устарел, попробуйте ещё раз"; showLogin(); return; }
        const p = await post("/api/login/poll", { device_code: r.device_code }).catch(() => ({}));
        if (p.ok) { clearInterval(pollTimer); location.reload(); }
        else if (p.error) { clearInterval(pollTimer); $("#login-err").textContent = p.error; showLogin(); }
      }, Math.max(2, r.interval || 5) * 1000);
    } catch (e) { $("#login-err").textContent = e.message; }
  };
  $("#login-skip").onclick = () => {
    $("#login").hidden = true;
    clearInterval(pollTimer);
    S.guest = true;
    switchTab("radio");
  };
  $("#tokenform").onsubmit = async e => {
    e.preventDefault();
    const r = await post("/api/login/token", { token: $("#token").value });
    if (r.ok) location.reload(); else $("#login-err").textContent = "Пустой токен";
  };

  // ---------------------------------------------------------------- окно-диалог
  function modal(title, html, buttons) {
    const m = $("#modal");
    $(".m-title", m).textContent = title;
    $(".m-body", m).innerHTML = html;
    const bb = $(".m-btns", m);
    bb.innerHTML = "";
    (buttons || [{ text: "Закрыть" }]).forEach(b => {
      const el = document.createElement("button");
      el.className = "btn " + (b.cls || "");
      el.textContent = b.text;
      el.onclick = async () => { const keep = b.onClick ? await b.onClick(el) : false; if (!keep) m.hidden = true; };
      bb.appendChild(el);
    });
    m.hidden = false;
    return m;
  }
  const closeModal = () => { $("#modal").hidden = true; };

  // ---------------------------------------------------------------- журнал ошибок интерфейса
  function logError(src, msg) {
    fetch("/api/diag/log", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ src, msg: String(msg).slice(0, 1500) }).toString() }).catch(() => { });
  }
  window.addEventListener("error", e => logError("ошибка", (e.message || e) + (e.filename ? " @ " + e.filename.split("/").pop() + ":" + e.lineno : "")));
  window.addEventListener("unhandledrejection", e => logError("промис", e.reason && (e.reason.stack || e.reason.message) || e.reason));

  // ---------------------------------------------------------------- радио
  const myStations = () => { try { return JSON.parse(localStorage.getItem("stations") || "[]"); } catch (e) { return []; } };
  const saveStations = a => localStorage.setItem("stations", JSON.stringify(a));
  const radioStatus = {};

  // ---- встроенный каталог (stations.m3u) + правки пользователя
  // Правки: hidden — скрытые встроенные, renamed — новые названия, fav — избранное. Свои станции — в "stations".
  // removed — удалённые встроенные станции (насовсем, в «Скрытые» не попадают)
  const edits = () => { try { return Object.assign({ hidden: [], removed: [], renamed: {}, fav: [] }, JSON.parse(localStorage.getItem("radioEdits") || "{}")); } catch (e) { return { hidden: [], removed: [], renamed: {}, fav: [] }; } };
  const saveEdits = e => { localStorage.setItem("radioEdits", JSON.stringify(e)); pushFavs(); };
  // избранные станции по порядку добавления
  const favStations = () => { const all = allStations(); return edits().fav.map(u => all.find(st => st.url === u)).filter(Boolean); };
  // названия первых четырёх — виджету «Радио» на Android
  function pushFavs() {
    if (!native || !native.onFavs) return;
    try { native.onFavs(JSON.stringify(favStations().slice(0, 4).map(st => st.name))); } catch (e) { }
  }
  // кнопка станции на виджете «Радио»
  async function radioFav(i) {
    await loadCatalog();
    const st = favStations()[i];
    if (!st) return toast("Отметьте ★ станции во вкладке «Радио» — они появятся на виджете");
    playStation(st);
  }
  function parseM3U(text, defGroup) {
    const out = [];
    let cur = null;
    for (let line of String(text).split(/\r?\n/)) {
      line = line.trim();
      if (!line) continue;
      if (line.startsWith("#EXTINF")) {
        const g = line.match(/group-title="([^"]*)"/), logo = line.match(/tvg-logo="([^"]*)"/);
        cur = { name: line.slice(line.lastIndexOf(",") + 1).trim(), group: g ? g[1] : defGroup, logo: logo ? logo[1] : "" };
      } else if (!line.startsWith("#") && /^https?:\/\//i.test(line)) {
        const urls = line.match(/https?:\/\/\S+?(?=https?:\/\/|$)/gi) || [line];
        const url = urls[urls.length - 1]; // склеенные по ошибке ссылки — берём последнюю
        out.push(Object.assign({ name: url.replace(/^https?:\/\//, "").split("/")[0], group: defGroup, logo: "" }, cur || {}, { url }));
        cur = null;
      }
    }
    return out;
  }
  let catalog = null;
  async function loadCatalog() {
    if (!catalog) {
      const t = await fetch("stations.m3u").then(r => r.text()).catch(() => "");
      const seen = new Set();
      catalog = parseM3U(t, "Разное").filter(s => !seen.has(s.url) && seen.add(s.url));
    }
    return catalog;
  }
  function allStations() {
    const e = edits(), hid = new Set(e.hidden);
    const built = (catalog || [])
      .filter(x => !hid.has(x.url) && !e.removed.includes(x.url)).map(x => Object.assign({}, x, { name: e.renamed[x.url] || x.name, builtin: true }));
    const mine = myStations().map(x => Object.assign({ group: "Мои станции" }, x, { mine: true }));
    return [...mine, ...built];
  }
  const isFav = url => edits().fav.includes(url);
  function toggleFav(st) {
    const e = edits();
    e.fav = e.fav.includes(st.url) ? e.fav.filter(u => u !== st.url) : [...e.fav, st.url];
    saveEdits(e);
    return e.fav.includes(st.url);
  }

  let checkGen = 0;
  async function checkStations(items) {
    const gen = ++checkGen;
    const queue = items.filter(st => !(radioStatus[st.url] && Date.now() - radioStatus[st.url].at < 180000));
    const worker = async () => {
      while (queue.length && gen === checkGen) {
        const st = queue.shift();
        const r = await fetch("/api/radio/check?u=" + encodeURIComponent(st.url)).then(x => x.json()).catch(() => ({ ok: false, error: "нет связи" }));
        radioStatus[st.url] = Object.assign(r, { at: Date.now() });
        const row = list.querySelector(`.row[data-st="${CSS.escape(st.url)}"]`);
        if (row) paintStation(row, st);
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }
  function paintStation(row, st) {
    const r = radioStatus[st.url];
    const dot = $(".dot", row), sub = $(".a", row);
    dot.className = "dot" + (r ? (r.ok ? " on" : " off") : "");
    const where = S.radioSearch ? st.group + " · " : "";
    sub.textContent = where + (!r ? "…" : r.ok ? "в эфире" + (r.type === "HLS" ? " · HLS" : "") + (r.bitrate ? " · " + r.bitrate + " кбит/с" : "") : (r.error || "не вещает"));
  }
  function stationRow(st) {
    const row = document.createElement("div");
    row.className = "row";
    row.dataset.st = st.url;
    row.dataset.url = "/radio?u=" + encodeURIComponent(st.url);
    const fav = isFav(st.url);
    row.innerHTML = (st.logo ? `<img loading="lazy" src="${esc(st.logo)}" alt="" onerror="this.outerHTML='<div class=ico>📻</div>'">` : `<div class="ico">📻</div>`) +
      `<div class="meta"><div class="t">${esc(st.name)}</div><div class="a"></div></div><span class="dot"></span>` +
      `<button class="like${fav ? " on" : ""}" data-act="fav" aria-label="Избранное">★</button><button class="like" data-act="edit" aria-label="Изменить">⋮</button>`;
    row.onclick = e => {
      const act = e.target.dataset && e.target.dataset.act;
      if (act === "fav") { e.stopPropagation(); e.target.classList.toggle("on", toggleFav(st)); return; }
      if (act === "edit") { e.stopPropagation(); return editStation(st); }
      const r = radioStatus[st.url];
      if (r && !r.ok) toast("Похоже, станция не вещает — всё равно пробую");
      playStation(st);
    };
    paintStation(row, st);
    return row;
  }
  // ⋮ у станции: свою — переименовать, сменить ссылку, удалить; встроенную — только скрыть (вернуть: ⋯ → «Скрытые станции»)
  function editStation(st) {
    if (!st.mine) return modal(st.name, `<p class="muted">${esc(st.group)} · ${esc(st.url)}</p><p>«Скрыть» — убрать из списка, вернуть можно в ⋯ → «Скрытые станции». «Удалить» — насовсем, без возврата.</p>`, [
      { text: "Удалить", cls: "danger", onClick: () => {
        modal("Удалить «" + st.name + "»?", "<p>Станция исчезнет из списка насовсем — вернуть её будет нельзя. Если может пригодиться — лучше «Скрыть».</p>", [
          { text: "Отмена" },
          { text: "Удалить", cls: "danger", onClick: () => {
            const e = edits(); e.removed = [...new Set([...e.removed, st.url])]; e.hidden = e.hidden.filter(u => u !== st.url);
            e.fav = e.fav.filter(u => u !== st.url); saveEdits(e);
            toast("Станция удалена");
            tabs.radio();
          } }]);
        return true;
      } },
      { text: "Отмена" },
      { text: "Скрыть", cls: "danger", onClick: () => {
        const e = edits(); e.hidden = [...new Set([...e.hidden, st.url])]; saveEdits(e);
        toast("Станция скрыта — вернуть: ⋯ → «Скрытые станции»");
        tabs.radio();
      } }]);
    modal(st.name, `<div class="form">
      <label>Название</label><input id="es-name" value="${esc(st.name)}">
      <label>Ссылка</label><input id="es-url" value="${esc(st.url)}" inputmode="url"></div>`, [
      { text: "Удалить", cls: "danger", onClick: () => {
        saveStations(myStations().filter(x => x.url !== st.url));
        toast("Станция удалена");
        tabs.radio();
      } },
      { text: "Отмена" },
      { text: "Сохранить", cls: "primary", onClick: () => {
        const name = $("#es-name").value.trim() || st.name;
        const url = ($("#es-url").value || st.url).trim();
        saveStations(myStations().map(x => x.url === st.url ? Object.assign({}, x, { name, url }) : x));
        tabs.radio();
      } }]);
  }
  // скрытые встроенные станции — вернуть по одной
  function hiddenStations() {
    const e = edits();
    const items = e.hidden.map(u => (catalog || []).find(x => x.url === u) || { name: u, url: u, group: "" });
    if (!items.length) return toast("Скрытых станций нет");
    sheet("Скрытые станции — нажмите, чтобы вернуть", items.map(st => ({ label: st.name, hint: st.group, onClick: () => {
      const e2 = edits(); e2.hidden = e2.hidden.filter(u => u !== st.url); saveEdits(e2);
      toast("«" + st.name + "» снова в списке");
      tabs.radio();
    } })));
  }
  function addStationDialog() {
    modal("Добавить радиостанцию", `<div class="form">
      <label>Название</label><input id="st-name" placeholder="Моё радио">
      <label>Ссылка на поток или плейлист (.m3u, .pls, HLS .m3u8)</label><input id="st-url" placeholder="https://…" inputmode="url"></div>
      <p id="st-err" class="err"></p>`, [{ text: "Отмена" }, { text: "Проверить и добавить", cls: "primary", onClick: async b => {
        const name = $("#st-name").value.trim(), url = $("#st-url").value.trim();
        if (!/^https?:\/\//i.test(url)) { $("#st-err").textContent = "Нужна ссылка, начинающаяся с http:// или https://"; return true; }
        b.textContent = "Проверяю…";
        const r = await fetch("/api/radio/check?u=" + encodeURIComponent(url)).then(x => x.json()).catch(() => ({ ok: false, error: "нет связи" }));
        if (!r.ok) { b.textContent = "Проверить и добавить"; $("#st-err").textContent = "Не отвечает: " + (r.error || "") + ". Проверьте ссылку."; return true; }
        const st = { name: name || r.name || url.replace(/^https?:\/\//, "").split("/")[0], url: r.stream || url };
        saveStations([...myStations().filter(x => x.url !== st.url), st]);
        radioStatus[st.url] = Object.assign(r, { at: Date.now() });
        toast("Станция добавлена в «Мои станции»");
        tabs.radio();
      } }]);
    setTimeout(() => $("#st-name").focus(), 50);
  }
  function importDialog() {
    modal("Импорт плейлиста .m3u", `<p>Станции из плейлиста добавятся в «Мои станции» (с группами из файла). Повторы пропускаются.</p>
      <div class="form"><label>Ссылка на .m3u</label><input id="im-url" placeholder="https://…/radio.m3u" inputmode="url"></div>
      <p id="im-err" class="err"></p>`, [
      { text: "Из файла…", onClick: () => { $("#m3ufile").click(); } },
      { text: "Отмена" },
      { text: "Загрузить", cls: "primary", onClick: async b => {
        const u = $("#im-url").value.trim();
        if (!/^https?:\/\//i.test(u)) { $("#im-err").textContent = "Нужна ссылка http(s)://"; return true; }
        b.textContent = "Загружаю…";
        const r = await fetch("/api/fetch?u=" + encodeURIComponent(u));
        const t = await r.text();
        if (!r.ok) { b.textContent = "Загрузить"; $("#im-err").textContent = t; return true; }
        importText(t);
      } }]);
  }
  function importText(t) {
    const got = parseM3U(t, "Мои станции");
    if (!got.length) return toast("В файле нет станций");
    const have = new Set(myStations().map(x => x.url));
    const add = got.filter(x => !have.has(x.url)).map(x => ({ name: x.name, url: x.url, logo: x.logo, group: x.group === "Мои станции" ? "Мои станции" : x.group + " (мои)" }));
    saveStations([...myStations(), ...add]);
    toast(`Добавлено станций: ${add.length}`);
    tabs.radio();
  }
  function exportM3U() {
    const lines = ["#EXTM3U"];
    allStations().forEach(st => lines.push(`#EXTINF:-1 group-title="${st.group}"${st.logo ? ` tvg-logo="${st.logo}"` : ""},${st.name}`, st.url));
    copyText(lines.join("\n") + "\n");
    toast(`Плейлист (${allStations().length} станций) скопирован в буфер обмена`, 4000);
  }
  function radioMenu() {
    const e = edits();
    modal("Радио — каталог", `<p class="muted">Встроенный каталог: ${(catalog || []).length} станций. Скрыто: ${e.hidden.length}, в избранном: ${e.fav.length}. Своих: ${myStations().length}.</p>`, [
      { text: "Импорт .m3u", onClick: () => { importDialog(); return true; } },
      { text: "Экспорт", onClick: () => { exportM3U(); } },
      { text: `Скрытые станции (${e.hidden.length})`, onClick: () => { setTimeout(hiddenStations, 0); } },
      { text: "Закрыть" }]);
  }
  function showStations(title, items, back) {
    list.innerHTML = "";
    newList();
    setHead(`${back ? `<button class="btn" id="h-back">‹</button>` : ""}<span class="grow">${esc(title)} · ${items.length}</span>`);
    if (back) $("#h-back").onclick = back;
    if (!items.length) list.innerHTML = `<div class="msg">Ничего нет</div>`;
    const frag = document.createDocumentFragment();
    items.slice(0, 400).forEach(st => frag.appendChild(stationRow(st)));
    list.appendChild(frag);
    if (items.length > 400) list.insertAdjacentHTML("beforeend", `<div class="msg">Показаны первые 400 — уточните поиск</div>`);
    markPlaying();
    checkStations(items.slice(0, 60));
  }
  function playStation(st) {
    S.queue = [];
    S.source = { kind: "radio", station: st, from: st.name };
    remember({ kind: "radio", station: st });
    setTimeout(srcPaint, 0);
    S.nasCover = null;
    wa.setTracksToPlay([{ url: "/radio?u=" + encodeURIComponent(st.url), metaData: { artist: st.name, title: "в эфире", album: "Радио" } }]);
    toast("Подключаюсь к «" + st.name + "»…");
  }
  // «Сейчас играет» из метаданных потока — в бегущую строку Winamp и уведомление
  let radioTimer = null, radioLast = null;
  function radioWatch() {
    clearInterval(radioTimer);
    const u = currentUrl();
    if (!u || !u.startsWith("/radio?u=")) return;
    const src = decodeURIComponent(u.slice(9));
    const name = S.source && S.source.station ? S.source.station.name : "Радио";
    const tick = async () => {
      const r = await fetch("/api/radio/now?u=" + encodeURIComponent(src)).then(x => x.json()).catch(() => ({}));
      if (r.title && r.title !== radioLast) {
        radioLast = r.title;
        const id = state().playlist.currentTrack;
        const parts = r.title.split(" - ");
        wa.store.dispatch({ type: "SET_MEDIA_TAGS", id, artist: parts.length > 1 ? parts[0] : name, title: parts.length > 1 ? parts.slice(1).join(" - ") : r.title,
          album: name, sampleRate: 44100, bitrate: 192000, numberOfChannels: 2 });
        notifyNative(r.title);
      }
    };
    radioLast = null;
    setTimeout(tick, 2500);
    radioTimer = setInterval(tick, 10000);
  }
  // ---------------------------------------------------------------- NAS (сетевая папка SMB)
  const nasUrl = (id, p) => "/nas/file?id=" + encodeURIComponent(id) + "&p=" + encodeURIComponent(p);
  const baseName = n => n.replace(/\.[^.]+$/, "");
  function nasTracks(id, paths) {
    // теги даём сразу (из имени файла и папки): иначе Webamp сам скачивает каждый файл плейлиста ради тегов,
    // занимает все соединения WebView, и папки перестают открываться, а следующий трек — запускаться
    return paths.map(p => {
      const parts = p.split("/"), file = parts.pop(), folder = parts.pop() || "NAS";
      const name = baseName(file).replace(/^\d{1,3}[\s.\-_]+/, "") || baseName(file);
      // duration задаём сразу: без неё Webamp открывает каждый файл скрытым плеером, чтобы узнать длину
      return { url: nasUrl(id, p), duration: 0, defaultName: baseName(file), metaData: { title: name, artist: folder, album: folder } };
    });
  }
  function playNas(id, paths, start, coverUrl) {
    if (!paths.length) return toast("Нет аудиофайлов");
    S.queue = [];
    S.source = { kind: "nas", id, from: (S.nasNames && S.nasNames[id]) || "NAS" };
    remember({ kind: "nas", id, files: paths.slice(0, 500), index: start || 0 });
    setTimeout(srcPaint, 0);
    S.nasCover = coverUrl || null;
    wa.setTracksToPlay(nasTracks(id, paths));
    if (start > 0) setTimeout(() => playIndex(start), 0);
  }
  async function nasApi(path, params, post) {
    const r = post
      ? await fetch("/api/nas/" + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() })
      : await fetch("/api/nas/" + path + "?" + new URLSearchParams(params || {}));
    const j = await r.json();
    if (j && j.error) throw new Error(j.error);
    return j;
  }
  function nasForm(conn) {
    const c = conn || {};
    modal(c.id ? "Подключение к NAS" : "Подключить сетевую папку", `<div class="form">
      <label>Адрес папки</label><input id="nas-addr" placeholder="\\\\192.168.1.57\\music" value="${esc(c.addr || "")}" autocapitalize="off" autocomplete="off">
      <label>Пользователь (пусто — гость)</label><input id="nas-user" value="${esc(c.user || "")}" autocapitalize="off" autocomplete="off">
      <label>Пароль${c.id ? " (пусто — не менять)" : ""}</label><input id="nas-pass" type="password" autocomplete="off">
      <label>Название (необязательно)</label><input id="nas-name" value="${esc(c.name || "")}" placeholder="NAS · музыка"></div>
      <p class="muted">Как в Проводнике Windows: \\\\адрес\\общая_папка, можно с подпапкой. Протокол SMB 2/3 — TerraMaster, Synology, Windows, Samba. Пароль хранится только на ${DEVICE}.</p>
      <p id="nas-err" class="err"></p>`, [
      ...(c.id ? [{ text: "Удалить", cls: "danger", onClick: async () => { await nasApi("delete", { id: c.id }, true); S.nasPath = null; tabs.nas(); } }] : []),
      { text: "Отмена" },
      { text: "Подключить", cls: "primary", onClick: async b => {
        b.textContent = "Подключаюсь…";
        try {
          const r = await nasApi("save", { id: c.id || "", addr: $("#nas-addr").value, user: $("#nas-user").value, pass: $("#nas-pass").value, name: $("#nas-name").value }, true);
          S.nasPath = { id: r.id, p: "" };
          toast("Папка подключена");
          tabs.nas();
        } catch (e) {
          b.textContent = "Подключить";
          $("#nas-err").textContent = e.message;
          return true;
        }
      } }]);
  }
  async function nasBrowse(conn, p) {
    S.nasPath = { id: conn.id, p };
    setHead("");
    msg("Открываю папку…");
    let r;
    try { r = await nasApi("browse", { id: conn.id, p }); } catch (e) {
      list.innerHTML = `<div class="msg">Не удалось открыть: ${esc(e.message)}</div>`;
      const b = document.createElement("button"); b.className = "btn more"; b.textContent = "Настройки подключения"; b.onclick = () => nasForm(conn); list.appendChild(b);
      const b2 = document.createElement("button"); b2.className = "btn more"; b2.textContent = "‹ К списку подключений"; b2.onclick = () => { S.nasPath = null; tabs.nas(); }; list.appendChild(b2);
      return;
    }
    (S.nasNames = S.nasNames || {})[conn.id] = conn.name;
    if (S.tab !== "nas") return;
    const parts = p ? p.split("/") : [];
    const crumbs = [`<a href="#" data-p="">${esc(conn.name)}</a>`].concat(parts.map((x, i) => `<a href="#" data-p="${esc(parts.slice(0, i + 1).join("/"))}">${esc(x)}</a>`));
    const filePaths = r.files.map(f => (p ? p + "/" : "") + f.name);
    const coverUrl = r.cover ? nasUrl(conn.id, (p ? p + "/" : "") + r.cover) : null;
    setHead(`<button class="btn" id="h-back">‹</button><span class="grow">${r.files.length ? r.files.length + " файлов" : ""}${r.dirs.length ? (r.files.length ? " · " : "") + r.dirs.length + " папок" : ""}</span>` +
      (r.files.length ? `<button class="btn" id="h-shuffle">⤮</button><button class="btn" id="h-play">▶ Всё</button><button class="btn" id="h-add">+</button>` : "") +
      `<button class="btn" id="h-deep" title="Играть всё, включая подпапки">▶ С подпапками</button>`);
    $("#h-back").onclick = () => p ? nasBrowse(conn, parts.slice(0, -1).join("/")) : (S.nasPath = null, tabs.nas());
    if (r.files.length) {
      $("#h-play").onclick = () => playNas(conn.id, filePaths, 0, coverUrl);
      $("#h-shuffle").onclick = () => { const a = filePaths.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } playNas(conn.id, a, 0); };
      $("#h-add").onclick = () => { wa.appendTracks(nasTracks(conn.id, filePaths)); toast("Добавлено в плейлист Winamp"); };
    }
    $("#h-deep").onclick = async () => {
      toast("Собираю файлы из подпапок…");
      try {
        const s2 = await nasApi("scan", { id: conn.id, p });
        if (s2.limited) toast("Файлов много — взял первые 2000");
        playNas(conn.id, s2.files, 0);
      } catch (e) { toast(e.message); }
    };
    list.innerHTML = `<div class="crumbs">${crumbs.join(" › ")}</div>`;
    newList();
    list.querySelectorAll(".crumbs a").forEach(a => a.onclick = e => { e.preventDefault(); nasBrowse(conn, a.dataset.p); });
    if (!r.dirs.length && !r.files.length) list.insertAdjacentHTML("beforeend", `<div class="msg">Здесь нет папок и аудиофайлов</div>`);
    r.dirs.forEach(d => {
      const row = document.createElement("div");
      row.className = "row";
      row.innerHTML = `<div class="ico">📁</div><div class="meta"><div class="t">${esc(d)}</div></div><span class="d">›</span>`;
      row.onclick = () => nasBrowse(conn, (p ? p + "/" : "") + d);
      list.appendChild(row);
    });
    r.files.forEach((f, i) => {
      const row = document.createElement("div");
      row.className = "row";
      row.dataset.url = nasUrl(conn.id, filePaths[i]);
      const ext = (f.name.match(/\.([^.]+)$/) || [, ""])[1].toUpperCase();
      row.innerHTML = (coverUrl ? `<img loading="lazy" src="${esc(coverUrl)}" alt="">` : `<div class="ico">🎵</div>`) +
        `<div class="meta"><div class="t">${esc(baseName(f.name))}</div><div class="a">${ext} · ${(f.size / 1048576).toFixed(1)} МБ</div></div>`;
      row.onclick = () => playNas(conn.id, filePaths, i, coverUrl);
      list.appendChild(row);
    });
    markPlaying();
  }

  // ---------------------------------------------------------------- общие строки-разделы
  function folderRow(title, sub, icon, onClick, img) {
    const row = document.createElement("div");
    row.className = "row";
    row.innerHTML = (img ? `<img loading="lazy" src="${esc(img)}" alt="">` : `<div class="ico">${icon}</div>`) +
      `<div class="meta"><div class="t">${esc(title)}</div><div class="a">${esc(sub || "")}</div></div><span class="d">›</span>`;
    row.onclick = onClick;
    list.appendChild(row);
    return row;
  }
  const ymCover = (o, size = "100x100") => { const u = o && (o.coverUri || (o.cover && (o.cover.uri || (o.cover.itemsUri && o.cover.itemsUri[0]))) || o.ogImage); return u ? "https://" + u.replace("%%", size) : null; };

  // ---------------------------------------------------------------- подборки Яндекса
  async function playlistsByIds(ids) {
    if (!ids.length) return [];
    return (await api("playlists/list", { form: { "playlist-ids": ids.slice(0, 60).map(x => `${x.uid}:${x.kind}`).join(",") } })) || [];
  }
  async function openAlbum(al, back) {
    msg("Загрузка альбома…");
    const r = await api(`albums/${al.id}/with-tracks`);
    const tracks = [].concat(...((r && r.volumes) || []));
    renderTracks(tracks);
    headActions((r && r.title) || al.title || "Альбом", tracks, `<button class="btn" id="h-back">‹</button>`);
    $("#h-back").onclick = back;
  }
  // страница исполнителя: популярные треки и альбомы
  async function openArtist(ar, back) {
    msg("Загрузка исполнителя…");
    let r;
    try { r = await api(`artists/${ar.id}/brief-info`); } catch (e) { return msg(esc(e.message)); }
    const name = (r && r.artist && r.artist.name) || ar.name || "Исполнитель";
    const tracks = (r && r.popularTracks) || [];
    const albums = ((r && r.albums) || []).concat((r && r.alsoAlbums) || []);
    renderTracks(tracks);
    headActions(name, tracks, `<button class="btn" id="h-back">‹</button>`);
    $("#h-back").onclick = back;
    if (!tracks.length) list.innerHTML = `<div class="msg">У исполнителя нет популярных треков</div>`;
    if (albums.length) {
      const h = document.createElement("div");
      h.className = "sect";
      h.textContent = "Альбомы · " + albums.length;
      list.appendChild(h);
      albums.forEach(al => folderRow(al.title, (al.year ? al.year + " · " : "") + (al.trackCount ? al.trackCount + " треков" : ""), "💿",
        () => openAlbum(al, () => openArtist(ar, back)).catch(e => msg(esc(e.message))), ymCover(al)));
    }
  }
  function showPlaylists(title, pls, back) {
    list.innerHTML = ""; newList();
    setHead(`<button class="btn" id="h-back">‹</button><span class="grow">${esc(title)}</span>`);
    $("#h-back").onclick = back;
    if (!pls.length) return msg("Пусто");
    pls.forEach(p => folderRow(p.title, (p.trackCount ? p.trackCount + " треков" : "") + (p.owner && p.owner.name && p.owner.login !== "yamusic-daily" ? " · " + p.owner.name : ""), "🎶",
      () => openPlaylist(p).then(() => { $("#h-back").onclick = () => showPlaylists(title, pls, back); }), ymCover(p)));
  }
  function showAlbums(title, albums, back) {
    list.innerHTML = ""; newList();
    setHead(`<button class="btn" id="h-back">‹</button><span class="grow">${esc(title)}</span>`);
    $("#h-back").onclick = back;
    albums.forEach(al => folderRow(al.title, ((al.artists || []).map(a => a.name).join(", ")) + (al.year ? " · " + al.year : ""), "💿",
      () => openAlbum(al, () => showAlbums(title, albums, back)).catch(e => msg(esc(e.message))), ymCover(al)));
  }
  // Подборки — как на главной Яндекс Музыки: все блоки витрины (landing3) + каталог «Настроения / Занятия / Эпохи…» (metatags).
  // Незнакомые блоки пропускаем: Яндекс меняет витрину, а лишнего пункта лучше не показать, чем показать сломанный.
  const LANDING_BLOCKS = "personalplaylists,play_contexts,promotions,new-releases,new-playlists,mixes,playlists,albums,artists,chart,podcasts,non-music_main_podcasts";
  const BLOCK_TITLES = { "personal-playlists": "Для вас", "play-contexts": "Вы недавно слушали", promotions: "Рекомендуем", "new-releases": "Новое",
    "new-playlists": "Новое", mixes: "Настроения и жанры", playlists: "Плейлисты", albums: "Альбомы", artists: "Исполнители", chart: "Чарт", podcasts: "Подкасты", "non-music_main_podcasts": "Подкасты" };
  // ♥ альбомы пользователя; podcasts=true — только подкасты, false — только музыка
  async function likedAlbums(podcasts) {
    const r = await api(`users/${S.uid}/likes/albums?rich=true`);
    return ((r || []).map(x => x.album || x).filter(a => a && a.id && ((a.type === "podcast" || a.metaType === "podcast") === podcasts)));
  }
  // ссылка music.yandex.ru/… → что открыть
  function openYmUrl(url, title, back) {
    const u = String(url || "");
    let m;
    if ((m = u.match(/\/album\/(\d+)/))) return openAlbum({ id: m[1], title }, back).catch(e => msg(esc(e.message)));
    if ((m = u.match(/\/users\/([^/]+)\/playlists\/(\d+)/))) return openPlaylist({ uid: m[1], kind: m[2], title }).then(() => { $("#h-back").onclick = back; }).catch(e => msg(esc(e.message)));
    if ((m = u.match(/\/artist\/(\d+)/))) return openArtist({ id: m[1], name: title }, back);
    if ((m = u.match(/\/tag\/([^/?]+)/))) return openTag(m[1], title, back);
    toast("Эту подборку Qwidamp пока не умеет открывать");
  }
  async function openTag(tag, title, back) {
    msg("Загрузка…");
    try {
      const r = await api(`tags/${encodeURIComponent(tag)}/playlist-ids`);
      showPlaylists(title, await playlistsByIds((r && r.ids) || []), back);
    } catch (e) { msg(esc(e.message)); }
  }
  async function picksRoot() {
    setHead(`<span class="grow">Подборки Яндекс Музыки</span>`);
    msg("Загрузка…");
    const back = () => switchTab("picks");
    const [feed, land, meta] = await Promise.all([api("feed").catch(() => null), api("landing3?blocks=" + LANDING_BLOCKS).catch(() => null), api("metatags").catch(() => null)]);
    if (S.tab !== "picks") return;
    list.innerHTML = ""; newList();
    const sect = t => list.insertAdjacentHTML("beforeend", `<div class="crumbs">${esc(t)}</div>`);
    const seen = new Set(); // одинаковое из разных блоков — один раз
    const once = k => { if (seen.has(k)) return false; seen.add(k); return true; };
    const plRow = (p, icon) => {
      if (!p || !p.kind || !once("pl:" + ((p.owner && p.owner.uid) || p.uid) + ":" + p.kind)) return;
      folderRow(p.title, p.description || (p.trackCount ? p.trackCount + " треков" : "") + (p.owner && p.owner.name && p.owner.login !== "yamusic-daily" ? " · " + p.owner.name : ""), icon,
        () => openPlaylist(p).then(() => { $("#h-back").onclick = back; }).catch(e => msg(esc(e.message))), ymCover(p));
    };
    const alRow = al => { if (al && al.id && once("al:" + al.id)) folderRow(al.title, ((al.artists || []).map(a => a.name).join(", ")) + (al.year ? " · " + al.year : ""), "💿", () => openAlbum(al, back).catch(e => msg(esc(e.message))), ymCover(al)); };
    // «Для вас» — дневной плейлист, премьера, тайник…
    const gen = ((feed && feed.generatedPlaylists) || []).filter(g => g.ready && g.data).map(g => g.data);
    if (gen.length) { sect("Для вас"); gen.forEach(p => plRow(p, "✨")); }
    // моё: ♥ альбомы и подкасты
    if (S.uid) {
      sect("Моё");
      folderRow("Любимые альбомы", "альбомы с ♥", "💿", async () => {
        msg("Загрузка…");
        try { const al = await likedAlbums(false); al.length ? showAlbums("Любимые альбомы · " + al.length, al, back) : msg("Пока нет альбомов с ♥ — поставьте ♥ альбому в Яндекс Музыке"); } catch (e) { msg(esc(e.message)); }
      });
      folderRow("Любимые подкасты", "подкасты с ♥", "🎙", async () => {
        msg("Загрузка…");
        try { const al = await likedAlbums(true); al.length ? showAlbums("Любимые подкасты · " + al.length, al, back) : msg("Пока нет подкастов с ♥"); } catch (e) { msg(esc(e.message)); }
      });
    }
    let newShown = false;
    const addNew = () => {
      newShown = true;
      sect("Новое");
      folderRow("Новые релизы", "свежие альбомы и синглы", "🆕", async () => {
        msg("Загрузка…");
        const r = await api("landing3/new-releases");
        const ids = ((r && r.newReleases) || []).slice(0, 60);
        showAlbums("Новые релизы", (ids.length ? await api("albums", { form: { "album-ids": ids.join(",") } }) : []) || [], back);
      });
      folderRow("Новые плейлисты", "от редакции Яндекс Музыки", "📝", async () => {
        msg("Загрузка…");
        const r = await api("landing3/new-playlists");
        showPlaylists("Новые плейлисты", await playlistsByIds((r && r.newPlaylists) || []), back);
      });
    };
    for (const bl of (land && land.blocks) || []) {
      const ents = (bl.entities || []).map(e => ({ type: e.type, d: e.data })).filter(e => e.d);
      const title = bl.title || BLOCK_TITLES[bl.type] || "";
      const before = list.children.length;
      if (bl.type === "personal-playlists") {
        if (!gen.length) sect(title);
        ents.forEach(e => plRow(e.d.data || e.d, "✨"));
      } else if (bl.type === "play-contexts") {
        sect(title);
        ents.forEach(({ d }) => {
          const ci = String(d.contextItem || ""), name = (d.payload && d.payload.title) || d.title || "";
          if (d.context === "album" && /^\d+$/.test(ci)) once("al:" + ci) && folderRow(name || "Альбом", "альбом", "💿", () => openAlbum({ id: ci, title: name }, back).catch(e => msg(esc(e.message))), d.payload && ymCover(d.payload));
          else if (d.context === "playlist" && ci.includes(":")) { const [uid, kind] = ci.split(":"); once("pl:" + uid + ":" + kind) && folderRow(name || "Плейлист", "плейлист", "🎶", () => openPlaylist({ uid, kind, title: name }).then(() => { $("#h-back").onclick = back; }).catch(e => msg(esc(e.message))), d.payload && ymCover(d.payload)); }
          else if (d.context === "artist" && /^\d+$/.test(ci)) once("ar:" + ci) && folderRow(name || "Исполнитель", "исполнитель", "🎤", () => openArtist({ id: ci, name }, back), d.payload && ymCover(d.payload));
        });
      } else if (bl.type === "promotions") {
        sect(title);
        ents.forEach(({ d }) => d.url && once("u:" + d.url) && folderRow(d.title || d.heading || "Подборка", d.subtitle || d.heading || "", "⭐", () => openYmUrl(d.url, d.title || d.heading || "", back),
          d.imageUri ? "https://" + d.imageUri.replace("%%", "100x100") : null));
      } else if (bl.type === "new-releases" || bl.type === "new-playlists") {
        if (!newShown) addNew();
      } else if (bl.type === "mixes") {
        sect(title);
        ents.forEach(({ d }) => { const tag = (String(d.url || "").match(/\/tag\/([^/?]+)/) || [])[1]; if (tag && once("tag:" + tag)) folderRow(d.title, "подборка плейлистов", "🎭", () => openTag(tag, d.title, back), d.backgroundImageUri ? "https://" + d.backgroundImageUri.replace("%%", "100x100") : null); });
      } else if (bl.type === "playlists") {
        sect(title); ents.forEach(({ d }) => plRow(d, "🎶"));
      } else if (bl.type === "albums") {
        sect(title); ents.forEach(({ d }) => alRow(d));
      } else if (/podcast/.test(bl.type)) {
        sect(title || "Подкасты");
        ents.forEach(({ d }) => { const al = d.album || d; if (al && al.id && once("al:" + al.id)) folderRow(al.title, (al.shortDescription || al.description || (al.trackCount ? al.trackCount + " выпусков" : "")).slice(0, 90), "🎙", () => openAlbum(al, back).catch(e => msg(esc(e.message))), ymCover(al)); });
      } else if (bl.type === "artists") {
        sect(title);
        ents.forEach(({ d }) => { const ar = d.artist || d; if (ar && ar.id && once("ar:" + ar.id)) folderRow(ar.name, (ar.genres || []).slice(0, 2).join(", "), "🎤", () => openArtist(ar, back), ymCover(ar)); });
      }
      // пустой раздел — без заголовка
      if (list.children.length === before + 1 && list.lastElementChild.classList.contains("crumbs")) list.lastElementChild.remove();
    }
    if (!newShown) addNew();
    // Каталог как в Яндексе: Настроения, Занятия, Эпохи, Жанры… — каждая ветка открывает список, а пункт — плейлисты
    const trees = ((meta && meta.trees) || []).filter(t => t && (t.leaves || []).length);
    if (trees.length) {
      sect("Каталог");
      trees.forEach(tr => {
        const tt = (tr.title && (tr.title.fullTitle || tr.title.title)) || tr.title || "Подборки";
        folderRow(String(tt), tr.leaves.length + " подборок", "🗂", () => {
          list.innerHTML = ""; newList();
          setHead(`<button class="btn" id="h-back">‹</button><span class="grow">${esc(String(tt))}</span>`);
          $("#h-back").onclick = back;
          tr.leaves.forEach(lf => {
            const lt = (lf.title && (lf.title.title || lf.title.fullTitle)) || lf.title || lf.tag;
            if (lf.tag) folderRow(String(lt), "подборка плейлистов", "🎭", () => openTag(lf.tag, String(lt), () => picksRoot()));
          });
        });
      });
    }
    if (!list.children.length) msg("Яндекс не вернул подборки — попробуйте позже");
  }

  // ---------------------------------------------------------------- Jamendo (свободная музыка, Creative Commons)
  const JGENRES = [["pop", "Поп"], ["rock", "Рок"], ["electronic", "Электроника"], ["hiphop", "Хип-хоп"], ["jazz", "Джаз"], ["classical", "Классика"],
    ["ambient", "Эмбиент"], ["chillout", "Чилаут"], ["lounge", "Лаунж"], ["metal", "Метал"], ["soundtrack", "Саундтреки"], ["techno", "Техно"],
    ["house", "Хаус"], ["trance", "Транс"], ["folk", "Фолк"], ["reggae", "Регги"], ["blues", "Блюз"], ["funk", "Фанк"], ["world", "Музыка мира"], ["relaxation", "Релакс"]];
  async function jam(path, params) {
    const r = await fetch("/api/jamendo/" + path + "?" + new URLSearchParams(params || {})).then(x => x.json());
    if (!r.headers || r.headers.status !== "success") throw new Error((r.headers && r.headers.error_message) || "Jamendo не ответил");
    return r.results || [];
  }
  const jTracks = params => jam("tracks", Object.assign({ limit: 100, audioformat: "mp32", imagesize: 100 }, params));
  S.extCovers = {};
  function playJamendo(tracks, start) {
    if (!tracks.length) return;
    S.queue = [];
    S.source = { kind: "jamendo", from: ctxLabel().replace(/^Jamendo · ?/, "") || "Jamendo" };
    S.nasCover = null;
    setTimeout(srcPaint, 0);
    const items = tracks.map(t => {
      const url = "/ext?u=" + encodeURIComponent(t.audio);
      S.extCovers[url] = t.image;
      return { url, duration: +t.duration || undefined, metaData: { artist: t.artist_name, title: t.name, album: t.album_name || "Jamendo" } };
    });
    wa.setTracksToPlay(items);
    if (start > 0) setTimeout(() => playIndex(start), 0);
    remember({ kind: "jamendo", tracks: tracks.slice(0, 200).map(t => ({ name: t.name, artist_name: t.artist_name, album_name: t.album_name, audio: t.audio, image: t.image, duration: t.duration })), index: start || 0 });
  }
  function jamDownload(t) {
    if (t.audiodownload_allowed === false) return toast("Автор запретил скачивание этого трека");
    modal("Скачать трек", `<p>${esc(t.artist_name)} — ${esc(t.name)}</p><p class="muted">Свободная музыка, лицензия Creative Commons${t.license_ccurl ? ": " + esc(t.license_ccurl.replace(/^https?:\/\/creativecommons.org\/licenses\//, "CC ").replace(/\/$/, "")) : ""}. Файл сохранится в «Музыка/Qwidamp» на ${DEVICE}.</p>`, [
      { text: "Отмена" },
      { text: "MP3", onClick: () => saveJam(t, "mp32", "mp3") },
      { text: "FLAC", cls: "primary", onClick: () => saveJam(t, "flac", "flac") }]);
  }
  function saveJam(t, fmt, ext) {
    const url = `https://prod-1.storage.jamendo.com/download/track/${t.id}/${fmt}/`;
    const name = `${t.artist_name} - ${t.name}.${ext}`;
    if (native && native.download) native.download(url, name, `${t.artist_name} — ${t.name}`);
    else openExternal(url);
  }
  function renderJamTracks(title, tracks, back) {
    list.innerHTML = ""; newList();
    setHead((back ? `<button class="btn" id="h-back">‹</button>` : "") + `<span class="grow">${esc(title)} · ${tracks.length}</span><button class="btn" id="h-play">▶ Всё</button><button class="btn" id="h-shuffle">⤮</button>`);
    if (back) $("#h-back").onclick = back;
    $("#h-play").onclick = () => playJamendo(tracks, 0);
    $("#h-shuffle").onclick = () => { const a = tracks.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } playJamendo(a, 0); };
    if (!tracks.length) return msg("Ничего не найдено");
    tracks.forEach((t, i) => {
      const row = document.createElement("div");
      row.className = "row";
      row.dataset.url = "/ext?u=" + encodeURIComponent(t.audio);
      row.innerHTML = (t.image ? `<img loading="lazy" src="${esc(t.image)}" alt="">` : `<div class="ico">🎵</div>`) +
        `<div class="meta"><div class="t">${esc(t.name)}</div><div class="a">${esc(t.artist_name)}</div></div><span class="d">${fmt((+t.duration || 0) * 1000)}</span>` +
        `<button class="like" data-dl="1" aria-label="Скачать">⬇</button>`;
      row.onclick = e => { if (e.target.dataset.dl) { e.stopPropagation(); return jamDownload(t); } playJamendo(tracks, i); };
      list.appendChild(row);
    });
    markPlaying();
  }
  async function jamendoRoot() {
    const back = () => switchTab("jamendo");
    setHead(`<input id="jq" type="search" placeholder="Поиск: трек, исполнитель, жанр" enterkeyhint="search" style="flex:1;min-width:0;background:#000;color:#00ff3c;border:1px solid #3a3a52;padding:7px;font:inherit">`);
    $("#jq").onkeydown = async e => {
      if (e.key !== "Enter") return;
      const q = e.target.value.trim();
      if (!q) return;
      e.target.blur();
      msg("Ищу…");
      try { renderJamTracks("«" + q + "»", await jTracks({ search: q, order: "relevance" }), back); } catch (err) { msg(esc(err.message)); }
    };
    list.innerHTML = ""; newList();
    list.insertAdjacentHTML("beforeend", `<div class="crumbs">Свободная музыка — Creative Commons. Можно слушать и скачивать.${native && native.openMusicDir ? ` <button class="btn" id="j-dir">📂 Папка загрузок</button>` : ""}</div>`);
    if ($("#j-dir")) $("#j-dir").onclick = () => native.openMusicDir();
    const tracksFolder = (t, sub, icon, params) => folderRow(t, sub, icon, async () => {
      msg("Загрузка…");
      try { renderJamTracks(t, await jTracks(params), back); } catch (e) { msg(esc(e.message)); }
    });
    tracksFolder("Популярное за неделю", "что слушают сейчас", "🔥", { order: "popularity_week" });
    tracksFolder("Популярное за месяц", "", "📈", { order: "popularity_month" });
    tracksFolder("Новинки", "свежие треки", "🆕", { order: "releasedate_desc" });
    folderRow("Радио Jamendo", "бесконечные потоки по жанрам", "📻", async () => {
      msg("Загрузка…");
      try {
        const radios = await jam("radios", { limit: 50, imagesize: 100 });
        list.innerHTML = ""; newList();
        setHead(`<button class="btn" id="h-back">‹</button><span class="grow">Радио Jamendo</span>`);
        $("#h-back").onclick = back;
        // Потоки streaming.jamendo.com больше не вещают — «радио» собираем сами:
        // случайная подборка популярных треков жанра, перемешанная, играет подряд.
        radios.forEach(rd => folderRow(rd.dispname || rd.name, "бесконечная подборка по жанру", "📻", async () => {
          toast("Собираю радио «" + (rd.dispname || rd.name) + "»…");
          try {
            const tag = ({ bestof: "", songwriting: "singersongwriter" })[rd.name] ?? String(rd.name || "").toLowerCase();
            const q = tag ? { fuzzytags: tag, order: "popularity_total" } : { order: "popularity_total" };
            let tr = await jTracks(Object.assign({ offset: Math.floor(Math.random() * 5) * 100 }, q));
            if (tr.length < 20) tr = tr.concat(await jTracks(q));
            const seen = new Set(), a = tr.filter(t => t.audio && !seen.has(t.id) && seen.add(t.id));
            if (!a.length) return toast("Для этого радио треков не нашлось");
            for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
            playJamendo(a, 0);
          } catch (e) { toast("Jamendo не ответил: " + e.message); }
        }, rd.image));
      } catch (e) { msg(esc(e.message)); }
    });
    list.insertAdjacentHTML("beforeend", `<div class="crumbs">Жанры</div>`);
    JGENRES.forEach(([tag, name]) => tracksFolder(name, "популярное в жанре", "🎸", { fuzzytags: tag, order: "popularity_month" }));
  }

  // ---------------------------------------------------------------- обновления
  let updInfo = null;
  window.qwidamp.toast = t => toast(t, 3500);
  window.qwidamp.updateStatus = (text, isErr) => {
    toast(text, isErr ? 6000 : 3000);
    const el = document.getElementById("upd-status");
    if (el) { el.textContent = text; el.className = isErr ? "err" : "muted"; }
    if (isErr) logError("обновления", text);
  };
  async function checkUpdate(manual) {
    if (manual) toast("Проверяю обновления…");
    const r = await fetch("/api/update/check").then(x => x.json()).catch(e => ({ error: String(e) }));
    if (r.error) { if (manual) toast(r.error, 5000); return null; }
    updInfo = r;
    if (!r.newer) { if (manual) toast("Установлена последняя версия " + r.current); return r; }
    const info = await fetch("/api/diag/info").then(x => x.json()).catch(() => ({}));
    if (!manual && info.updateOffered === r.latest) return r; // сами предлагаем один раз на каждую версию
    post("/api/pref", { k: "updateOffered", v: r.latest });
    let notes = (r.notes || "").replace(/\*\*/g, "").trim();
    if (notes.length > 600) notes = notes.slice(0, 600) + "…";
    modal((r.beta ? "Доступна бета-версия " : "Доступна версия ") + r.latest, `<p>Установлена ${esc(r.current)}. Обновление скачается и откроется установщик — настройки, вход и подключения сохранятся.</p>` +
      (r.beta ? `<p class="muted">Это бета для тестирования: в ней новое, но возможны ошибки. Нашли ошибку — ⚙ → Самодиагностика → «Отправить на GitHub».</p>` : "") +
      (notes ? `<pre>${esc(notes)}</pre>` : "") + `<p id="upd-status" class="muted"></p>` +
      `<p class="muted">♥ Qwidamp бесплатный — <a href="#" id="upd-don">поддержать автора</a></p>`, [
      { text: "Позже" },
      { text: "Что нового", onClick: () => { openExternal(r.pageUrl); return true; } },
      { text: "Обновить", cls: "primary", onClick: () => { installUpdate(r); return true; } }]);
    const ud = $("#upd-don");
    if (ud) ud.onclick = e => { e.preventDefault(); openExternal(DONATE.boosty); };
    return r;
  }
  function installUpdate(r) {
    if (r.apkUrl && native && native.installUpdate && !DESKTOP) return protectHint(() => native.installUpdate(r.apkUrl, r.latest));
    openExternal(r.apkUrl || r.pageUrl);
  }
  // Перед установкой APK объясняем предупреждения Google Play Защиты — чтобы не пугались и знали, куда нажать
  function protectHint(go) {
    modal("Сейчас откроется установщик Android", `<p>Android может предупредить, что приложение <b>«небезопасное»</b> или <b>«заблокировано Play Защитой»</b>. Это обычное предупреждение для программ не из Google Play — Qwidamp не делает ничего вредного, его код открыт на GitHub.</p>
      <p class="muted">Почему так: приложение ставится не из Google Play, его пока установило мало людей, и оно умеет обновлять себя само — по этим признакам Google помечает его «на всякий случай».</p>
      <table class="finfo">
        <tr><td>«Запрещена установка из этого источника»</td><td><b>Настройки</b> → включите <b>«Разрешить из этого источника»</b> → назад → <b>Установить</b></td></tr>
        <tr><td>«Заблокировано Play Защитой»</td><td><b>Подробнее</b> (⌄) → <b>Всё равно установить</b></td></tr>
        <tr><td>«Отправить на проверку?»</td><td><b>Не отправлять</b> (или «Отправить» — не мешает)</td></tr>
        <tr><td>«Может быть вредоносным. Удалить?»</td><td><b>Не удалять</b></td></tr>
        <tr><td>Кнопка «Обновить» / «Установить»</td><td>нажмите — настройки, вход и станции сохранятся</td></tr>
      </table>`, [
      { text: "Отмена" },
      { text: "Понятно, установить", cls: "primary", onClick: () => { go(); } }]);
  }

  // ---------------------------------------------------------------- самодиагностика
  function webInfo() {
    const lines = ["— Интерфейс"];
    lines.push("Браузерный движок: " + (navigator.userAgent.match(/Chrome\/[\d.]+/) || ["?"])[0]);
    let gl = "нет";
    try { const c = document.createElement("canvas"); gl = c.getContext("webgl2") ? "WebGL2" : c.getContext("webgl") ? "WebGL1 (Milkdrop может не работать)" : "нет (Milkdrop не будет работать)"; } catch (e) { }
    lines.push("Графика: " + gl);
    lines.push("Экран: " + innerWidth + "×" + innerHeight + ", масштаб " + devicePixelRatio);
    lines.push("Режим: " + S.mode + (S.immersive ? " (весь экран)" : "") + ", вкладка: " + S.tab);
    lines.push("Яндекс: " + (S.uid ? "вход выполнен" : "без входа") + (S.uid ? ", Плюс: " + (S.plus ? "есть" : "нет") : ""));
    const u = currentUrl();
    lines.push("Играет: " + (wa.getMediaStatus() || "?") + (u ? " · " + (u.startsWith("/stream/") ? "Яндекс " + decodeURIComponent(u.slice(8)) : u.startsWith("/nas/") ? "NAS" : u.startsWith("/radio") ? "радио " + decodeURIComponent(u.slice(9)) : "файл") : ""));
    lines.push("Треков в плейлисте Winamp: " + wa.getPlaylistTracks().length);
    const md = state().milkdrop;
    lines.push("Milkdrop: " + (md && md.presets ? md.presets.length + " пресетов" : "не загружен"));
    lines.push("Своих радиостанций: " + myStations().length);
    return lines.join("\n");
  }
  async function runDiag() {
    // проверяем по частям — шкала показывает, что идёт и сколько осталось
    const STAGES = [["head", "Устройство"], ["yandex", "Яндекс Музыка"], ["nas", "Сетевые папки (NAS)"], ["radio", "Радио"], ["updates", "Обновления"], ["journal", "Журнал ошибок"]];
    modal("Самодиагностика", `<div class="diag-prog"><div class="dp-bar"><div class="dp-fill"></div></div>
      <p class="dp-step">Начинаю…</p><p class="muted dp-time"></p></div>`, [{ text: "Отмена" }]);
    const t = currentYm();
    const track = t && t.id ? t.id : "";
    const t0 = Date.now();
    const timer = setInterval(() => { const el = $(".dp-time"); if (el) el.textContent = "Прошло " + Math.round((Date.now() - t0) / 1000) + " с"; }, 500);
    const parts = [];
    try {
      for (let i = 0; i < STAGES.length; i++) {
        if ($("#modal").hidden || !$(".diag-prog")) return;
        const [part, name] = STAGES[i];
        $(".dp-step").textContent = `Шаг ${i + 1} из ${STAGES.length}: ${name}…`;
        $(".dp-fill").style.width = Math.round(i / STAGES.length * 100 + 4) + "%";
        const q = new URLSearchParams({ part });
        if (track) q.set("track", track);
        parts.push(await Promise.race([
          fetch("/api/diag/selftest?" + q).then(x => x.text()),
          new Promise(r => setTimeout(() => r(`\n— ${name}\nОШИБКА: нет ответа за 45 секунд\n`), 45000)),
        ]).catch(e => `\n— ${name}\nОШИБКА: сервер приложения не ответил: ${e}\n`));
      }
      $(".dp-fill").style.width = "100%";
    } finally { clearInterval(timer); }
    const text = parts.join("");
    const report = text.replace(/\n— Сетевые папки/, "\n" + webInfo() + "\n\n— Сетевые папки");
    if ($("#modal").hidden) return;
    const warn = /ОШИБКА|НЕ ВЫПОЛНЕН|ЗАПРЕЩЕНЫ|НЕТ —|НЕТ ПОДКЛЮЧЕНИЯ/.test(report);
    const battery = /Экономия батареи для Qwidamp: включена/.test(report);
    modal("Самодиагностика", `<p>${warn ? "⚠ Есть проблемы — они отмечены словами ОШИБКА / НЕ / ЗАПРЕЩЕНЫ." : "✓ Серьёзных проблем не найдено."}</p>` +
      (battery ? `<p class="muted">Если музыка обрывается в фоне — отключите экономию батареи для Qwidamp (кнопка ниже).</p>` : "") +
      `<pre>${esc(report)}</pre>`, [
      ...(battery && native && native.fixBattery ? [{ text: "Батарея…", onClick: () => { native.fixBattery(); return true; } }] : []),
      { text: "Копировать", onClick: () => { copyText(report); toast("Отчёт скопирован"); return true; } },
      { text: "Очистить журнал", onClick: async () => { await post("/api/diag/clear"); toast("Журнал очищен"); } },
      { text: "Отправить на GitHub", cls: "primary", onClick: () => { sendReport(report); return true; } },
      { text: "Закрыть" }]);
  }
  async function showJournal() {
    modal("Журнал ошибок", `<p class="muted">Загружаю…</p>`);
    let d = null;
    try { d = await fetch("/api/diag/info").then(x => x.json()); } catch (e) { }
    if ($("#modal").hidden) return;
    if (!d) return modal("Журнал ошибок", "Не удалось прочитать журнал: сервер приложения не ответил.");
    const lines = d.lines || [];
    modal("Журнал ошибок (" + lines.length + ")", (lines.length ? `<pre>${esc(lines.join("\n\n"))}</pre>` : `<p class="ok-big">✓ Ошибок нет</p><p class="muted">Журнал пуст — приложение не записало ни одной ошибки.</p>`) +
      (d.lastCrash ? `<p>Последний сбой:</p><pre>${esc(d.lastCrash)}</pre>` : ""),
      lines.length || d.lastCrash ? [{ text: "Копировать", onClick: () => { copyText(lines.join("\n\n") + (d.lastCrash ? "\n\n" + d.lastCrash : "")); toast("Журнал скопирован"); return true; } },
        { text: "Очистить", onClick: async () => { await post("/api/diag/clear"); toast("Журнал очищен"); } }, { text: "Закрыть" }] : [{ text: "Закрыть" }]);
  }
  function copyText(t) {
    if (native && native.copy) native.copy(t);
    else if (navigator.clipboard) navigator.clipboard.writeText(t).catch(() => { });
  }
  function sendReport(report) {
    modal("Отчёт на GitHub", `<p>Откроется страница отчёта об ошибке на GitHub с уже заполненным отчётом (нужен аккаунт GitHub). Опишите, что произошло, и нажмите «Create».</p>
      <p class="muted">Отчёт виден всем. В нём нет токена, пароля NAS и названий ваших треков и плейлистов — но проверьте текст перед отправкой. Полный отчёт также скопирован в буфер обмена.</p>`, [
      { text: "Отмена" },
      { text: "Открыть GitHub", cls: "primary", onClick: () => {
        copyText(report);
        const ver = (report.match(/^Qwidamp (.+)$/m) || [, "?"])[1];
        // Windows открывает ссылки не длиннее ~2000 символов — длинный отчёт в адрес не кладём, он в буфере обмена
        const base = "https://github.com/anridro/qwidamp/issues/new?template=bug.yml&title=" + encodeURIComponent("Ошибка в Qwidamp " + ver)
          + "&app=" + encodeURIComponent((DESKTOP ? "Windows " : "Android ") + ver);
        const note = "\n… (полный отчёт скопирован в буфер обмена — вставьте его сюда: Ctrl+V)";
        let r = report, url = base + "&log=" + encodeURIComponent(r);
        const LIMIT = DESKTOP ? 1900 : 7000;
        while (url.length > LIMIT && r.length > 40) { r = report.slice(0, Math.floor(r.length * 0.8)); url = base + "&log=" + encodeURIComponent(r + note); }
        if (url.length > LIMIT) url = base;
        openExternal(url);
        toast("Отчёт скопирован — на GitHub вставьте его в поле журнала (Ctrl+V)", 6000);
      } }]);
  }

  // ---------------------------------------------------------------- старт
  async function boot() {
    try {
      const skin = await fetch("/skin.wsz", { method: "GET" });
      if (skin.ok) wa.setSkinFromUrl("/skin.wsz");
    } catch (e) { }
    await wa.renderInto($("#wa"));
    S.ready = true;
    refreshQuality();
    installCyrillicFont().catch(() => { }); installTitle().catch(() => { });
    layout();
    setMode("lib");

    const st = await fetch("/api/status").then(r => r.json()).catch(() => ({}));
    if (!st.loggedIn) { showLogin(); afterStart(); return; }
    try {
      const acc = await api("account/status");
      S.uid = acc && acc.account && acc.account.uid;
      S.plus = !!(acc && acc.plus && acc.plus.hasPlus);
      if (!S.uid) { showLogin(); return; }
      loadLikeIds().catch(() => { });
      if (!S.plus) toast("Без Яндекс Плюса доступны только отрывки треков", 4000);
    } catch (e) { msg("Нет связи с Яндекс Музыкой: " + esc(e.message)); return; }
    switchTab("wave");
    afterStart();
  }
  async function afterStart() {
    donateReminder();
    if (native && native.onFavs) setTimeout(() => loadCatalog().then(pushFavs).catch(() => { }), 3000);
    if (localStorage.getItem("autoplay") === "1" && !wa.getPlaylistTracks().length) setTimeout(resumeLast, 1200);
    const d = await fetch("/api/diag/info").then(x => x.json()).catch(() => null);
    if (!d) return;
    if (d.crashUnseen) {
      post("/api/diag/seen");
      modal("Qwidamp аварийно закрылся", `<p>В прошлый раз приложение упало. Отчёт поможет исправить ошибку.</p><pre>${esc(d.lastCrash.slice(0, 1200))}</pre>`, [
        { text: "Не сейчас" }, { text: "Самодиагностика и отчёт", cls: "primary", onClick: () => { runDiag(); return true; } }]);
      return;
    }
    if (!FDROID && d.autoUpdate && Date.now() - (+d.updateChecked || 0) > 24 * 3600e3) setTimeout(() => checkUpdate(false), 4000);
    S.wv2Missing = !!(DESKTOP && d.webview2Missing); // для ⚙ → «Окно»
    // Windows без WebView2: окно Edge с серым заголовком — один раз подсказываем, как получить окно без рамки
    if (DESKTOP && d.webview2Missing && localStorage.getItem("wv2Hint") !== "1") {
      localStorage.setItem("wv2Hint", "1");
      setTimeout(() => modal("Окно без серой рамки", `<p>Для своего окна Qwidamp — без серого заголовка, с кнопками ⏮ ⏯ ⏭ на панели задач — нужен бесплатный компонент <b>Microsoft Edge WebView2</b>. На этом компьютере его нет, поэтому плеер открыт в окне Edge.</p>
        <p>Скачайте установщик Microsoft, запустите его и перезапустите Qwidamp.</p>`, [
        { text: "Позже" },
        { text: "Скачать WebView2", cls: "primary", onClick: () => { openExternal("https://go.microsoft.com/fwlink/p/?LinkId=2124703"); } }]), 6000);
    }
  }
  boot();
})();

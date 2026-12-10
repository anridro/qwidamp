/* Qwidamp — Яндекс Музыка в Webamp.
 * Запросы к API идут через локальный сервер приложения: /api/ym/<метод> → api.music.yandex.net/<метод>.
 * Звук — /stream/<id трека>. Методы API — по MarshalX/yandex-music-api и acherkashin/yandex-music-open-api. */
(() => {
  "use strict";
  const $ = (s, el = document) => el.querySelector(s);
  const native = window.QwidampNative || null;
  const app = $("#app"), list = $("#list"), head = $("#listhead");

  const S = {
    uid: null, plus: false, likes: new Set(),
    tab: "wave", mode: "lib",
    queue: [],           // треки Яндекса в том же порядке, что и плейлист Webamp
    source: null,        // откуда текущая очередь: {kind:'wave'|'list', ...}
    wave: { batchId: null, loading: false, mood: localStorage.getItem("waveMood") || "all" },
    shown: [],           // треки текущего списка на экране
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
    if (r.status === 401 || r.status === 403) { showLogin(); throw new Error("Нужно войти заново"); }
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
    url: "/stream/" + encodeURIComponent(t.id),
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

  // Окна Webamp складываем столбиком на ширину экрана: главное, эквалайзер (если открыт), плейлист до низа.
  let arranging = false;
  const AWAY = 5000; // окна, которые сейчас не нужны, уезжают за край
  function setWindowOpen(id, open) {
    const w = state().windows.genWindows[id];
    if (w && w.open !== open) wa.store.dispatch({ type: "TOGGLE_WINDOW", windowId: id });
  }
  function arrange(avail) {
    const g = state().windows.genWindows;
    arranging = true;
    if (S.mode === "viz") {
      // Milkdrop: под главным окном до низа экрана (или весь экран в режиме ⛶)
      setWindowOpen("milkdrop", true);
      const top = S.immersive ? 0 : 116;
      const extra = Math.max(0, Math.floor((avail - top - 116) / 29));
      wa.store.dispatch({ type: "UPDATE_WINDOW_POSITIONS", absolute: true, positions: {
        main: { x: 0, y: S.immersive ? AWAY : 0 }, equalizer: { x: 0, y: AWAY }, playlist: { x: 0, y: AWAY }, milkdrop: { x: 0, y: top } } });
      const m = state().windows.genWindows.milkdrop;
      if (m && m.size[1] !== extra) wa.store.dispatch({ type: "WINDOW_SIZE_CHANGED", windowId: "milkdrop", size: [0, extra] });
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
    const z = Math.min(window.innerWidth / 275, 3);
    el.style.zoom = z;
    wrap.scrollTop = 0;
    if (S.mode === "player" || S.mode === "viz") {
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
    layout();
    requestAnimationFrame(layout);
  }
  $("#mode-player").onclick = () => setMode("player");
  $("#mode-lib").onclick = () => setMode("lib");
  $("#mode-viz").onclick = () => setMode("viz");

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
  document.querySelectorAll("#vizbar [data-k]").forEach(b => b.onclick = e => { e.stopPropagation(); milkKey(+b.dataset.k); });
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

  function playList(tracks, startAt, source) {
    const ok = tracks.filter(playable);
    if (!ok.length) return toast("Нет доступных треков");
    const start = Math.max(0, ok.indexOf(tracks[startAt]));
    S.queue = ok.slice();
    S.source = source || { kind: "list" };
    wa.setTracksToPlay(ok.map(toWebamp));
    if (start > 0) setTimeout(() => playIndex(start), 0);
  }
  function appendToQueue(tracks) {
    const ok = tracks.filter(playable);
    S.queue.push(...ok);
    wa.appendTracks(ok.map(toWebamp));
  }

  // какой трек Яндекса сейчас играет
  function currentYm() {
    const st = state();
    const id = st.playlist.currentTrack;
    if (id == null) return null;
    const url = st.tracks[id] && st.tracks[id].url;
    const m = url && url.match(/\/stream\/([^?]+)/);
    if (!m) return null;
    const ymId = decodeURIComponent(m[1]);
    return S.queue.find(t => String(t.id) === ymId) || { id: ymId };
  }

  let lastTrackKey = null, lastStatus = null;
  wa.onTrackDidChange(() => {
    const t = currentYm();
    const key = t ? String(t.id) : null;
    if (key === lastTrackKey) return;
    lastTrackKey = key;
    markPlaying();
    if (t && native && native.onTrack) {
      native.onTrack(JSON.stringify({ title: t.title ? titleOf(t) : "", artist: t.artists ? artistsOf(t) : "", cover: cover(t, "400x400") }));
    }
    if (S.source && S.source.kind === "wave" && t) {
      waveFeedback("trackStarted", { trackId: waveTrackId(t) });
      if (currentIndex() >= S.queue.length - 2) waveMore();
    }
  });
  wa.store.subscribe(() => {
    const st = wa.getMediaStatus();
    if (st !== lastStatus) {
      lastStatus = st;
      if (native && native.onState) native.onState(String(st));
    }
  });

  // команды из уведомления / наушников (вызывает Android)
  window.qwidamp = {
    cmd(c) {
      if (c === "play") wa.play();
      else if (c === "pause") wa.pause();
      else if (c === "toggle") (wa.getMediaStatus() === "PLAYING" ? wa.pause() : wa.play());
      else if (c === "next") wa.nextTrack();
      else if (c === "prev") wa.previousTrack();
      else if (c === "stop") wa.stop();
      else if (c === "like") { const t = currentYm(); if (t) toggleLike(t); }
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
      if (btn) btn.classList.toggle("on", !on);
      document.querySelectorAll(`.like[data-id="${CSS.escape(id)}"]`).forEach(b => b.classList.toggle("on", !on));
      toast(on ? "Убрано из «Мне нравится»" : "Добавлено в «Мне нравится» ♥");
    } catch (e) { toast(e.message); }
  }

  // ---------------------------------------------------------------- список
  function setHead(html) { head.innerHTML = html || ""; }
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
        `<button class="like${S.likes.has(String(t.id)) ? " on" : ""}" data-id="${esc(t.id)}" aria-label="Нравится">♥</button>`;
      row.onclick = e => {
        if (e.target.classList.contains("like")) { e.stopPropagation(); return toggleLike(t, e.target); }
        if (!playable(t)) return toast("Трек недоступен");
        playList(tracks, i, opts.source);
      };
      frag.appendChild(row);
    });
    if (!opts.append) list.innerHTML = "";
    list.appendChild(frag);
    markPlaying();
  }
  function markPlaying() {
    const t = currentYm();
    list.querySelectorAll(".row.playing").forEach(r => r.classList.remove("playing"));
    if (t) list.querySelectorAll(`.row[data-id="${CSS.escape(String(t.id))}"]`).forEach(r => r.classList.add("playing"));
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

  // ---------------------------------------------------------------- вкладки
  const tabs = {
    async wave() {
      setHead("");
      const moods = [["all", "Любое"], ["active", "Бодрое"], ["fun", "Весёлое"], ["calm", "Спокойное"], ["sad", "Грустное"]];
      list.innerHTML = `<div class="wave-start"><button class="wave-btn" id="wave-go">▶ Моя волна</button>
        <div class="wave-moods">${moods.map(([k, n]) => `<button data-m="${k}" class="${S.wave.mood === k ? "on" : ""}">${n}</button>`).join("")}</div>
        <p class="muted">Бесконечный поток под ваш вкус. Новые треки подгружаются сами.</p></div>`;
      $("#wave-go").onclick = waveStart;
      list.querySelectorAll(".wave-moods button").forEach(b => b.onclick = () => {
        S.wave.mood = b.dataset.m; localStorage.setItem("waveMood", b.dataset.m);
        list.querySelectorAll(".wave-moods button").forEach(x => x.classList.toggle("on", x === b));
        if (S.source && S.source.kind === "wave") waveStart();
      });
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
      list.innerHTML = "";
      const items = [{ title: "Мне нравится", trackCount: S.likes.size || "", _likes: true }, ...(pls || [])];
      items.forEach(p => {
        const row = document.createElement("div");
        row.className = "row";
        const c = p.cover && p.cover.uri ? "https://" + p.cover.uri.replace("%%", "100x100") : (p.cover && p.cover.itemsUri ? "https://" + p.cover.itemsUri[0].replace("%%", "100x100") : null);
        row.innerHTML = (c ? `<img loading="lazy" src="${esc(c)}" alt="">` : `<div class="ph"></div>`) +
          `<div class="meta"><div class="t">${esc(p.title)}</div><div class="a">${p.trackCount != null ? esc(p.trackCount) + " треков" : ""}</div></div><span class="d">›</span>`;
        row.onclick = () => p._likes ? switchTab("likes") : openPlaylist(p);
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
    async settings() {
      setHead("");
      let acc = null;
      try { acc = await api("account/status"); } catch (e) { }
      const a = acc && acc.account;
      list.innerHTML = `<div class="settings">
        <h3>АККАУНТ</h3>
        <p>${a ? esc(a.displayName || a.login || "") + (a.login ? " (" + esc(a.login) + ")" : "") : "—"}</p>
        <p>Плюс: ${acc && acc.plus && acc.plus.hasPlus ? "есть — полные треки" : "нет — Яндекс может отдавать только отрывки"}</p>
        <button class="btn" id="s-logout">Выйти</button>
        <h3>СКИН WINAMP</h3>
        <p>Подходят классические скины Winamp 2 (.wsz). Тысячи скинов — на skins.webamp.org: скачайте файл, затем выберите его здесь.</p>
        <button class="btn" id="s-skin">Загрузить скин…</button>
        <button class="btn" id="s-skin-reset">Стандартный</button>
        <button class="btn" id="s-museum">Открыть skins.webamp.org</button>
        <h3>ОКНА</h3>
        <button class="btn" id="s-eq">Эквалайзер вкл/выкл</button>
        <button class="btn" id="s-milk">Визуализация Milkdrop</button>
        <h3>О ПРОГРАММЕ</h3>
        <p>Qwidamp — неофициальный клиент Яндекс Музыки. Интерфейс — Webamp (captbaritone/webamp, MIT).
        Протокол API — по MarshalX/yandex-music-api и acherkashin/yandex-music-open-api. Не связан с Яндексом.</p>
      </div>`;
      $("#s-logout").onclick = async () => { await post("/api/logout"); location.reload(); };
      $("#s-skin").onclick = () => $("#skinfile").click();
      $("#s-skin-reset").onclick = async () => { await fetch("/api/skin", { method: "DELETE" }); location.reload(); };
      $("#s-museum").onclick = () => openExternal("https://skins.webamp.org/");
      $("#s-eq").onclick = () => { wa.store.dispatch({ type: "TOGGLE_WINDOW", windowId: "equalizer" }); setMode("player"); };
      $("#s-milk").onclick = () => setMode("viz");
    },
  };

  async function openPlaylist(p) {
    msg("Загрузка…");
    const owner = (p.owner && p.owner.uid) || p.uid || S.uid;
    const full = await api(`users/${owner}/playlists/${p.kind}`);
    let items = (full && full.tracks) || [];
    let tracks = unwrap(items).filter(t => t && t.title);
    if (tracks.length < items.length) tracks = await fetchTracks(items.map(x => x.id || (x.track && x.track.id)).filter(Boolean));
    renderTracks(tracks);
    headActions(p.title, tracks, `<button class="btn" id="h-back">‹</button>`);
    $("#h-back").onclick = () => switchTab("playlists");
  }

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

  async function switchTab(name) {
    S.tab = name;
    document.querySelectorAll("#tabs button").forEach(b => b.classList.toggle("on", b.dataset.tab === name));
    $("#searchbar").hidden = name !== "search";
    try { await tabs[name](); } catch (e) { msg("Ошибка: " + esc(e.message)); }
  }
  document.querySelectorAll("#tabs button").forEach(b => b.onclick = () => switchTab(b.dataset.tab));

  // ---------------------------------------------------------------- Моя волна
  const WAVE = "user:onyourwave";
  const waveTrackId = t => t.albums && t.albums[0] ? `${t.id}:${t.albums[0].id}` : String(t.id);
  async function waveFeedback(type, extra) {
    try {
      const q = S.wave.batchId ? "?batch-id=" + encodeURIComponent(S.wave.batchId) : "";
      await api(`rotor/station/${WAVE}/feedback${q}`, { json: Object.assign({ type, timestamp: new Date().toISOString(), from: "Qwidamp" }, extra || {}) });
    } catch (e) { /* не критично */ }
  }
  async function waveBatch(lastId) {
    const p = new URLSearchParams({ settings2: "true" });
    if (lastId) p.set("queue", lastId);
    const r = await api(`rotor/station/${WAVE}/tracks?` + p);
    S.wave.batchId = r && r.batchId;
    return unwrap(r && r.sequence);
  }
  async function waveStart() {
    try {
      toast("Запускаю «Мою волну»…");
      try {
        await api(`rotor/station/${WAVE}/settings3`, { json: { moodEnergy: S.wave.mood, diversity: "default", language: "any" } });
      } catch (e) { /* настройки не обязательны */ }
      const tracks = await waveBatch();
      if (!tracks.length) return toast("Волна не вернула треков");
      playList(tracks, 0, { kind: "wave" });
      waveFeedback("radioStarted", { from: "Qwidamp" });
      if (S.tab === "wave") { renderTracks(S.queue, { source: { kind: "wave" } }); headActions("Моя волна", S.queue); }
    } catch (e) { toast(e.message); }
  }
  async function waveMore() {
    if (S.wave.loading) return;
    S.wave.loading = true;
    try {
      const last = S.queue[S.queue.length - 1];
      const tracks = await waveBatch(last ? waveTrackId(last) : null);
      const have = new Set(S.queue.map(t => String(t.id)));
      appendToQueue(tracks.filter(t => !have.has(String(t.id))));
      if (S.tab === "wave") renderTracks(S.queue, { source: { kind: "wave" } });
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

  // ---------------------------------------------------------------- скины
  $("#skinfile").onchange = async e => {
    const f = e.target.files[0];
    if (!f) return;
    await fetch("/api/skin", { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
    wa.setSkinFromUrl("/skin.wsz?" + Date.now());
    wa.skinIsLoaded().then(() => setTimeout(() => installCyrillicFont().catch(() => { }), 300));
    toast("Скин установлен");
    e.target.value = "";
  };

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
  $("#tokenform").onsubmit = async e => {
    e.preventDefault();
    const r = await post("/api/login/token", { token: $("#token").value });
    if (r.ok) location.reload(); else $("#login-err").textContent = "Пустой токен";
  };

  // ---------------------------------------------------------------- старт
  async function boot() {
    try {
      const skin = await fetch("/skin.wsz", { method: "GET" });
      if (skin.ok) wa.setSkinFromUrl("/skin.wsz");
    } catch (e) { }
    await wa.renderInto($("#wa"));
    S.ready = true;
    installCyrillicFont().catch(() => { });
    layout();
    setMode("lib");

    const st = await fetch("/api/status").then(r => r.json()).catch(() => ({}));
    if (!st.loggedIn) { showLogin(); return; }
    try {
      const acc = await api("account/status");
      S.uid = acc && acc.account && acc.account.uid;
      S.plus = !!(acc && acc.plus && acc.plus.hasPlus);
      if (!S.uid) { showLogin(); return; }
      loadLikeIds().catch(() => { });
      if (!S.plus) toast("Без Яндекс Плюса доступны только отрывки треков", 4000);
    } catch (e) { msg("Нет связи с Яндекс Музыкой: " + esc(e.message)); return; }
    switchTab("wave");
  }
  boot();
})();

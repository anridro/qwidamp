# Проверка окна Windows на машине GitHub: настоящий Qwidamp.exe + настоящий Edge в обычном (не скрытом) окне.
# Заголовок Edge спрятан, окно двигается за заголовок Winamp, меняет размер уголком, разворачивается двойным
# щелчком, прячется в трей и возвращается; команды из меню у значка доходят до плеера. Снимки экрана — frame-*.png.
import ctypes, ctypes.wintypes as W, json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

u32 = ctypes.WinDLL("user32", use_last_error=True)
g32 = ctypes.WinDLL("gdi32")
u32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
try: u32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception: pass
HWND = W.HWND
EnumProc = ctypes.WINFUNCTYPE(W.BOOL, HWND, W.LPARAM)
u32.EnumWindows.argtypes = [EnumProc, W.LPARAM]
u32.EnumChildWindows.argtypes = [HWND, EnumProc, W.LPARAM]
u32.GetClassNameW.argtypes = [HWND, W.LPWSTR, ctypes.c_int]
u32.GetWindowTextW.argtypes = [HWND, W.LPWSTR, ctypes.c_int]
u32.IsWindowVisible.argtypes = [HWND]
u32.GetWindowRect.argtypes = [HWND, ctypes.POINTER(W.RECT)]
u32.GetWindowRgn.argtypes = [HWND, W.HRGN]
g32.CreateRectRgn.restype = W.HRGN

def cls(h):
    b = ctypes.create_unicode_buffer(64); u32.GetClassNameW(h, b, 64); return b.value
def title(h):
    b = ctypes.create_unicode_buffer(256); u32.GetWindowTextW(h, b, 256); return b.value
def rect(h):
    r = W.RECT(); u32.GetWindowRect(h, ctypes.byref(r)); return [r.left, r.top, r.right, r.bottom]

def qwindow(visible_only=True):
    found = []
    def cb(h, _):
        if cls(h) == "Chrome_WidgetWin_1" and "Qwidamp" in title(h) and (u32.IsWindowVisible(h) or not visible_only): found.append(h)
        return True
    u32.EnumWindows(EnumProc(cb), 0)
    return found[0] if found else None

def content(h):
    found = []
    def cb(c, _):
        if cls(c) == "Chrome_RenderWidgetHostHWND" and u32.IsWindowVisible(c):
            r = rect(c)
            if r[2] - r[0] > 50: found.append(r)
        return True
    u32.EnumChildWindows(h, EnumProc(cb), 0)
    return found[0] if found else None

def region(h):
    rgn = g32.CreateRectRgn(0, 0, 0, 0)
    t = u32.GetWindowRgn(h, rgn)
    rb = W.RECT(); g32.GetRgnBox(rgn, ctypes.byref(rb)); g32.DeleteObject(rgn)
    return t, [rb.left, rb.top, rb.right, rb.bottom]

def mouse(x, y, down=None):
    u32.SetCursorPos(int(x), int(y)); time.sleep(0.03)
    if down is True: u32.mouse_event(0x0002, 0, 0, 0, 0)
    if down is False: u32.mouse_event(0x0004, 0, 0, 0, 0)

def drag(x0, y0, dx, dy):
    mouse(x0, y0); mouse(x0, y0, True); time.sleep(0.25)
    for i in range(1, 21): mouse(x0 + dx * i / 20, y0 + dy * i / 20); time.sleep(0.02)
    time.sleep(0.2); mouse(x0 + dx, y0 + dy, False); time.sleep(0.6)

def shot(name):
    try:
        from PIL import ImageGrab
        ImageGrab.grab(all_screens=True).save(name)
    except Exception as e:
        print("снимок не удался:", e)

exe = sys.argv[1]
data = os.path.join(os.environ["LOCALAPPDATA"], "Qwidamp")
env = dict(os.environ, QWIDAMP_BROWSER_ARGS="--remote-debugging-port=9335", QWIDAMP_EDGE_WINDOW="1")  # проверяем окно Edge (запасной путь)
proc = subprocess.Popen([exe], env=env)
ok, results = True, []
def check(name, cond, info=""):
    global ok
    results.append(("OK " if cond else "ОШИБКА ") + name + (" — " + str(info) if info != "" else ""))
    print(results[-1]); ok = ok and bool(cond)

for _ in range(60):
    try: urllib.request.urlopen("http://127.0.0.1:9335/json/version", timeout=2); break
    except Exception: time.sleep(1)
with sync_playwright() as p:
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9335")
    pg = None
    for _ in range(30):
        pages = [x for c in b.contexts for x in c.pages if "127.0.0.1:38457" in x.url]
        if pages: pg = pages[0]; break
        time.sleep(1)
    pg.wait_for_timeout(5000)
    nat = lambda fn, arg="": pg.evaluate("([f,a]) => fetch('/api/native',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({fn:f,arg:a})}).then(r=>r.json())", [fn, arg])
    # на машине сборки нет входа в Яндекс — экран входа закрывает плеер; убираем его, как «Позже»
    pg.evaluate("(() => { const l = document.querySelector('#login'); if (l) l.hidden = true; const m = document.querySelector('#modal'); if (m) m.hidden = true; })()")
    pg.evaluate("window.__pd = 0; document.addEventListener('pointerdown', () => window.__pd++, true)")
    pg.evaluate("""window.__nat = []; const of = window.fetch; window.fetch = (u, o) => { if (String(u).includes('/api/native') && o && o.body) { const f = new URLSearchParams(o.body).get('fn'); if (!/ping|poll|state|track|liked|geom/.test(f)) window.__nat.push(f); } return of(u, o); };""")
    print("диагностика:", pg.evaluate("""(() => { const tb = document.querySelector('#main-window #title-bar'); const r = tb && tb.getBoundingClientRect();
      const el = r && document.elementFromPoint(r.left + 60, r.top + 6);
      return { frameless: document.body.classList.contains('frameless'), desktop: !!(window.QwidampNative && QwidampNative.desktop),
        windowDrag: typeof (window.QwidampNative || {}).windowDrag, tray: !!document.querySelector('#qw-tray'),
        under: el ? (el.id || el.className || el.tagName) + ' < ' + (el.parentElement ? (el.parentElement.id || el.parentElement.className) : '') : null }; })()"""))
    # окно без заголовка теперь включается в настройках — включаем, как это сделал бы пользователь
    pg.evaluate("fetch('/api/pref',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'k=nativeFrame&v=0'})")
    pg.reload(); pg.wait_for_timeout(4000)
    pg.evaluate("(() => { const l = document.querySelector('#login'); if (l) l.hidden = true; const m = document.querySelector('#modal'); if (m) m.hidden = true; })()")
    pg.evaluate("window.__pd = 0; document.addEventListener('pointerdown', () => window.__pd++, true)")
    h = None
    for _ in range(20):
        h = qwindow()
        if h: break
        time.sleep(0.5)
    check("окно найдено", h is not None, title(h) if h else "")
    time.sleep(1.5)
    wr, cr = rect(h), content(h)
    t, box = region(h)
    print("окно", wr, "страница", cr, "регион", t, box)
    check("заголовок Edge спрятан (форма окна = страница)", t in (2, 3) and cr and box[1] == cr[1] - wr[1], box)
    shot("frame-1-start.png")

    # перетаскивание за заголовок Winamp
    tb = pg.evaluate("(() => { const r = document.querySelector('#main-window #title-bar').getBoundingClientRect(); return [r.left + 60, r.top + 6, devicePixelRatio]; })()")
    x0, y0 = cr[0] + tb[0] * tb[2], cr[1] + tb[1] * tb[2]
    drag(x0, y0, 150, 90)
    pt = W.POINT(); u32.GetCursorPos(ctypes.byref(pt))
    print("курсор после перетаскивания:", pt.x, pt.y, "ожидали", int(x0 + 150), int(y0 + 90), "| нажатий дошло до страницы:", pg.evaluate("window.__pd"), "| передний план:", u32.GetForegroundWindow() == h, "|", nat("trayState").get("drag"))
    wr2 = rect(h)
    check("окно двигается за заголовок Winamp", abs((wr2[0] - wr[0]) - 150) < 25 and abs((wr2[1] - wr[1]) - 90) < 25, [wr2[0] - wr[0], wr2[1] - wr[1]])
    shot("frame-2-moved.png")

    # размер — уголком справа внизу
    cr = content(h)
    print("под уголком:", pg.evaluate("(([x,y]) => { const e = document.elementFromPoint(x, y); return e && (e.id || e.className); })([innerWidth - 12, innerHeight - 12])"))
    drag(cr[2] - 12, cr[3] - 12, 120, 70)
    print("уголок:", nat("trayState").get("drag"))
    wr3 = rect(h)
    check("размер меняется уголком", (wr3[2] - wr3[0]) - (wr2[2] - wr2[0]) > 80 and (wr3[3] - wr3[1]) - (wr2[3] - wr2[1]) > 40, [wr3[2] - wr3[0], wr3[3] - wr3[1]])
    time.sleep(0.8)
    t, box = region(h); cr = content(h)
    check("форма окна следует за размером", box[3] - box[1] == cr[3] - cr[1], [box, cr])

    # двойной щелчок по заголовку — развернуть и обратно
    cr = content(h); x0, y0 = cr[0] + tb[0] * tb[2], cr[1] + tb[1] * tb[2]
    mouse(x0, y0); u32.mouse_event(2, 0, 0, 0, 0); u32.mouse_event(4, 0, 0, 0, 0); time.sleep(0.05); u32.mouse_event(2, 0, 0, 0, 0); u32.mouse_event(4, 0, 0, 0, 0)
    time.sleep(1.2)
    cr = content(h)
    sw, sh = u32.GetSystemMetrics(0), u32.GetSystemMetrics(1)
    check("развернуть — страница на весь экран", cr[0] <= 1 and cr[1] <= 1 and cr[2] >= sw - 1, [cr, sw, sh])
    shot("frame-3-max.png")
    cr = content(h); mouse(cr[0] + 100, cr[1] + 8); u32.mouse_event(2, 0, 0, 0, 0); u32.mouse_event(4, 0, 0, 0, 0); time.sleep(0.05); u32.mouse_event(2, 0, 0, 0, 0); u32.mouse_event(4, 0, 0, 0, 0)
    time.sleep(1.2)
    check("вернуть прежний размер", (rect(h)[2] - rect(h)[0]) == (wr3[2] - wr3[0]), rect(h))

    # перетаскивание «нажатием в странице»: кнопку держит страница, курсор двигаем Windows — программа ведёт окно за курсором
    cr = content(h); wa0 = rect(h)
    mouse(cr[0] + tb[0] * tb[2], cr[1] + tb[1] * tb[2])
    pg.mouse.move(tb[0], tb[1]); pg.mouse.down(); time.sleep(0.4)
    for i in range(1, 21): mouse(cr[0] + tb[0] * tb[2] - 4 * i, cr[1] + tb[1] * tb[2] + 3 * i); time.sleep(0.03)
    time.sleep(0.3); pg.mouse.up(); time.sleep(0.5)
    wa1 = rect(h)
    check("окно двигается за заголовок (нажатие в странице)", abs((wa1[0] - wa0[0]) + 80) < 15 and abs((wa1[1] - wa0[1]) - 60) < 15, [wa1[0] - wa0[0], wa1[1] - wa0[1], nat("trayState").get("drag")])
    cr = content(h); wb0 = rect(h)
    g = pg.evaluate("(() => { const r = document.querySelector('.qw-grip-rb').getBoundingClientRect(); return [r.left + 7, r.top + 7]; })()")
    mouse(cr[0] + g[0] * tb[2], cr[1] + g[1] * tb[2])
    pg.mouse.move(g[0], g[1]); pg.mouse.down(); time.sleep(0.4)
    for i in range(1, 21): mouse(cr[0] + g[0] * tb[2] + 5 * i, cr[1] + g[1] * tb[2] + 3 * i); time.sleep(0.03)
    time.sleep(0.3); pg.mouse.up(); time.sleep(0.8)
    wb1 = rect(h)
    check("размер уголком (нажатие в странице)", abs(((wb1[2] - wb1[0]) - (wb0[2] - wb0[0])) - 100) < 15 and abs(((wb1[3] - wb1[1]) - (wb0[3] - wb0[1])) - 60) < 15, [wb1[2] - wb1[0] - (wb0[2] - wb0[0]), wb1[3] - wb1[1] - (wb0[3] - wb0[1])])
    wr3 = rect(h)

    # то же — щелчками внутри страницы (не зависят от того, доходит ли «мышь Windows» на машине сборки)
    tbx = pg.evaluate("(() => { const r = document.querySelector('#main-window #title-bar').getBoundingClientRect(); return [r.left + 60, r.top + 6]; })()")
    pg.mouse.dblclick(tbx[0], tbx[1]); time.sleep(1.5)
    cr = content(h)
    check("развернуть (двойной щелчок в странице)", cr[0] <= 1 and cr[1] <= 1 and cr[2] >= sw - 1, [cr, pg.evaluate("window.__nat")])
    pg.mouse.dblclick(tbx[0], tbx[1]); time.sleep(1.5)
    check("вернуть (двойной щелчок в странице)", (rect(h)[2] - rect(h)[0]) == (wr3[2] - wr3[0]), rect(h))

    # трей: спрятать и показать; музыка играет дальше; команды из меню у значка
    pg.evaluate("""(() => {
      const sr = 8000, n = sr * 30, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
      const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 10) * 3000, true);
      const u = URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
      webamp.setTracksToPlay([{ url: u, duration: 30, metaData: { title: 'Тест трея', artist: 'Qwidamp' } }]);
    })()""")
    pg.wait_for_timeout(2500)
    check("играет", pg.evaluate("webamp.getMediaStatus()") == "PLAYING")
    nat("hide"); time.sleep(1.5)
    check("спрятано в трей", qwindow() is None and nat("trayState").get("hidden") is True, nat("trayState"))
    shot("frame-4-tray.png")
    t0 = pg.evaluate("webamp.store.getState().media.timeElapsed"); time.sleep(2); t1 = pg.evaluate("webamp.store.getState().media.timeElapsed")
    check("в трее музыка играет дальше", t1 - t0 > 1.2, [t0, t1])
    st = nat("trayState")
    check("в меню значка — название трека", "Тест трея" in st.get("track", "") and st.get("state") == "PLAYING", st)
    nat("trayCmd", "toggle"); time.sleep(1.8)
    check("«Пауза» из меню значка", pg.evaluate("webamp.getMediaStatus()") == "PAUSED")
    nat("trayCmd", "toggle"); time.sleep(1.8)
    check("«Играть» из меню значка", pg.evaluate("webamp.getMediaStatus()") == "PLAYING")
    nat("show"); time.sleep(1.5)
    h2 = qwindow()
    check("окно вернулось из трея", h2 is not None and nat("trayState").get("hidden") is False)
    # кнопка «_» Winamp при включённом «Сворачивать в трей» — тоже в трей
    mn = pg.evaluate("(() => { const r = document.querySelector('#main-window #minimize').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")
    pg.mouse.click(mn[0], mn[1]); time.sleep(1.5)
    check("кнопка «_» убирает в трей (щелчок в странице)", qwindow() is None, nat("trayState"))
    nat("show"); time.sleep(1)
    tr = pg.evaluate("(() => { const r = document.querySelector('#qw-tray').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")
    pg.mouse.click(tr[0], tr[1]); time.sleep(1.5)
    check("кнопка ▾ убирает в трей (щелчок в странице)", qwindow() is None, nat("trayState"))
    nat("show"); time.sleep(1)
    # вторая копия программы не открывает второе окно, а показывает первое
    nat("hide"); time.sleep(1)
    subprocess.Popen([exe], env=env).wait(timeout=30); time.sleep(2)
    wins = []
    def cb(hh, _):
        if cls(hh) == "Chrome_WidgetWin_1" and "Qwidamp" in title(hh) and u32.IsWindowVisible(hh): wins.append(hh)
        return True
    u32.EnumWindows(EnumProc(cb), 0)
    check("повторный запуск показывает то же окно", len(wins) == 1, len(wins))
    shot("frame-5-end.png")
    # как при обновлении: программа завершилась, а окно Edge осталось и играет — новая копия не должна открыть второе окно
    nat("show"); time.sleep(1)
    proc.kill(); proc.wait(timeout=20); time.sleep(2)
    left = qwindow()
    print("после завершения программы окно осталось:", left is not None)
    proc = subprocess.Popen([exe], env=env); time.sleep(12)
    wins = []
    u32.EnumWindows(EnumProc(cb), 0)
    check("после перезапуска — одно окно, без двойного плеера", len(wins) == 1, len(wins))
    try:
        b2 = p.chromium.connect_over_cdp("http://127.0.0.1:9335")
        pg = [x for c in b2.contexts for x in c.pages if "127.0.0.1:38457" in x.url][0]
    except Exception as e:
        print("новое окно:", e)
    print("журнал:", json.dumps(pg.evaluate("fetch('/api/diag/info').then(r=>r.json()).then(d=>d.lines)"), ensure_ascii=False)[:1500])
    try: pg.evaluate("QwidampNative.exitApp()")
    except Exception: pass
time.sleep(3)
if proc.poll() is None: proc.kill()
print("\n".join(results))
sys.exit(0 if ok else 1)

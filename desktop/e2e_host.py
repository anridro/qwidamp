# Проверка своего окна Qwidamp (QwidampWindow.exe, WebView2) на машине GitHub, с настоящей мышью Windows:
# окно без заголовка, двигается за заголовок Winamp, размер — за край, двойной щелчок — развернуть, трей,
# кнопки трея, повторный запуск и «осиротевшее» окно после обновления.
import ctypes, ctypes.wintypes as W, json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

u32 = ctypes.WinDLL("user32", use_last_error=True)
try: u32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
except Exception: pass
HWND = W.HWND
EnumProc = ctypes.WINFUNCTYPE(W.BOOL, HWND, W.LPARAM)
u32.EnumWindows.argtypes = [EnumProc, W.LPARAM]
u32.GetClassNameW.argtypes = [HWND, W.LPWSTR, ctypes.c_int]
u32.GetWindowTextW.argtypes = [HWND, W.LPWSTR, ctypes.c_int]
u32.IsWindowVisible.argtypes = [HWND]
u32.GetWindowRect.argtypes = [HWND, ctypes.POINTER(W.RECT)]
u32.GetWindowLongW.argtypes = [HWND, ctypes.c_int]

def cls(h):
    b = ctypes.create_unicode_buffer(128); u32.GetClassNameW(h, b, 128); return b.value
def title(h):
    b = ctypes.create_unicode_buffer(256); u32.GetWindowTextW(h, b, 256); return b.value
def rect(h):
    r = W.RECT(); u32.GetWindowRect(h, ctypes.byref(r)); return [r.left, r.top, r.right, r.bottom]
def windows():
    found = []
    def cb(h, _):
        if cls(h).startswith("WindowsForms10.Window") and "Qwidamp" in title(h) and u32.IsWindowVisible(h): found.append(h)
        return True
    u32.EnumWindows(EnumProc(cb), 0)
    return found
def qwindow():
    w = windows(); return w[0] if w else None

def mouse(x, y, down=None):
    u32.SetCursorPos(int(x), int(y)); time.sleep(0.03)
    if down is True: u32.mouse_event(0x0002, 0, 0, 0, 0)
    if down is False: u32.mouse_event(0x0004, 0, 0, 0, 0)
def drag(x0, y0, dx, dy):
    mouse(x0, y0); mouse(x0, y0, True); time.sleep(0.3)
    for i in range(1, 21): mouse(x0 + dx * i / 20, y0 + dy * i / 20); time.sleep(0.03)
    time.sleep(0.2); mouse(x0 + dx, y0 + dy, False); time.sleep(0.8)
def dblclick(x, y):
    mouse(x, y); u32.mouse_event(2, 0, 0, 0, 0); u32.mouse_event(4, 0, 0, 0, 0); time.sleep(0.05); u32.mouse_event(2, 0, 0, 0, 0); u32.mouse_event(4, 0, 0, 0, 0); time.sleep(1.2)
def shot(name):
    try:
        from PIL import ImageGrab
        ImageGrab.grab(all_screens=True).save(name)
    except Exception as e:
        print("снимок не удался:", e)

exe = sys.argv[1]
env = dict(os.environ, QWIDAMP_BROWSER_ARGS="--remote-debugging-port=9336")
proc = subprocess.Popen([exe], env=env)
ok, results = True, []
def check(name, cond, info=""):
    global ok
    results.append(("OK " if cond else "ОШИБКА ") + name + (" — " + str(info) if info != "" else ""))
    print(results[-1]); ok = ok and bool(cond)

up = False
for _ in range(60):
    try: urllib.request.urlopen("http://127.0.0.1:9336/json/version", timeout=2); up = True; break
    except Exception: time.sleep(1)
check("своё окно запустилось (WebView2)", up)
if not up:
    print("\n".join(results)); proc.kill(); sys.exit(1)

with sync_playwright() as p:
    # подключаемся, когда страница плеера уже открылась (иначе отладчик может задержать первую загрузку)
    for _ in range(90):
        try:
            if "127.0.0.1:38457" in urllib.request.urlopen("http://127.0.0.1:9336/json/list", timeout=2).read().decode("utf-8"): break
        except Exception: pass
        time.sleep(1)
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9336")
    pg = None
    for _ in range(30):
        pages = [x for c in b.contexts for x in c.pages if "127.0.0.1:38457" in x.url]
        if pages: pg = pages[0]; break
        time.sleep(1)
    pg.wait_for_timeout(5000)
    pg.evaluate("(() => { const l = document.querySelector('#login'); if (l) l.hidden = true; const m = document.querySelector('#modal'); if (m) m.hidden = true; })()")
    nat = lambda fn, arg="": pg.evaluate("([f,a]) => fetch('/api/native',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({fn:f,arg:a})}).then(r=>r.json())", [fn, arg])
    print("страница:", pg.evaluate("({host: !!(window.QwidampNative && QwidampNative.hostWindow), frameless: document.body.classList.contains('frameless'), hostwin: document.body.classList.contains('hostwin')})"))
    h = qwindow()
    check("окно найдено", h is not None, title(h) if h else [cls(x) for x in []])
    style = u32.GetWindowLongW(h, -16) & 0xFFFFFFFF
    check("нет заголовка Windows", (style & 0x00C00000) != 0x00C00000, hex(style))
    shot("host-1-start.png")
    wr = rect(h)
    dpr = pg.evaluate("devicePixelRatio")
    tb = pg.evaluate("(() => { const r = document.querySelector('#main-window #title-bar').getBoundingClientRect(); return [r.left + 70, r.top + 6]; })()")
    # страница начинается внутри рамки окна: левый верх страницы = левый верх окна + рамка
    off = pg.evaluate("[(screenX - window.screenLeft) || 0]")
    border = 5 * dpr
    tx, ty = wr[0] + border + tb[0] * dpr, wr[1] + border + tb[1] * dpr
    drag(tx, ty, 160, 90)
    wr2 = rect(h)
    check("окно двигается за заголовок Winamp", abs((wr2[0] - wr[0]) - 160) < 20 and abs((wr2[1] - wr[1]) - 90) < 20, [wr2[0] - wr[0], wr2[1] - wr[1]])
    # размер — за правый край рамки (низ окна на машине сборки уходит за экран 1024×768, поэтому край, а не угол)
    sh = u32.GetSystemMetrics(1)
    ey = (wr2[1] + min(wr2[3], sh)) // 2
    drag(wr2[2] - 2, ey, 110, 0)
    wr3 = rect(h)
    check("размер меняется за край", (wr3[2] - wr3[0]) - (wr2[2] - wr2[0]) > 70, [wr3[2] - wr3[0], wr3[3] - wr3[1]])
    # и за нижний правый угол, если он на экране: сначала поднимаем окно и уменьшаем по высоте
    nat("trayState")
    drag(wr3[0] + border + tb[0] * dpr, wr3[1] + border + tb[1] * dpr, 0, -(wr3[1] - 20))
    wr3 = rect(h)
    time.sleep(1)
    if wr3[3] < sh - 5:
        drag(wr3[2] - 3, wr3[3] - 3, 60, 40)
        wr5 = rect(h)
        check("размер меняется за угол", (wr5[2] - wr5[0]) - (wr3[2] - wr3[0]) > 30, [wr5[2] - wr5[0], wr5[3] - wr5[1]])
        wr3 = wr5
    else:
        print("угол окна за краем экрана — проверен только край")
    # двойной щелчок по заголовку Winamp — развернуть и вернуть
    dblclick(wr3[0] + border + tb[0] * dpr, wr3[1] + border + tb[1] * dpr)
    wm = rect(h); sw = u32.GetSystemMetrics(0)
    check("развернуть двойным щелчком", wm[0] <= 1 and wm[2] >= sw - 1, wm)
    shot("host-2-max.png")
    dblclick(wm[0] + tb[0] * dpr, wm[1] + tb[1] * dpr)
    wr4 = rect(h)
    check("вернуть двойным щелчком", (wr4[2] - wr4[0]) == (wr3[2] - wr3[0]), wr4)
    shot("host-3-back.png")

    # трей
    pg.evaluate("""(() => {
      const sr = 8000, n = sr * 30, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
      const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i / 10) * 3000, true);
      webamp.setTracksToPlay([{ url: URL.createObjectURL(new Blob([b], { type: 'audio/wav' })), duration: 30, metaData: { title: 'Тест трея', artist: 'Qwidamp' } }]);
    })()""")
    pg.wait_for_timeout(2500)
    check("играет", pg.evaluate("webamp.getMediaStatus()") == "PLAYING")
    nat("hide"); time.sleep(1.5)
    check("спрятано в трей", qwindow() is None and nat("trayState").get("hidden") is True, nat("trayState"))
    shot("host-4-tray.png")
    t0 = pg.evaluate("webamp.store.getState().media.timeElapsed"); time.sleep(2); t1 = pg.evaluate("webamp.store.getState().media.timeElapsed")
    check("в трее музыка играет дальше", t1 - t0 > 1.2, [t0, t1])
    nat("trayCmd", "toggle"); time.sleep(1.8)
    check("«Пауза» из трея", pg.evaluate("webamp.getMediaStatus()") == "PAUSED")
    nat("trayCmd", "toggle"); time.sleep(1.8)
    check("«Играть» из трея", pg.evaluate("webamp.getMediaStatus()") == "PLAYING")
    nat("show"); time.sleep(1.5)
    check("окно вернулось из трея", qwindow() is not None)
    mn = pg.evaluate("(() => { const r = document.querySelector('#main-window #minimize').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")
    pg.mouse.click(mn[0], mn[1]); time.sleep(1.5)
    check("«_» убирает в трей", qwindow() is None, nat("trayState"))
    nat("show"); time.sleep(1)
    tr = pg.evaluate("(() => { const e = document.querySelector('#qw-tray'); if (!e) return null; const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()")
    if tr: pg.mouse.click(tr[0], tr[1]); time.sleep(1.5)
    check("▾ убирает в трей", tr is not None and qwindow() is None, nat("trayState"))
    nat("show"); time.sleep(1)
    subprocess.Popen([exe], env=env).wait(timeout=30); time.sleep(2)
    check("повторный запуск — то же окно", len(windows()) == 1, len(windows()))
    print("журнал:", json.dumps(pg.evaluate("fetch('/api/diag/info').then(r=>r.json()).then(d=>d.lines)"), ensure_ascii=False)[:1500])
    print("самодиагностика:", [l for l in pg.evaluate("fetch('/api/diag/selftest?part=head').then(r=>r.text())").split("\n") if l.startswith("Окно")])
    shot("host-5-end.png")
    # как при обновлении: программа завершилась, окно осталось — новая копия не должна открыть второе
    proc.kill(); proc.wait(timeout=20); time.sleep(2)
    print("после завершения программы окно осталось:", qwindow() is not None)
    proc = subprocess.Popen([exe], env=env); time.sleep(15)
    check("после перезапуска — одно окно", len(windows()) == 1, len(windows()))
    try:
        nat2 = urllib.request.urlopen("http://127.0.0.1:9336/json/version", timeout=3)
    except Exception: pass
    proc.kill()
time.sleep(2)
subprocess.run(["taskkill", "/F", "/IM", "QwidampWindow.exe"], capture_output=True)
print("\n".join(results))
sys.exit(0 if ok else 1)

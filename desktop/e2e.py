# Сквозная проверка программы для Windows на машине GitHub: настоящий Qwidamp.exe + настоящий Edge.
# Играет три коротких трека Jamendo подряд (в реальном времени) и проверяет, что каждый следующий начинается сам.
import json, os, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

exe = sys.argv[1]
data = os.path.join(os.environ["LOCALAPPDATA"], "Qwidamp")
env = dict(os.environ, QWIDAMP_BROWSER_ARGS="--remote-debugging-port=9333 --headless=new --mute-audio")
proc = subprocess.Popen([exe], env=env)
url_file = os.path.join(data, "url.txt")
for _ in range(60):
    if os.path.exists(url_file): break
    time.sleep(1)
url = open(url_file, encoding="utf-8").read().strip()
print("Qwidamp:", url.split("?")[0])
for _ in range(60):
    try:
        urllib.request.urlopen("http://127.0.0.1:9333/json/version", timeout=2); break
    except Exception: time.sleep(1)

ok = True
with sync_playwright() as p:
    # подключаемся, когда страница плеера уже открылась (иначе отладчик может задержать первую загрузку)
    for _ in range(90):
        try:
            if "127.0.0.1:38457" in urllib.request.urlopen("http://127.0.0.1:9333/json/list", timeout=2).read().decode("utf-8"): break
        except Exception: pass
        time.sleep(1)
    b = p.chromium.connect_over_cdp("http://127.0.0.1:9333")
    pg = None
    for _ in range(90):  # своё окно (WebView2) иногда поднимается дольше окна Edge
        pages = [x for c in b.contexts for x in c.pages if "127.0.0.1:38457" in x.url]
        if pages: pg = pages[0]; break
        time.sleep(1)
    if pg is None:
        print("страницы:", [x.url for c in b.contexts for x in c.pages], "| адрес программы:", url)
        try:
            import http.cookiejar
            cj = http.cookiejar.CookieJar(); op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
            op.open(url, timeout=5).read()
            print("журнал программы:", op.open(url.split("?")[0] + "api/diag/info", timeout=5).read().decode("utf-8")[:3000])
            print("окно:", [l for l in op.open(url.split("?")[0] + "api/diag/selftest?part=head", timeout=15).read().decode("utf-8").split("\n") if l.startswith(("Окно", "Браузер"))])
        except Exception as e: print("журнал недоступен:", e)
        print(subprocess.run(["tasklist", "/FI", "IMAGENAME eq QwidampWindow.exe"], capture_output=True, text=True).stdout)
        print(subprocess.run(["tasklist", "/FI", "IMAGENAME eq msedgewebview2.exe"], capture_output=True, text=True).stdout[:600])
        print("::error::Страница плеера не открылась за 90 с"); sys.exit(1)
    errs = []
    pg.on("console", lambda m: errs.append(m.type + ": " + m.text) if m.type in ("error",) else None)
    pg.wait_for_timeout(5000)
    print("desktop:", pg.evaluate("!!(window.QwidampNative && QwidampNative.desktop)"))
    # Jamendo — чужой сервис и иногда лежит (Cloudflare 522): пробуем несколько раз, а при долгом сбое
    # не валим сборку — проверка воспроизведения пропускается с предупреждением
    tracks = []
    for attempt in range(6):
        r = pg.evaluate("""fetch('/api/jamendo/tracks?order=popularity_month&limit=3&audioformat=mp32&durationbetween=35_75').then(r=>r.text())""")
        try: tracks = json.loads(r).get("results", [])
        except Exception: print(f"Jamendo не отвечает (попытка {attempt + 1}): {r[:80]!r}")
        if len(tracks) >= 3: break
        time.sleep(20)
    print("Jamendo:", [(t["name"], t["duration"]) for t in tracks])
    if len(tracks) < 3: print("::warning::Jamendo недоступен — сквозная проверка воспроизведения пропущена")
    else:
        pg.evaluate("ts => webamp.setTracksToPlay(ts.map(t => ({url: '/ext?u=' + encodeURIComponent(t.audio), duration: +t.duration, metaData: {title: t.name, artist: t.artist_name, album: 'Jamendo'}})))", tracks)
        st = "(()=>{const s=webamp.store.getState();return [s.playlist.trackOrder.indexOf(s.playlist.currentTrack), webamp.getMediaStatus(), Math.round(s.media.timeElapsed)]})()"
        seen = set(); t0 = time.time(); last = None
        while time.time() - t0 < sum(int(t["duration"]) for t in tracks) + 60:
            cur = pg.evaluate(st)
            if cur != last and (last is None or cur[0] != last[0] or cur[1] != last[1]): print(f"{int(time.time()-t0):4d} с: трек {cur[0]+1}, {cur[1]}, {cur[2]} с")
            last = cur
            if cur[1] == "PLAYING" and cur[2] >= 2: seen.add(cur[0])
            if len(seen) == 3: break
            time.sleep(2)
        print("сыграли треки:", sorted(i + 1 for i in seen))
        if len(seen) < 3: print("::error::Следующий трек не запустился сам"); ok = False
    print("журнал:", json.dumps(pg.evaluate("fetch('/api/diag/info').then(r=>r.json()).then(d=>d.lines)"), ensure_ascii=False)[:2000])
    print("ошибки страницы:", errs[:10])
    pg.screenshot(path="e2e.png")
    try: pg.evaluate("QwidampNative.exitApp()")
    except Exception: pass
time.sleep(3)
if proc.poll() is None: proc.kill()
sys.exit(0 if ok else 1)

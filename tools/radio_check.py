#!/usr/bin/env python3
"""Проверка радиостанций: играет ли поток (запускается в GitHub Actions — workflow «Проверка радио»).

python3 tools/radio_check.py [группа] [--extra файл.m3u]
Для каждой станции группы открывает поток и ждёт звук (до 12 с). Пишет отчёт в Markdown:
что играет, что не отвечает и почему. Ничего не меняет в каталоге.
"""
import concurrent.futures as cf
import re
import ssl
import sys
import urllib.request

M3U = "app/src/main/assets/web/stations.m3u"
UA = "Qwidamp radio check"


def parse(path, group=None):
    out, name, grp = [], None, None
    for line in open(path, encoding="utf-8"):
        line = line.strip()
        if line.startswith("#EXTINF"):
            m = re.search(r'group-title="([^"]*)"', line)
            grp = m.group(1) if m else ""
            name = line.split(",", 1)[1] if "," in line else "?"
        elif line and not line.startswith("#") and name:
            if group is None or grp == group:
                out.append((grp, name, line))
            name = None
    return out


def check(url):
    ctx = ssl.create_default_context()
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Icy-MetaData": "0"})
        with urllib.request.urlopen(req, timeout=12, context=ctx) as r:
            ct = (r.headers.get("Content-Type") or "").lower()
            data = r.read(32768)
            if not data:
                return "нет данных", ct
            if "mpegurl" in ct or data[:7] == b"#EXTM3U":
                return "ok (HLS)" if b"#EXT" in data else "плейлист без потока", ct
            if "html" in ct or data[:15].lower().startswith((b"<!doctype", b"<html")):
                return "страница вместо потока", ct
            return ("ok" if len(data) >= 8192 else "мало данных"), ct
    except urllib.error.HTTPError as e:
        return "HTTP %d" % e.code, ""
    except Exception as e:  # noqa: BLE001 — нам важна причина текстом
        return type(e).__name__ + ": " + str(e)[:80], ""


def main():
    args = sys.argv[1:]
    extra = None
    if "--extra" in args:
        i = args.index("--extra"); extra = args[i + 1]; del args[i:i + 2]
    group = args[0] if args and args[0] else None
    items = parse(M3U, group) + (parse(extra) if extra else [])
    with cf.ThreadPoolExecutor(24) as ex:
        res = list(ex.map(lambda it: (it, check(it[2])), items))
    bad = [(it, r) for it, r in res if not r[0].startswith("ok")]
    print("## Проверка радио: %s\n" % (group or "все группы") + (" + " + extra if extra else ""))
    print("Играют: **%d** из %d, не играют: **%d**\n" % (len(res) - len(bad), len(res), len(bad)))
    if bad:
        print("| Группа | Станция | Причина | Адрес |\n|---|---|---|---|")
        for (g, n, u), (why, _) in bad:
            print("| %s | %s | %s | %s |" % (g, n, why.replace("|", "/"), u))
    ok_extra = [(it, r) for it, r in res if extra and r[0].startswith("ok") and it[0] not in ("",) and it in parse(extra)]
    if ok_extra:
        print("\n### Дополнительные (играют)\n")
        for (g, n, u), (why, ct) in ok_extra:
            print("- %s — %s (%s)" % (n, u, ct or "?"))


if __name__ == "__main__":
    main()

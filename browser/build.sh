#!/usr/bin/env bash
# Сборка расширений Qwidamp для Chrome и Firefox из общего интерфейса (app/src/main/assets/web).
# Использование: browser/build.sh <версия> [папка вывода]   → <папка>/chrome, <папка>/firefox
set -euo pipefail
VER="${1:?версия}"
OUT="${2:-browser/dist}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WEB="$ROOT/app/src/main/assets/web"
TOOLS="$ROOT/browser/.tools"
mkdir -p "$TOOLS"
if [ ! -f "$TOOLS/node_modules/hls.js/dist/hls.light.min.js" ] || [ ! -x "$TOOLS/node_modules/.bin/esbuild" ]; then
  (cd "$TOOLS" && echo '{"name":"qwidamp-build","private":true}' > package.json && npm install --no-audit --no-fund esbuild@0.28.2 hls.js@1.7.5 >/dev/null)
fi
rm -rf "$OUT"
for B in chrome firefox; do
  D="$OUT/$B"
  mkdir -p "$D"
  # интерфейс
  cp "$WEB/app.js" "$WEB/app.css" "$WEB/stations.m3u" "$WEB/WEBAMP-LICENSE.txt" "$D/"
  # Webamp — обычным скриптом (в «песочнице» расширения модули не грузятся)
  "$TOOLS/node_modules/.bin/esbuild" "$WEB/webamp.mjs" --format=iife --global-name=QwidampWebamp --log-level=warning --outfile="$D/webamp.js"
  cp "$TOOLS/node_modules/hls.js/dist/hls.light.min.js" "$D/hls.js"
  # app.html: вместо встроенного скрипта — внешние файлы (встроенные скрипты в расширениях запрещены)
  python3 - "$WEB/index.html" "$D/app.html" <<'PY'
import re, sys
s = open(sys.argv[1], encoding="utf-8").read()
s, n = re.subn(r'<script type="module">.*?</script>', '<script src="hls.js"></script>\n<script src="webamp.js"></script>\n<script src="app-boot.js"></script>', s, flags=re.S)
assert n == 1, "не нашёл встроенный скрипт в index.html"
open(sys.argv[2], "w", encoding="utf-8").write(s)
PY
  cp "$ROOT/browser/common/"*.js "$ROOT/browser/common/player.html" "$ROOT/browser/common/options.html" "$D/"
  sed -i "s/__QWIDAMP_VERSION__/$VER/" "$D/backend.js"
  for S in 16 32 48 128; do cp "$ROOT/browser/icons/icon$S.png" "$D/"; done
  # браузеры принимают в manifest.json только цифры: бета 1.11.0-beta.3 → 1.11.0.3 (полная версия — в backend.js)
  MVER="$VER"
  case "$VER" in *-*) MVER="${VER%%-*}.$(echo "${VER#*-}" | tr -cd '0-9')";; esac
  sed "s/__VERSION__/$MVER/" "$ROOT/browser/$B/manifest.json" > "$D/manifest.json"
done
echo "Готово: $OUT/chrome, $OUT/firefox"

#!/bin/sh
# Откуда взят app/src/main/assets/web/webamp.mjs (для проверки и для F-Droid):
# это файл built/webamp.butterchurn-bundle.min.mjs из npm-пакета webamp@2.3.1 (MIT, github.com/captbaritone/webamp)
# с четырьмя заменами текста: название окна, пункт меню и две ссылки «О программе».
# Запуск: sh tools/webamp.sh  — скачает пакет, применит замены и сравнит с файлом в репозитории.
set -eu
VER=2.3.1
OUT=${1:-app/src/main/assets/web/webamp.mjs}
TMP=$(mktemp -d)
curl -fsSL "https://registry.npmjs.org/webamp/-/webamp-$VER.tgz" -o "$TMP/webamp.tgz"
tar -xzf "$TMP/webamp.tgz" -C "$TMP"
sed -e 's|const t="Winamp 2.91";|const t="Qwidamp";|' \
    -e 's|label:"Webamp..."}|label:"Qwidamp..."}|' \
    -e 's|href:"https://webamp.org/about",title:"About"}|href:"https://github.com/anridro/qwidamp",title:"Qwidamp на GitHub"}|' \
    -e 's|href:"https://webamp.org/about",|href:"https://github.com/anridro/qwidamp",|' \
    "$TMP/package/built/webamp.butterchurn-bundle.min.mjs" > "$TMP/webamp.mjs"
if [ -f "$OUT" ] && cmp -s "$TMP/webamp.mjs" "$OUT"; then echo "webamp.mjs совпадает с webamp@$VER + замены"; else cp "$TMP/webamp.mjs" "$OUT"; echo "записан $OUT"; fi
rm -rf "$TMP"

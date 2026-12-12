# Qwidamp в F-Droid

Файлы для заявки в каталог [F-Droid](https://f-droid.org):

- `ru.anridro.qwidamp.yml` — описание сборки для репозитория [fdroiddata](https://gitlab.com/fdroid/fdroiddata) (кладётся в `metadata/ru.anridro.qwidamp.yml`).
- Описание, значок и скриншоты F-Droid берёт из папки `fastlane/metadata/android` этого репозитория.

Как устроена сборка для F-Droid:

- вариант `fdroid` (`gradle assembleFdroidRelease`) — без самообновления и без разрешения `REQUEST_INSTALL_PACKAGES`, обновления ставит F-Droid;
- код версии считается из файла `VERSION`: `1.17.0` → `1170099`, `1.17.0-beta.2` → `1170002`;
- `app/src/main/assets/web/webamp.mjs` — это `webamp@2.3.1` (MIT) из npm с четырьмя заменами текста; проверить или собрать заново: `sh tools/webamp.sh`;
- зависимости — только из Maven Central и Google Maven (`org.codelibs:jcifs` для SMB).

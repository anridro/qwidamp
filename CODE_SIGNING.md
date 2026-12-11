# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

*(Pending: Qwidamp has applied to the SignPath Foundation open-source program. Until the application is approved, Windows downloads are not signed.)*

## What is signed

Only Windows files of **stable** releases, built from this repository:

- `Qwidamp-<version>-windows-setup.exe` — the installer
- `Qwidamp.exe` inside `Qwidamp-<version>-windows-portable.zip`

Beta versions (`1.11.0-beta.N`, marked *Pre-release* on GitHub) are not signed.
The Android APK and the browser extensions are not covered by this policy.

## How a signed release is made

1. All files are built by GitHub Actions on GitHub-hosted runners from the public
   [`anridro/qwidamp`](https://github.com/anridro/qwidamp) repository, `main` branch
   (workflow [`.github/workflows/build.yml`](.github/workflows/build.yml)). Nothing is built or signed on a personal computer.
2. The workflow submits the unsigned files to SignPath.io.
3. A release approver checks the signing request and approves it manually. Every release is approved separately.
4. The signed files are attached to the GitHub release.

## Team roles

| Role | Members |
|---|---|
| Committers and reviewers | [anridro](https://github.com/anridro) — the only person with [write access](https://github.com/anridro/qwidamp) to the repository |
| Approvers | [anridro](https://github.com/anridro) |

Changes from other people are accepted only as pull requests reviewed by a reviewer.
All team members use multi-factor authentication for GitHub and SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it.

In detail, Qwidamp connects only to:

- **Yandex Music** (`*.yandex.net`, `*.yandex.ru`) — sign-in and music the user chose to play. Yandex's own [privacy policy](https://yandex.ru/legal/confidential/) applies.
- **GitHub** (`api.github.com`, `github.com`) — checking for and downloading updates. Can be turned off: ⚙ → Обновления → «Проверять обновления автоматически».
- **Radio stations and Jamendo** — only when the user opens the radio or Jamendo tab and plays something.
- **The user's own network folder (NAS)** — only if the user adds it.

The self-diagnostic report is sent nowhere automatically. It is copied to the clipboard and opened on GitHub only when the user presses «Отправить на GitHub»; it contains no tokens, passwords or track names.

## Uninstalling

Windows: Settings → Apps → Qwidamp → Uninstall (or Start → Qwidamp → Uninstall). Settings are stored in `%LOCALAPPDATA%\Qwidamp` and can be deleted after uninstalling.

## Third-party components

Signed packages also contain open-source components by other authors, unchanged and unsigned:
[Webamp](https://github.com/captbaritone/webamp) (MIT), [Butterchurn](https://github.com/jberg/butterchurn) (MIT),
[hls.js](https://github.com/video-dev/hls.js) (Apache-2.0), [jcifs](https://github.com/codelibs/jcifs) (LGPL-2.1),
[Bouncy Castle](https://www.bouncycastle.org/) (MIT), [SLF4J](https://www.slf4j.org/) (MIT) and the
[Eclipse Temurin](https://adoptium.net/) Java runtime (GPL-2.0 with Classpath Exception).

---

### По-русски

Подпись Windows-файлов — бесплатно от SignPath.io, сертификат SignPath Foundation (после одобрения заявки).
Подписываются только установщик и переносная версия **стабильных** выпусков; бета-версии не подписываются.
Всё собирается на серверах GitHub из этого репозитория, каждую подпись вручную подтверждает anridro.
Программа ничего не отправляет без действия пользователя: Яндекс Музыка, проверка обновлений на GitHub
(отключается в ⚙), радио/Jamendo/NAS — только когда вы ими пользуетесь.

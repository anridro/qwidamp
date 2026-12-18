**English** · [Русский](README.ru.md)

# Qwidamp

<p>
  <a href="https://github.com/anridro/qwidamp/releases"><img alt="Total downloads" src="https://img.shields.io/github/downloads/anridro/qwidamp/total?label=Downloads&color=2ea043"></a>
  <a href="https://github.com/anridro/qwidamp/releases/latest"><img alt="Latest release downloads" src="https://img.shields.io/github/downloads/anridro/qwidamp/latest/total?label=Latest"></a>
  <img alt="Page views" src="https://hits.sh/github.com/anridro/qwidamp.svg?label=Views&color=1f6feb">
</p>

Play Yandex Music in a classic Winamp 2 interface on Android, Windows, Chrome, Edge and Firefox. [Webamp](https://github.com/captbaritone/webamp) provides the equalizer, playlist, visualizer and support for `.wsz` skins. The Yandex Music integration draws on [MarshalX/yandex-music-api](https://github.com/MarshalX/yandex-music-api) and [acherkashin/yandex-music-open-api](https://github.com/acherkashin/yandex-music-open-api).

**[Download the latest release](https://github.com/anridro/qwidamp/releases/latest)** · [Changelog](CHANGELOG.md) · [Report a bug](https://github.com/anridro/qwidamp/issues/new?template=bug.yml)

<p>
<img src="docs/phone.png" width="300" alt="Qwidamp on Android with the Russian interface">
<img src="docs/widgets.png" width="300" alt="Five Qwidamp home screen widgets">
</p>

## Installation

### Android phones and car head units

Download `Qwidamp-<version>.apk` from [Releases](https://github.com/anridro/qwidamp/releases/latest). Open it and allow installation from the trusted source if needed. Review any Play Protect warnings before proceeding. Manage future updates under **Settings → Updates**.

| | GitHub | F-Droid |
|---|---|---|
| Get the app | [Release APK](https://github.com/anridro/qwidamp/releases/latest) | Search for Qwidamp in [F-Droid](https://f-droid.org) |
| Updates | In the app, daily or on demand | Through the F-Droid client |
| Timing | At release | Later, after a separate build from source |
| Beta builds | Opt in under Updates | Stable only |
| Build and signature | GitHub Actions, author's key | F-Droid infrastructure and key |
| Install apps permission | Required for in-app updates | Not required by Qwidamp |
| Play Protect | Warnings are possible | Also distributed outside Google Play |

The variants share features and version numbers but use different signing certificates. Switching channels requires uninstalling the old app, signing in again and reconfiguring stations and NAS access.

### Google Play Protect

An open source license does not guarantee that a warning is a false positive. Keep Play Protect enabled.

1. Use the [official releases](https://github.com/anridro/qwidamp/releases/latest). Avoid repackaged copies.
2. Compare the checksum and signing certificate with trusted published values when available. Stop if Android reports malware and you cannot verify the file.
3. If installation is blocked, [report the warning](https://github.com/anridro/qwidamp/issues) with your Android and Qwidamp versions and the exact message. Remove personal tokens.
4. Only grant installation permission to a trusted source. Revoke it afterwards if appropriate.

### Windows 10 and 11

Run `Qwidamp-<version>-windows-setup.exe` from [Releases](https://github.com/anridro/qwidamp/releases/latest). No administrator access is required. Check the source and digital signature if Windows displays a warning. Report an unknown publisher in Issues. The installed version can update itself. For portable use, extract `…-windows-portable.zip` and run `Qwidamp.exe`.

### Chrome, Edge and Yandex Browser

1. Extract `Qwidamp-<version>-chrome.zip` from [Releases](https://github.com/anridro/qwidamp/releases/latest) into a permanent folder.
2. Open `chrome://extensions` or `edge://extensions`, enable Developer mode, select **Load unpacked** and choose the folder.
3. Click the toolbar icon. When notified of an update, extract the new ZIP over that folder and reload the extension.

### Firefox

Drag the Mozilla-signed `Qwidamp-<version>-firefox.xpi` into Firefox and choose Add. For a temporary test of an unsigned ZIP, extract it, open `about:debugging` → This Firefox → Load Temporary Add-on and select `manifest.json`. This lasts until Firefox restarts.

Browser extensions cannot browse SMB shares. Use a native version for NAS playback.

## Prefer AIMP?

[Yandex Music for AIMP](https://github.com/anridro/aimp-yandex-music) is a Windows beta plugin with My Wave, liked tracks, playlists, search, charts, FLAC and AI filtering.

## Support the project

Support this free, ad-free project on [Boosty](https://boosty.to/anridro). For USDT donations, match the network and address exactly. Transfers to the wrong address or network may be lost.

| Network | Address |
|---|---|
| **TRON (TRC20)** | `TWLUGt7f2NdEBPqYKy3gFzkmZN5Cr1ubnq` |
| **Ethereum (ERC20)** | `0xa881797747289d781ef745b22053cbe34f732e60` |

## Stable and beta releases

Stable updates go to all users on the channel. To test features early, enable **Receive beta versions** in Settings → Updates. GitHub marks these builds as pre-releases. A tested beta such as `1.11.0-beta.2` may become stable `1.11.0`. Report bugs through Settings → Self-diagnostics → Send to GitHub.

## Features

- **Yandex Music** — endless My Wave with mood controls, liked tracks, personal playlists, search, charts and likes from lists or notifications. Explore daily picks, Déjà Vu, Premiere, Stash, new releases, genres and moods.
- **Classic player** — touch-friendly Winamp menus, equalizer presets, saved playlists, a Cyrillic pixel font and [Winamp 2 skins](https://skins.webamp.org). Switch between Library, Player and Visuals layouts.
- **MilkDrop** — 107 Butterchurn presets with manual, random, automatic and full-screen modes.
- **Jamendo** — browse Creative Commons music by popularity, release, genre or search. Listen to radio and download MP3 or FLAC to `Music/Qwidamp`.
- **Audio quality** — switch between MP3 at 192 or 320 kbps and lossless FLAC with Plus without losing playback position. Restrict FLAC to Wi-Fi. The Winamp panel displays bitrate or `14H` for FLAC.
- **Radio** — around 1,400 stations, including Record, 1 FM, Zaycev FM and PC Radio. Search, favorite, rename, hide or add stations. Import and export M3U playlists. Supports MP3, AAC, OGG, FLAC and HLS, with now-playing text in the ticker.
- **NAS** — browse SMB 2/3 folders on TerraMaster, Synology or Windows. Play folders recursively, seek and display `cover.jpg`.
- **AI labels** — optionally skip tracks Yandex flags as fully, partly or possibly AI-generated in lists, My Wave and the queue.
- **Five Android widgets** — Controls, Player, Full, Winamp and a 2×2 Cover widget.
- **Car head units** — landscape layout, launcher media integration, steering-wheel controls and playback on startup for devices such as the Teyes CC3.
- **Background playback** — control music from a notification, headset or lock screen. Radio and NAS work without a Yandex account.
- **Diagnostics** — check sign-in, Yandex, NAS, radio, connectivity and battery settings. Review errors and send a report to GitHub.

## Sign in

Choose **Sign in with Yandex** and enter the displayed code at `ya.ru/device`. Only enter your password on Yandex's site. Full tracks require Yandex Plus. Other accounts receive previews.

## Architecture and builds

The Android app runs Webamp in a WebView. A loopback HTTP server in `LocalServer.java` calls `api.music.yandex.net` with your token and serves the interface and audio from the same origin for equalizer and visualizer support. A one-time cookie controls access.

GitHub Actions builds APKs using the version in `VERSION`. Release signing uses the secrets `SIGNING_KEYSTORE_B64`, `SIGNING_PASSWORD` and `SIGNING_ALIAS`. Without them the build uses a debug key.

## Code signing policy

Windows signing is subject to approval. Free code signing provided by [SignPath.io](https://about.signpath.io/), certificate by [SignPath Foundation](https://signpath.org/). See [signing rules and project roles](CODE_SIGNING.md).

## Privacy

The app contacts Yandex for sign-in and playback, GitHub for optional update checks, and radio services, Jamendo or your NAS when used. Diagnostics go to GitHub only when you choose to send them. See the [privacy policy](CODE_SIGNING.md#privacy-policy).

## Uninstall

- Windows: Settings → Apps → Qwidamp → Uninstall. Optional remaining settings are in `%LOCALAPPDATA%\Qwidamp`.
- Android: long-press the app icon and select Uninstall.
- Browsers: remove Qwidamp from the extensions page.

## License

[MIT](LICENSE) © anridro. Unofficial client, independent of Yandex. Webamp is MIT © Jordan Eldredge. See [third-party components](CODE_SIGNING.md#third-party-components).

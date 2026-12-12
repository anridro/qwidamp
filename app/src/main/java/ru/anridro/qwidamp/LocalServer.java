package ru.anridro.qwidamp;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.net.URL;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Маленький HTTP-сервер на 127.0.0.1 внутри приложения.
 *
 * Отдаёт интерфейс (Webamp + медиатека), проксирует запросы к API Яндекс Музыки
 * (так нет проблем с CORS) и отдаёт аудиопоток с того же адреса — это нужно Webamp,
 * чтобы работали визуализатор и эквалайзер (Web Audio не читает звук с чужого домена).
 *
 * Протокол API взят из библиотек MarshalX/yandex-music-api и acherkashin/yandex-music-open-api.
 * Без зависимостей от Android, чтобы его можно было проверить на обычной JVM.
 */
public class LocalServer {

    /** Хранилище настроек (на Android — SharedPreferences). */
    public interface Store {
        String get(String key);
        void put(String key, String value);
    }

    /** Доступ к файлам интерфейса (на Android — assets/web). Возвращает null, если файла нет. */
    public interface Assets {
        InputStream open(String path) throws IOException;
    }

    // Публичные данные официального Android-приложения Яндекс Музыки (из MarshalX/yandex-music-api).
    static final String CLIENT_ID = "23cabbbdc6cd418abb4b39c32c41195d";
    static final String CLIENT_SECRET = "53bc75238f0c4d08a118e51fe9203300";
    static final String API_CLIENT = "YandexMusicAndroid/24023621";
    static final String SIGN_SALT = "XGRlBW9FXlekgbPrRHuSiA";
    static final String DESKTOP_SIGN_KEY = "kzqU4XhfCaY6B6JTHODeq5";
    static final String DESKTOP_CLIENT = "YandexMusicDesktopAppWindows/5.95.0";
    static final String UA = "Qwidamp/1.0 (Android)";

    public String apiBase = "https://api.music.yandex.net";
    public String oauthBase = "https://oauth.yandex.ru";
    public String githubApi = "https://api.github.com";
    /** Jamendo — свободная музыка по лицензиям Creative Commons (client_id приложения Qwidamp). */
    public String jamendoApi = "https://api.jamendo.com/v3.0";
    static final String JAMENDO_ID = "1bec4f31";
    String cdnScheme = "https"; // меняется только в тестах
    /** Версия приложения для отчётов и проверки обновлений («1.2.0 (5)»). */
    public String appVersion = "dev";
    /** Сведения об устройстве, разрешениях и сети (на Android — из App). */
    public java.util.concurrent.Callable<String> deviceInfo;
    /** Сетевая папка (на Android — SmbNas). */
    public Nas nas;
    /** Мобильный (лимитный) интернет сейчас? — для «Без потерь только по Wi-Fi». */
    public java.util.function.BooleanSupplier metered;
    /** Платформа: android или windows (на компьютере интерфейс получает desktop.js вместо моста Android). */
    public String platform = "android";
    /** Действия, которые на компьютере выполняет программа: exit, openUrl, installUpdate, download, show. */
    public java.util.function.BiFunction<String, String, String> nativeCall;
    private final Map<String, String> radioTitles = new ConcurrentHashMap<>();

    private final Store store;
    private final Assets assets;
    private final File dataDir;
    private final String secret;
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private final Map<String, String[]> linkCache = new ConcurrentHashMap<>(); // id -> {url, time, mime}
    private ServerSocket server;
    private volatile boolean running;

    public LocalServer(Store store, Assets assets, File dataDir) {
        this.store = store;
        this.assets = assets;
        this.dataDir = dataDir;
        byte[] b = new byte[18];
        new SecureRandom().nextBytes(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        this.secret = sb.toString();
    }

    public String getSecret() { return secret; }

    public int getPort() { return server == null ? -1 : server.getLocalPort(); }

    /** Запуск. Сначала пробуем постоянный порт (чтобы localStorage в WebView не сбрасывался). */
    public synchronized int start(int preferredPort) throws IOException {
        if (running) return getPort();
        InetAddress lo = InetAddress.getByName("127.0.0.1");
        try {
            server = new ServerSocket(preferredPort, 50, lo);
        } catch (IOException e) {
            server = new ServerSocket(0, 50, lo);
        }
        running = true;
        pool.execute(() -> { try { Thread.sleep(3000); } catch (InterruptedException ignored) {} interceptor(); });
        Thread t = new Thread(() -> {
            while (running) {
                try {
                    Socket s = server.accept();
                    pool.execute(() -> handle(s));
                } catch (IOException e) {
                    if (!running) break;
                }
            }
        }, "qwidamp-server");
        t.setDaemon(true);
        t.start();
        return getPort();
    }

    public synchronized void stop() {
        running = false;
        try { if (server != null) server.close(); } catch (IOException ignored) { }
        pool.shutdownNow();
    }

    // ------------------------------------------------------------------ HTTP

    static class Req {
        String method, path, query = "";
        Map<String, String> headers = new HashMap<>();
        byte[] body = new byte[0];

        String param(String name) {
            return formParam(query, name);
        }
        String cookie(String name) {
            String c = headers.get("cookie");
            if (c == null) return null;
            for (String part : c.split(";")) {
                String[] kv = part.trim().split("=", 2);
                if (kv.length == 2 && kv[0].equals(name)) return kv[1];
            }
            return null;
        }
    }

    static String formParam(String form, String name) {
        if (form == null) return null;
        for (String part : form.split("&")) {
            String[] kv = part.split("=", 2);
            try {
                if (URLDecoder.decode(kv[0], "UTF-8").equals(name))
                    return kv.length > 1 ? URLDecoder.decode(kv[1], "UTF-8") : "";
            } catch (Exception ignored) { }
        }
        return null;
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) != -1) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 16384) throw new IOException("line too long");
        }
        if (c == -1 && b.size() == 0) return null;
        return b.toString("ISO-8859-1");
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(30000);
            InputStream in = new BufferedInputStream(sock.getInputStream());
            OutputStream out = sock.getOutputStream();
            String line = readLine(in);
            if (line == null) return;
            String[] rl = line.split(" ");
            if (rl.length < 2) return;
            Req r = new Req();
            r.method = rl[0].toUpperCase(Locale.ROOT);
            String target = rl[1];
            int q = target.indexOf('?');
            r.path = q >= 0 ? target.substring(0, q) : target;
            if (q >= 0) r.query = target.substring(q + 1);
            String h;
            while ((h = readLine(in)) != null && !h.isEmpty()) {
                int c = h.indexOf(':');
                if (c > 0) r.headers.put(h.substring(0, c).trim().toLowerCase(Locale.ROOT), h.substring(c + 1).trim());
            }
            String cl = r.headers.get("content-length");
            if (cl != null) {
                int n = Integer.parseInt(cl);
                if (n > 30_000_000) { send(out, 413, "text/plain", "too large".getBytes(), null); return; }
                byte[] body = new byte[n];
                int off = 0;
                while (off < n) {
                    int k = in.read(body, off, n - off);
                    if (k < 0) break;
                    off += k;
                }
                r.body = body;
            }
            route(r, out);
        } catch (SocketException ignored) {
            // клиент закрыл соединение (перемотка, смена трека) — это нормально
        } catch (Exception e) {
            e.printStackTrace();
        }
    }

    private void route(Req r, OutputStream out) throws IOException {
        String p = r.path;
        if (p.equals("/") || p.equals("/index.html")) {
            // Вход в интерфейс: ключ из адреса превращается в cookie,
            // без которой другие приложения на телефоне не смогут пользоваться токеном.
            String k = r.param("k");
            Map<String, String> extra = new HashMap<>();
            if (secret.equals(k)) extra.put("Set-Cookie", "yk=" + secret + "; Path=/; HttpOnly; SameSite=Strict");
            else if (!secret.equals(r.cookie("yk"))) {
                send(out, 403, "text/plain; charset=utf-8", "Откройте приложение Qwidamp".getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            if (!"android".equals(platform)) {
                // на компьютере подключаем desktop.js — он заменяет мост Android (QwidampNative)
                InputStream in = assets.open("index.html");
                if (in == null) { send(out, 404, "text/plain", "not found".getBytes(), null); return; }
                String html = new String(readAll(in), StandardCharsets.UTF_8);
                String inject = "<script>window.QWIDAMP_PLATFORM=" + quote(platform) + ";</script><script src=\"desktop.js\"></script>";
                int i = html.indexOf("<script");
                html = i < 0 ? html + inject : html.substring(0, i) + inject + html.substring(i);
                extra.put("Cache-Control", "no-cache");
                send(out, 200, "text/html; charset=utf-8", html.getBytes(StandardCharsets.UTF_8), extra);
                return;
            }
            serveAsset("index.html", out, extra);
            return;
        }
        boolean authed = secret.equals(r.cookie("yk"));
        if (p.startsWith("/api/") || p.startsWith("/stream/") || p.equals("/skin.wsz") || p.equals("/nas/file") || p.equals("/radio") || p.equals("/ext")) {
            if (!authed) { send(out, 403, "text/plain", "forbidden".getBytes(), null); return; }
            if (p.startsWith("/stream/")) { stream(r, out, p.substring(8)); return; }
            if (p.equals("/nas/file")) { nasFile(r, out); return; }
            if (p.equals("/radio")) { radio(r, out); return; }
            if (p.equals("/ext")) { extFile(r, out); return; }
            if (p.equals("/skin.wsz")) { serveSkin(out); return; }
            api(r, out);
            return;
        }
        String name = p.substring(1);
        if (name.contains("..")) { send(out, 400, "text/plain", "bad".getBytes(), null); return; }
        serveAsset(name, out, null);
    }

    // ------------------------------------------------------------------ static

    static String mime(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html")) return "text/html; charset=utf-8";
        if (n.endsWith(".js") || n.endsWith(".mjs")) return "application/javascript; charset=utf-8";
        if (n.endsWith(".css")) return "text/css; charset=utf-8";
        if (n.endsWith(".json")) return "application/json; charset=utf-8";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".wsz") || n.endsWith(".zip")) return "application/zip";
        if (n.endsWith(".txt")) return "text/plain; charset=utf-8";
        return "application/octet-stream";
    }

    private void serveAsset(String name, OutputStream out, Map<String, String> extra) throws IOException {
        InputStream in = assets.open(name);
        if (in == null) { send(out, 404, "text/plain", "not found".getBytes(), null); return; }
        byte[] data = readAll(in);
        Map<String, String> h = extra == null ? new HashMap<>() : extra;
        h.put("Cache-Control", "no-cache");
        send(out, 200, mime(name), data, h);
    }

    private void serveSkin(OutputStream out) throws IOException {
        File f = new File(dataDir, "skin.wsz");
        if (!f.exists()) { send(out, 404, "text/plain", "no skin".getBytes(), null); return; }
        send(out, 200, "application/zip", readAll(new FileInputStream(f)), null);
    }

    // ------------------------------------------------------------------ API

    private void api(Req r, OutputStream out) throws IOException {
        String p = r.path;
        String json = "application/json; charset=utf-8";
        switch (p) {
            case "/api/lyrics": lyrics(r, out); return;
            case "/api/status": {
                String token = store.get("token");
                send(out, 200, json, ("{\"loggedIn\":" + (token != null && !token.isEmpty()) + "}").getBytes(), null);
                return;
            }
            case "/api/login/start": {
                String deviceId = store.get("device_id");
                if (deviceId == null) {
                    deviceId = secret.substring(0, 10);
                    store.put("device_id", deviceId);
                }
                String form = "client_id=" + CLIENT_ID + "&device_id=" + enc(deviceId) + "&device_name=" + enc("Qwidamp (Android)");
                Resp res = http("POST", oauthBase + "/device/code", form.getBytes(), "application/x-www-form-urlencoded", null, null);
                send(out, res.code, json, res.body, null);
                return;
            }
            case "/api/login/poll": {
                String code = formParam(new String(r.body, StandardCharsets.UTF_8), "device_code");
                String form = "grant_type=device_code&code=" + enc(code == null ? "" : code)
                        + "&client_id=" + CLIENT_ID + "&client_secret=" + CLIENT_SECRET;
                Resp res = http("POST", oauthBase + "/token", form.getBytes(), "application/x-www-form-urlencoded", null, null);
                String body = new String(res.body, StandardCharsets.UTF_8);
                String token = jsonStr(body, "access_token");
                if (token != null) {
                    store.put("token", token);
                    send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                } else if (body.contains("authorization_pending")) {
                    send(out, 200, json, "{\"pending\":true}".getBytes(), null);
                } else {
                    Diag.add(store, "вход", body.length() > 300 ? body.substring(0, 300) : body);
                    send(out, 200, json, ("{\"error\":" + quote(jsonStr(body, "error_description") != null ? jsonStr(body, "error_description") : body) + "}").getBytes(StandardCharsets.UTF_8), null);
                }
                return;
            }
            case "/api/login/token": {
                String t = formParam(new String(r.body, StandardCharsets.UTF_8), "token");
                if (t == null || t.trim().isEmpty()) { send(out, 400, json, "{\"error\":\"empty\"}".getBytes(), null); return; }
                store.put("token", t.trim());
                send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                return;
            }
            case "/api/logout": {
                store.put("token", "");
                linkCache.clear();
                send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                return;
            }
            case "/api/diag/log": {
                String body = new String(r.body, StandardCharsets.UTF_8);
                Diag.add(store, "интерфейс: " + nz(formParam(body, "src")), formParam(body, "msg"));
                send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                return;
            }
            case "/api/diag/info": {
                String crash = Diag.lastCrash(store);
                String b = "{\"version\":" + quote(appVersion) + ",\"log\":" + Diag.count(store)
                        + ",\"crashUnseen\":" + "1".equals(store.get("crashUnseen"))
                        + ",\"lastCrash\":" + quote(crash)
                        + ",\"autoUpdate\":" + !"0".equals(store.get("autoUpdate"))
                        + ",\"betaUpdates\":" + "1".equals(store.get("betaUpdates"))
                        + ",\"trayMinimize\":" + !"0".equals(store.get("trayMinimize"))
                        + ",\"nativeFrame\":" + !"0".equals(store.get("nativeFrame"))
                        + ",\"hostFrame\":" + "1".equals(store.get("nativeFrame"))
                        + ",\"webview2Missing\":" + "1".equals(store.get("webview2Missing"))
                        + ",\"updateChecked\":" + nz(store.get("updateChecked"), "0")
                        + ",\"updateOffered\":" + quote(nz(store.get("updateOffered")))
                        + ",\"quality\":" + quote(nz(store.get("quality"), "hq"))
                        + ",\"losslessWifiOnly\":" + !"0".equals(store.get("losslessWifiOnly"))
                        + ",\"metered\":" + (metered != null && metered.getAsBoolean())
                        + ",\"interceptor\":" + quote(nz(interceptor))
                        + ",\"lines\":[";
                StringBuilder sb = new StringBuilder(b);
                int i = 0;
                for (String l : Diag.lines(store)) { if (i++ > 0) sb.append(','); sb.append(quote(l)); }
                send(out, 200, json, sb.append("]}").toString().getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            case "/api/diag/seen": {
                store.put("crashUnseen", "");
                send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                return;
            }
            case "/api/diag/clear": {
                Diag.clear(store);
                send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                return;
            }
            case "/api/native": {
                // вызовы программы на компьютере (выход, открыть ссылку, обновиться, скачать файл)
                String body = new String(r.body, StandardCharsets.UTF_8);
                String fn = nz(formParam(body, "fn")), arg = nz(formParam(body, "arg"));
                String res = null;
                try {
                    if (nativeCall != null && fn.matches("exit|openUrl|installUpdate|download|show|ping|geom|poll|trayCmd|state|track|liked|minimized|hide|shown|trayState|drag|dragEnd|maximize|minimize|frame|viewport")) res = nativeCall.apply(fn, arg);
                } catch (Throwable e) {
                    Diag.add(store, "программа", fn + ": " + e);
                    res = "{\"error\":" + quote(String.valueOf(e.getMessage())) + "}";
                }
                send(out, 200, json, (res == null ? "{\"ok\":true}" : res).getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            case "/api/diag/selftest": {
                send(out, 200, "text/plain; charset=utf-8", selfTest(r.param("track"), r.param("part")).getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            case "/api/pref": {
                String body = new String(r.body, StandardCharsets.UTF_8);
                String k = formParam(body, "k"), v = formParam(body, "v");
                if (k != null && k.matches("autoUpdate|updateOffered|quality|losslessWifiOnly|betaUpdates|trayMinimize|nativeFrame")) { store.put(k, v); linkCache.clear(); }
                send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                return;
            }
            case "/api/update/check": {
                send(out, 200, json, checkUpdate().getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            case "/api/skin": {
                File f = new File(dataDir, "skin.wsz");
                if ("DELETE".equals(r.method)) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                } else {
                    try (FileOutputStream fo = new FileOutputStream(f)) { fo.write(r.body); }
                }
                send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                return;
            }
        }
        if (p.startsWith("/api/nas/")) { nasApi(r, out); return; }
        if (p.startsWith("/api/jamendo/")) {
            String sub = p.substring(13);
            if (!sub.matches("[a-z/]+")) { send(out, 400, json, "{}".getBytes(), null); return; }
            String url = jamendoApi + "/" + sub + "/?client_id=" + JAMENDO_ID + "&format=json" + (r.query.isEmpty() ? "" : "&" + r.query);
            try {
                Resp res = http("GET", url, null, null, null, null);
                send(out, res.code, json, res.body, null);
            } catch (IOException e) {
                Diag.add(store, "Jamendo", sub + ": " + errText(e));
                send(out, 502, json, ("{\"headers\":{\"status\":\"failed\",\"error_message\":" + quote("Нет связи с Jamendo: " + errText(e)) + "}}").getBytes(StandardCharsets.UTF_8), null);
            }
            return;
        }
        if (p.equals("/api/radio/check")) { send(out, 200, json, radioCheck(r.param("u")).getBytes(StandardCharsets.UTF_8), null); return; }
        if (p.equals("/api/fetch")) {
            // загрузка плейлиста .m3u по ссылке (для импорта станций)
            String u = nz(r.param("u"));
            try {
                if (!u.matches("(?i)^https?://\\S+")) throw new IOException("нужна ссылка http(s)://");
                Resp res = http("GET", u, null, null, null, null);
                if (res.code >= 400) throw new IOException("HTTP " + res.code);
                if (res.body.length > 5_000_000) throw new IOException("файл слишком большой");
                send(out, 200, "text/plain; charset=utf-8", res.body, null);
            } catch (Exception e) {
                send(out, 502, "text/plain; charset=utf-8", errText(e).getBytes(StandardCharsets.UTF_8), null);
            }
            return;
        }
        if (p.equals("/api/trackinfo")) {
            String id0 = nz(r.param("id"));
            String[] i = lastTrackInfo.get(id0 + "|" + nz(r.param("q"), quality()));
            if (i == null) i = lastTrackInfo.get(id0 + "|" + quality()); // FLAC выбран, но на мобильном интернете играет MP3 320
            send(out, 200, json, (i == null ? "{}" : "{\"codec\":" + quote(i[3]) + ",\"bitrate\":" + nz(i[4], "0") + ",\"method\":" + quote(i[2]) + "}").getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        if (p.equals("/api/ai")) {
            // метки «Использование ИИ» из карточки трека (/tracks/{id}/credits), с кешем
            String[] ids = nz(r.param("ids")).split(",");
            send(out, 200, json, aiLabels(ids).getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        if (p.equals("/api/radio/now")) {
            String t = radioTitles.get(nz(r.param("u")));
            send(out, 200, json, ("{\"title\":" + (t == null ? "null" : quote(t)) + "}").getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        if (p.startsWith("/api/ym/")) {
            String url = apiBase + "/" + p.substring(8) + (r.query.isEmpty() ? "" : "?" + r.query);
            String ct = r.headers.get("content-type");
            Resp res;
            try {
                res = http(r.method, url, r.method.equals("GET") ? null : r.body, ct, authHeaders(null), null);
            } catch (IOException e) {
                Diag.add(store, "API", r.method + " /" + p.substring(8) + ": нет связи — " + e);
                send(out, 502, json, ("{\"error\":{\"message\":" + quote("Нет связи с Яндекс Музыкой: " + e.getMessage()) + "}}").getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            if (res.code >= 400 && !p.contains("/feedback")) {
                String b = new String(res.body, StandardCharsets.UTF_8);
                Diag.add(store, "API", r.method + " /" + p.substring(8) + ": HTTP " + res.code + " " + (b.length() > 300 ? b.substring(0, 300) : b));
            }
            send(out, res.code, res.type != null ? res.type : json, res.body, null);
            return;
        }
        send(out, 404, json, "{\"error\":\"unknown\"}".getBytes(), null);
    }

    // ------------------------------------------------------------------ текст песни
    // /tracks/{id}/lyrics?format=TEXT|LRC с подписью (как в MarshalX/yandex-music-api): HMAC-SHA256(id + timeStamp).
    // Яндекс менял ключ и вид подписи, поэтому пробуем варианты и запоминаем сработавший.
    static final String LYRICS_SIGN_KEY = "p93jhgh689SBReK6ghtw62";
    private volatile int lyricsWay = -1;

    private void lyrics(Req r, OutputStream out) throws IOException {
        String json = "application/json; charset=utf-8";
        String id = nz(r.param("id"), "").replaceFirst(":.*$", "");
        String fmt = "LRC".equalsIgnoreCase(r.param("format")) ? "LRC" : "TEXT";
        if (!id.matches("\\d+")) { send(out, 400, json, "{\"error\":\"bad id\"}".getBytes(), null); return; }
        String[] keys = {LYRICS_SIGN_KEY, DESKTOP_SIGN_KEY};
        String lastErr = "";
        java.util.List<Integer> ways = new java.util.ArrayList<>();
        for (int k = 0; k < 8; k++) ways.add(k);
        if (lyricsWay >= 0) { ways.remove(Integer.valueOf(lyricsWay)); ways.add(0, lyricsWay); } // сработавший — первым
        for (int way : ways) {
            String key = keys[way & 1];
            boolean strip = (way & 2) != 0, desktop = (way & 4) != 0;
            long ts = System.currentTimeMillis() / 1000;
            String sign = hmacB64(key, id + ts);
            if (strip) sign = sign.substring(0, sign.length() - 1);
            String url = apiBase + "/tracks/" + id + "/lyrics?format=" + fmt + "&timeStamp=" + ts + "&sign=" + enc(sign);
            Resp res;
            try { res = http("GET", url, null, null, authHeaders(desktop ? DESKTOP_CLIENT : null), null); }
            catch (IOException e) { send(out, 502, json, ("{\"error\":" + quote("Нет связи с Яндекс Музыкой: " + e.getMessage()) + "}").getBytes(StandardCharsets.UTF_8), null); return; }
            String body = new String(res.body, StandardCharsets.UTF_8);
            if (res.code == 404) { send(out, 200, json, "{\"none\":true}".getBytes(), null); return; } // у трека нет текста
            if (res.code != 200) { lastErr = "HTTP " + res.code + " " + (body.length() > 200 ? body.substring(0, 200) : body); continue; }
            String dl = jsonStr(body, "downloadUrl");
            if (dl == null) { send(out, 200, json, "{\"none\":true}".getBytes(), null); return; }
            lyricsWay = way;
            Resp t = http("GET", dl, null, null, new HashMap<>(), null);
            if (t.code != 200) { lastErr = "текст: HTTP " + t.code; break; }
            String text = new String(t.body, StandardCharsets.UTF_8);
            send(out, 200, json, ("{\"format\":\"" + fmt + "\",\"text\":" + quote(text) + "}").getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        Diag.add(store, "текст песни", "трек " + id + ": " + lastErr);
        send(out, 502, json, ("{\"error\":" + quote("Яндекс не отдал текст песни (" + lastErr + ")") + "}").getBytes(StandardCharsets.UTF_8), null);
    }

    // ------------------------------------------------------------------ метки ИИ
    // Значения: "full" — полностью ИИ, "partial" — частично, "maybe" — «возможно» (детектор Яндекса),
    // "" — метки нет, "?" — узнать не удалось (не кешируем).
    private final Map<String, String> aiCache = new ConcurrentHashMap<>();
    // объект карточки с заголовком «Использование ИИ»; порядок полей в JSON не важен
    private static final Pattern AI_OBJ_RE = Pattern.compile("\\{[^{}]*\"title\"\\s*:\\s*\"(?:Использование ИИ|Использование ии|AI usage|AI Usage)\"[^{}]*\\}");
    private static final Pattern AI_VAL_RE = Pattern.compile("\"value\"\\s*:\\s*\"([^\"]*)\"");

    static String aiLevel(String credits) {
        String body = unescapeJson(credits);
        if (!body.contains("\"credits\"")) return "?";
        Matcher o = AI_OBJ_RE.matcher(body);
        if (!o.find()) return "";
        Matcher m = AI_VAL_RE.matcher(o.group());
        if (!m.find()) return "";
        String v = m.group(1).toLowerCase(Locale.ROOT).trim();
        // «Не использовался», «Нет», «None» — метки ИИ нет
        if (v.isEmpty() || v.startsWith("не ") || v.equals("нет") || v.startsWith("no") || v.contains("not used") || v.contains("without")) return "";
        if (v.contains("возможно") || v.contains("maybe") || v.contains("possibly")) return "maybe";
        if (v.contains("частично") || v.contains("partial")) return "partial";
        return "full";
    }

    private static String unescapeJson(String s) {
        if (s.indexOf("\\u") < 0) return s;
        Matcher m = Pattern.compile("\\\\u([0-9a-fA-F]{4})").matcher(s);
        StringBuffer sb = new StringBuffer();
        while (m.find()) m.appendReplacement(sb, Matcher.quoteReplacement(String.valueOf((char) Integer.parseInt(m.group(1), 16))));
        m.appendTail(sb);
        return sb.toString();
    }

    private String aiLookup(String id) {
        String c = aiCache.get(id);
        if (c != null) return c;
        String lvl;
        try {
            Resp res = http("GET", apiBase + "/tracks/" + URLEncoder.encode(id, "UTF-8") + "/credits", null, null, authHeaders(null), null);
            lvl = res.code == 200 ? aiLevel(new String(res.body, StandardCharsets.UTF_8)) : "?";
        } catch (IOException e) { lvl = "?"; }
        if (!lvl.equals("?")) {
            if (aiCache.size() > 20000) aiCache.clear();
            aiCache.put(id, lvl);
            aiDirty = true;
        }
        return lvl;
    }
    private volatile boolean aiDirty = false;

    String aiLabels(String[] ids) {
        if (aiCache.isEmpty()) loadAiCache();
        java.util.LinkedHashMap<String, java.util.concurrent.Future<String>> jobs = new java.util.LinkedHashMap<>();
        java.util.concurrent.Semaphore lim = new java.util.concurrent.Semaphore(8);
        int n = 0;
        for (String raw : ids) {
            final String id = raw.trim();
            if (!id.matches("\\d{1,15}") || jobs.containsKey(id) || ++n > 200) continue;
            if (aiCache.containsKey(id)) { jobs.put(id, java.util.concurrent.CompletableFuture.completedFuture(aiCache.get(id))); continue; }
            jobs.put(id, pool.submit(() -> {
                lim.acquire();
                try { return aiLookup(id); } finally { lim.release(); }
            }));
        }
        StringBuilder sb = new StringBuilder("{");
        for (Map.Entry<String, java.util.concurrent.Future<String>> e : jobs.entrySet()) {
            String v;
            try { v = e.getValue().get(15, java.util.concurrent.TimeUnit.SECONDS); } catch (Exception ex) { v = "?"; }
            if (sb.length() > 1) sb.append(',');
            sb.append(quote(e.getKey())).append(':').append(quote(v));
        }
        if (aiDirty) saveAiCache();
        return sb.append('}').toString();
    }

    // кеш переживает перезапуск: «id=уровень;…» (только треки с меткой и без — уровни короткие)
    private void loadAiCache() {
        String s = store.get("aiCache2");
        if (s == null) return;
        for (String part : s.split(";")) {
            int i = part.indexOf('=');
            if (i > 0) aiCache.put(part.substring(0, i), part.substring(i + 1));
        }
    }
    private synchronized void saveAiCache() {
        aiDirty = false;
        StringBuilder sb = new StringBuilder();
        int n = 0;
        for (Map.Entry<String, String> e : aiCache.entrySet()) {
            if (++n > 8000) break;
            sb.append(e.getKey()).append('=').append(e.getValue()).append(';');
        }
        store.put("aiCache2", sb.toString());
    }

    private Map<String, String> authHeaders(String client) {
        Map<String, String> h = new HashMap<>();
        String token = store.get("token");
        if (token != null && !token.isEmpty()) h.put("Authorization", "OAuth " + token);
        h.put("X-Yandex-Music-Client", client != null ? client : API_CLIENT);
        h.put("Accept-Language", "ru");
        return h;
    }

    // ------------------------------------------------------------------ аудио

    /** Получить прямую ссылку на трек: {url, mime}. */
    /** Качество с учётом настройки «без потерь только по Wi-Fi»: nq / hq / lossless. */
    String quality() {
        String q = nz(store.get("quality"), "hq");
        if ("lossless".equals(q) && !"0".equals(store.get("losslessWifiOnly")) && metered != null && metered.getAsBoolean()) return "hq";
        return q.matches("nq|hq|lossless") ? q : "hq";
    }

    /** Ссылка на трек: {url, mime, способ, кодек, битрейт}. */
    String[] resolve(String trackId, boolean force) throws IOException {
        String q = quality();
        String key = trackId + "|" + q;
        String[] c = linkCache.get(key);
        if (!force && c != null && System.currentTimeMillis() - Long.parseLong(c[1]) < 10 * 60 * 1000) {
            String[] l = new String[]{c[0], c[2], c[3], c[4], c[5]};
            lastTrackInfo.put(trackId + "|" + q, l);
            return l;
        }
        String[] link = null;
        if ("lossless".equals(q)) {
            // FLAC без потерь (нужна подписка Плюс); только незашифрованный вариант raw
            try { link = resolveFileInfo(trackId, "lossless", "flac,flac-mp4,aac-mp4,he-aac-mp4,aac,he-aac,mp3"); } catch (IOException ignored) { }
            if (link == null) Diag.add(store, "качество", "трек " + trackId + ": FLAC недоступен, играю MP3");
        }
        if (link == null) {
            try { link = resolveDownloadInfo(trackId, "nq".equals(q) ? 192 : 1000); } catch (IOException ignored) { }
        }
        if (link == null) link = resolveFileInfo(trackId, "nq".equals(q) ? "nq" : "hq", "mp3,aac,he-aac");
        if (link == null) throw new IOException("Трек недоступен");
        linkCache.put(key, new String[]{link[0], String.valueOf(System.currentTimeMillis()), link[1], link[2], link[3], link[4]});
        lastTrackInfo.put(trackId + "|" + q, link); // по качеству: иначе после переключения окно показывало битрейт прошлого выбора
        return link;
    }

    private final Map<String, String[]> lastTrackInfo = new ConcurrentHashMap<>();

    /** Классический способ: /tracks/{id}/download-info → XML → подпись get-mp3 (как в MarshalX). */
    private String[] resolveDownloadInfo(String trackId, int maxRate) throws IOException {
        Resp res = http("GET", apiBase + "/tracks/" + enc(trackId) + "/download-info", null, null, authHeaders(null), null);
        if (res.code != 200) return null;
        String body = new String(res.body, StandardCharsets.UTF_8);
        Matcher m = Pattern.compile("\\{[^{}]*\"downloadInfoUrl\"[^{}]*\\}").matcher(body);
        String best = null;
        int bestRate = -1;
        while (m.find()) {
            String obj = m.group();
            String codec = jsonStr(obj, "codec");
            if (!"mp3".equals(codec)) continue;
            String preview = jsonRaw(obj, "preview");
            if ("true".equals(preview)) continue;
            String rate = jsonRaw(obj, "bitrateInKbps");
            int br = rate == null ? 0 : Integer.parseInt(rate);
            // лучший битрейт не выше maxRate; если таких нет — самый низкий из доступных
            boolean better = bestRate < 0 || (br <= maxRate ? (bestRate > maxRate || br > bestRate) : (bestRate > maxRate && br < bestRate));
            if (better) { bestRate = br; best = jsonStr(obj, "downloadInfoUrl"); }
        }
        if (best == null) return null;
        Resp x = http("GET", best, null, null, authHeaders(null), null);
        if (x.code != 200) return null;
        String xml = new String(x.body, StandardCharsets.UTF_8);
        String host = xmlTag(xml, "host"), path = xmlTag(xml, "path"), ts = xmlTag(xml, "ts"), s = xmlTag(xml, "s");
        if (host == null || path == null || ts == null || s == null) return null;
        String sign = md5(SIGN_SALT + path.substring(1) + s);
        return new String[]{cdnScheme + "://" + host + "/get-mp3/" + sign + "/" + ts + path, "audio/mpeg", "download-info", "mp3", String.valueOf(bestRate)};
    }

    /** Новый способ: /get-file-info с подписью десктопного клиента (raw — без шифрования). */
    private String[] resolveFileInfo(String trackId, String quality, String codecs) throws IOException {
        String transport = "raw";
        long ts = System.currentTimeMillis() / 1000;
        String sign = hmacB64(DESKTOP_SIGN_KEY, ts + trackId + quality + codecs.replace(",", "") + transport);
        sign = sign.substring(0, sign.length() - 1);
        String url = apiBase + "/get-file-info?ts=" + ts + "&trackId=" + enc(trackId) + "&quality=" + quality
                + "&codecs=" + enc(codecs) + "&transports=" + transport + "&sign=" + enc(sign);
        Resp res = http("GET", url, null, null, authHeaders(DESKTOP_CLIENT), null);
        if (res.code != 200) return null;
        String body = new String(res.body, StandardCharsets.UTF_8);
        String u = jsonStr(body, "url");
        if (u == null) return null;
        String tr = jsonStr(body, "transport");
        if (tr != null && !"raw".equals(tr)) return null; // зашифрованный вариант не используем
        String codec = nz(jsonStr(body, "codec"), "?");
        String mime = codec.equals("flac") ? "audio/flac" : codec.endsWith("mp4") ? "audio/mp4" : codec.contains("aac") ? "audio/aac" : "audio/mpeg";
        String br = nz(jsonRaw(body, "bitrate"), "0");
        return new String[]{u, mime, "get-file-info " + quality, codec, br};
    }

    private void stream(Req r, OutputStream out, String trackId) throws IOException {
        trackId = URLDecoder.decode(trackId, "UTF-8");
        if (!trackId.matches("[0-9a-zA-Z:_\\-]+")) { send(out, 400, "text/plain", "bad id".getBytes(), null); return; }
        String[] link;
        try {
            link = resolve(trackId, false);
        } catch (IOException e) {
            Diag.add(store, "поток", "трек " + trackId + ": " + e.getMessage());
            send(out, 404, "text/plain; charset=utf-8", String.valueOf(e.getMessage()).getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        // Антивирусы (Касперский, ESET…) и прокси пропускают трафик через себя: рвут повторно используемые соединения,
        // придерживают файл на проверку. Поэтому: каждый раз новое соединение, долгое ожидание, до 4 попыток со свежей ссылкой.
        String lastErr = null;
        for (int attempt = 0; attempt < 4; attempt++) {
            Map<String, String> h = new HashMap<>();
            String range = r.headers.get("range");
            if (range != null) h.put("Range", range);
            h.put("Connection", "close");
            HttpURLConnection c;
            int code;
            try {
                c = get(link[0], h, 45000);
                code = c.getResponseCode();
            } catch (IOException e) {
                lastErr = e.getClass().getSimpleName() + ": " + e.getMessage();
                Diag.add(store, "поток", "трек " + trackId + ", попытка " + (attempt + 1) + ": " + lastErr);
                try { Thread.sleep(400L * (attempt + 1)); } catch (InterruptedException ignored) {}
                try { link = resolve(trackId, true); } catch (IOException e2) { lastErr = e2.getMessage(); }
                continue;
            }
            if ((code == 403 || code == 410 || code == 404) && attempt < 3) {
                c.disconnect();
                lastErr = "HTTP " + code;
                try { link = resolve(trackId, true); } catch (IOException e) { break; }
                continue;
            }
            StringBuilder head = new StringBuilder();
            head.append("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content" : code == 200 ? " OK" : " Error").append("\r\n");
            head.append("Content-Type: ").append(link[1]).append("\r\n");
            head.append("Accept-Ranges: bytes\r\n");
            String len = c.getHeaderField("Content-Length");
            if (len != null) head.append("Content-Length: ").append(len).append("\r\n");
            String cr = c.getHeaderField("Content-Range");
            if (cr != null) head.append("Content-Range: ").append(cr).append("\r\n");
            head.append("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
            out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
            InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (in != null) {
                byte[] buf = new byte[65536];
                int n;
                long sent = 0;
                // откуда и докуда просило окно: при обрыве докачиваем с того же места, окно ничего не замечает
                long base = 0, end = -1;
                Matcher rm = range == null ? null : Pattern.compile("bytes=(\\d+)-(\\d*)").matcher(range);
                if (rm != null && rm.find()) { base = Long.parseLong(rm.group(1)); if (!rm.group(2).isEmpty()) end = Long.parseLong(rm.group(2)); }
                int resumes = 0;
                try {
                    while (true) {
                        try { n = in.read(buf); }
                        catch (IOException e) { // оборвалась загрузка с Яндекса (окно, закрывшее поток само при перемотке, сюда не попадает)
                            String why = e.getClass().getSimpleName() + ": " + e.getMessage();
                            if (code >= 400 || resumes >= 6) {
                                Diag.add(store, "поток", "трек " + trackId + ": загрузка с Яндекса прервалась после " + (sent / 1024) + " КБ — " + why);
                                throw e;
                            }
                            resumes++;
                            try { in.close(); } catch (IOException ignored) { }
                            c.disconnect();
                            HttpURLConnection c2 = resume(trackId, link, base + sent, end, resumes);
                            if (c2 == null) {
                                Diag.add(store, "поток", "трек " + trackId + ": загрузка с Яндекса прервалась после " + (sent / 1024) + " КБ и не докачалась — " + why);
                                throw e;
                            }
                            if (resumes == 1) Diag.add(store, "поток", "трек " + trackId + ": обрыв после " + (sent / 1024) + " КБ (" + why + ") — докачиваю с того же места");
                            c = c2;
                            in = c.getInputStream();
                            continue;
                        }
                        if (n <= 0) break;
                        out.write(buf, 0, n);
                        sent += n;
                    }
                } finally {
                    in.close();
                    c.disconnect();
                }
            }
            out.flush();
            return;
        }
        Diag.add(store, "поток", "трек " + trackId + ": сервер Яндекса не отдал файл" + (lastErr != null ? " (" + lastErr + ")" : ""));
        send(out, 502, "text/plain", "stream failed".getBytes(), null);
    }

    /** Докачка после обрыва: тот же файл с нужного байта (при необходимости — со свежей ссылкой). link[0] обновляется. */
    private HttpURLConnection resume(String trackId, String[] link, long from, long end, int n) {
        for (int k = 0; k < 3; k++) {
            try { Thread.sleep(300L * n + 500L * k); } catch (InterruptedException e) { return null; }
            try {
                Map<String, String> h = new HashMap<>();
                h.put("Range", "bytes=" + from + "-" + (end >= 0 ? String.valueOf(end) : ""));
                h.put("Connection", "close");
                HttpURLConnection c = get(link[0], h, 45000);
                int code = c.getResponseCode();
                String cr = nz(c.getHeaderField("Content-Range"), "");
                if (code == 206 && cr.startsWith("bytes " + from + "-")) return c;
                c.disconnect();
                if (code == 403 || code == 404 || code == 410) { String[] l2 = resolve(trackId, true); if (l2 != null) link[0] = l2[0]; }
            } catch (IOException e) {
                try { String[] l2 = resolve(trackId, true); if (l2 != null) link[0] = l2[0]; } catch (IOException ignored) { }
            }
        }
        return null;
    }

    // ------------------------------------------------------------------ NAS (сетевая папка)

    static final Pattern AUDIO = Pattern.compile("(?i).*\\.(mp3|flac|m4a|aac|ogg|oga|opus|wav|wma|mp4|webm)$");
    static final Pattern IMAGE = Pattern.compile("(?i)^(cover|folder|front|album|albumart.*)\\.(jpe?g|png)$");

    private Nas.Conn nasConn(String id) throws IOException {
        if (id == null || !id.matches("[a-z0-9]+")) throw new IOException("Нет такого подключения");
        String raw = store.get("nas." + id);
        if (raw == null || raw.isEmpty()) throw new IOException("Нет такого подключения");
        Nas.Conn c = Nas.Conn.parse(formParam(raw, "addr"));
        c.user = nz(formParam(raw, "user"));
        c.pass = nz(formParam(raw, "pass"));
        c.domain = nz(formParam(raw, "domain"));
        return c;
    }

    private java.util.List<String> nasIds() {
        java.util.List<String> ids = new java.util.ArrayList<>();
        for (String x : nz(store.get("nas.ids")).split(",")) if (!x.isEmpty()) ids.add(x);
        return ids;
    }

    private static String errText(Throwable e) {
        String m = e.getMessage();
        Throwable c = e.getCause();
        if (c != null && c.getMessage() != null && (m == null || !m.contains(c.getMessage()))) m = (m == null ? "" : m + ": ") + c.getMessage();
        return m == null ? e.getClass().getSimpleName() : m;
    }

    private void nasApi(Req r, OutputStream out) throws IOException {
        String json = "application/json; charset=utf-8";
        String body = new String(r.body, StandardCharsets.UTF_8);
        try {
            if (nas == null) throw new IOException("Сетевые папки недоступны в этой сборке");
            switch (r.path) {
                case "/api/nas/list": {
                    StringBuilder b = new StringBuilder("[");
                    int i = 0;
                    for (String id : nasIds()) {
                        String raw = nz(store.get("nas." + id));
                        if (i++ > 0) b.append(',');
                        b.append("{\"id\":").append(quote(id)).append(",\"name\":").append(quote(nz(formParam(raw, "name"))))
                                .append(",\"addr\":").append(quote(nz(formParam(raw, "addr"))))
                                .append(",\"user\":").append(quote(nz(formParam(raw, "user")))).append('}');
                    }
                    send(out, 200, json, b.append(']').toString().getBytes(StandardCharsets.UTF_8), null);
                    return;
                }
                case "/api/nas/save": {
                    String id = formParam(body, "id");
                    String old = id != null && id.matches("[a-z0-9]+") ? nz(store.get("nas." + id)) : "";
                    String pass = formParam(body, "pass");
                    if ((pass == null || pass.isEmpty()) && !old.isEmpty()) pass = formParam(old, "pass"); // пароль не меняли
                    String addr = nz(formParam(body, "addr")).trim();
                    Nas.Conn c = Nas.Conn.parse(addr);
                    c.user = nz(formParam(body, "user")).trim();
                    c.pass = nz(pass);
                    c.domain = nz(formParam(body, "domain")).trim();
                    nas.list(c, ""); // проверка: открывается ли папка
                    if (old.isEmpty()) {
                        id = Long.toString(System.currentTimeMillis(), 36);
                        java.util.List<String> ids = nasIds();
                        ids.add(id);
                        store.put("nas.ids", String.join(",", ids));
                    }
                    String name = nz(formParam(body, "name")).trim();
                    if (name.isEmpty()) name = c.host + " · " + c.share + (c.base.isEmpty() ? "" : "/" + c.base);
                    store.put("nas." + id, "name=" + enc(name) + "&addr=" + enc(addr) + "&user=" + enc(c.user)
                            + "&pass=" + enc(c.pass) + "&domain=" + enc(c.domain));
                    send(out, 200, json, ("{\"ok\":true,\"id\":" + quote(id) + "}").getBytes(StandardCharsets.UTF_8), null);
                    return;
                }
                case "/api/nas/delete": {
                    String id = nz(formParam(body, "id"));
                    java.util.List<String> ids = nasIds();
                    ids.remove(id);
                    store.put("nas.ids", String.join(",", ids));
                    store.put("nas." + id, "");
                    send(out, 200, json, "{\"ok\":true}".getBytes(), null);
                    return;
                }
                case "/api/nas/browse": {
                    Nas.Conn c = nasConn(r.param("id"));
                    String path = nz(r.param("p"));
                    java.util.List<Nas.Entry> list = nas.list(c, path);
                    java.util.List<Nas.Entry> dirs = new java.util.ArrayList<>(), files = new java.util.ArrayList<>();
                    String cover = null;
                    for (Nas.Entry e : list) {
                        if (e.dir) dirs.add(e);
                        else if (AUDIO.matcher(e.name).matches()) files.add(e);
                        else if (cover == null && IMAGE.matcher(e.name).matches()) cover = e.name;
                    }
                    java.util.Comparator<Nas.Entry> byName = (a, b) -> naturalCompare(a.name, b.name);
                    dirs.sort(byName);
                    files.sort(byName);
                    StringBuilder b = new StringBuilder("{\"dirs\":[");
                    for (int i = 0; i < dirs.size(); i++) b.append(i > 0 ? "," : "").append(quote(dirs.get(i).name));
                    b.append("],\"files\":[");
                    for (int i = 0; i < files.size(); i++)
                        b.append(i > 0 ? "," : "").append("{\"name\":").append(quote(files.get(i).name)).append(",\"size\":").append(files.get(i).size).append('}');
                    b.append("],\"cover\":").append(cover == null ? "null" : quote(cover)).append('}');
                    send(out, 200, json, b.toString().getBytes(StandardCharsets.UTF_8), null);
                    return;
                }
                case "/api/nas/scan": {
                    // все аудиофайлы в папке и подпапках (до 2000 файлов, глубина 8)
                    Nas.Conn c = nasConn(r.param("id"));
                    java.util.List<String> found = new java.util.ArrayList<>();
                    scan(c, nz(r.param("p")), 0, found);
                    StringBuilder b = new StringBuilder("{\"files\":[");
                    for (int i = 0; i < found.size(); i++) b.append(i > 0 ? "," : "").append(quote(found.get(i)));
                    send(out, 200, json, b.append("],\"limited\":").append(found.size() >= 2000).append('}').toString().getBytes(StandardCharsets.UTF_8), null);
                    return;
                }
            }
            send(out, 404, json, "{\"error\":\"unknown\"}".getBytes(), null);
        } catch (Exception e) {
            String m = errText(e);
            Diag.add(store, "NAS", r.path.substring(9) + ": " + m);
            send(out, 200, json, ("{\"error\":" + quote(m) + "}").getBytes(StandardCharsets.UTF_8), null);
        }
    }

    private void scan(Nas.Conn c, String path, int depth, java.util.List<String> found) throws IOException {
        if (depth > 8 || found.size() >= 2000) return;
        java.util.List<Nas.Entry> list = nas.list(c, path);
        list.sort((a, b) -> naturalCompare(a.name, b.name));
        for (Nas.Entry e : list) if (!e.dir && AUDIO.matcher(e.name).matches() && found.size() < 2000) found.add(path.isEmpty() ? e.name : path + "/" + e.name);
        for (Nas.Entry e : list) if (e.dir) scan(c, path.isEmpty() ? e.name : path + "/" + e.name, depth + 1, found);
    }

    /** Сортировка как в проводнике: «2 трек» раньше «10 трек». */
    static int naturalCompare(String a, String b) {
        Matcher ma = Pattern.compile("\\d+|\\D+").matcher(a.toLowerCase(Locale.ROOT)), mb = Pattern.compile("\\d+|\\D+").matcher(b.toLowerCase(Locale.ROOT));
        while (ma.find() && mb.find()) {
            String x = ma.group(), y = mb.group();
            int c;
            if (Character.isDigit(x.charAt(0)) && Character.isDigit(y.charAt(0))) {
                c = Long.compare(Long.parseLong(x.length() > 18 ? x.substring(0, 18) : x), Long.parseLong(y.length() > 18 ? y.substring(0, 18) : y));
            } else c = x.compareTo(y);
            if (c != 0) return c;
        }
        return a.length() - b.length();
    }

    static String audioMime(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".flac")) return "audio/flac";
        if (n.endsWith(".m4a") || n.endsWith(".mp4") || n.endsWith(".aac")) return "audio/mp4";
        if (n.endsWith(".ogg") || n.endsWith(".oga")) return "audio/ogg";
        if (n.endsWith(".opus")) return "audio/ogg";
        if (n.endsWith(".wav")) return "audio/wav";
        if (n.endsWith(".webm")) return "audio/webm";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    /** Файл из сетевой папки с поддержкой перемотки (Range). */
    private void nasFile(Req r, OutputStream out) throws IOException {
        String path = nz(r.param("p"));
        Nas.Conn c;
        long len;
        try {
            if (nas == null) throw new IOException("NAS недоступен");
            c = nasConn(r.param("id"));
            len = nas.length(c, path);
        } catch (Exception e) {
            Diag.add(store, "NAS", "файл " + path + ": " + errText(e));
            send(out, 404, "text/plain; charset=utf-8", errText(e).getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        long start = 0, end = len - 1;
        String range = r.headers.get("range");
        boolean partial = false;
        if (range != null) {
            Matcher m = Pattern.compile("bytes=(\\d*)-(\\d*)").matcher(range);
            if (m.find()) {
                if (!m.group(1).isEmpty()) start = Long.parseLong(m.group(1));
                if (!m.group(2).isEmpty()) end = Math.min(len - 1, Long.parseLong(m.group(2)));
                if (m.group(1).isEmpty() && !m.group(2).isEmpty()) { start = Math.max(0, len - Long.parseLong(m.group(2))); end = len - 1; }
                partial = true;
            }
        }
        if (start >= len && len > 0) {
            out.write(("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + len + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
            return;
        }
        long count = Math.max(0, end - start + 1);
        StringBuilder h = new StringBuilder();
        h.append(partial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n");
        h.append("Content-Type: ").append(audioMime(path)).append("\r\n");
        h.append("Accept-Ranges: bytes\r\nContent-Length: ").append(count).append("\r\n");
        if (partial) h.append("Content-Range: bytes ").append(start).append('-').append(end).append('/').append(len).append("\r\n");
        h.append("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
        out.write(h.toString().getBytes(StandardCharsets.ISO_8859_1));
        if ("HEAD".equals(r.method) || count == 0) { out.flush(); return; }
        try (InputStream in = nas.open(c, path, start)) {
            byte[] buf = new byte[65536];
            long left = count;
            while (left > 0) {
                int n = in.read(buf, 0, (int) Math.min(buf.length, left));
                if (n <= 0) break;
                out.write(buf, 0, n);
                left -= n;
            }
        }
        out.flush();
    }

    // ------------------------------------------------------------------ внешние файлы (Jamendo)

    /** Файл с разрешённого сайта через локальный сервер, с перемоткой (Range) — нужно визуализатору Webamp. */
    private void extFile(Req r, OutputStream out) throws IOException {
        String url = nz(r.param("u"));
        String host = url.replaceFirst("^(?i)https?://", "").replaceFirst("[/:?].*$", "").toLowerCase(Locale.ROOT);
        boolean allowed = url.matches("(?i)^https?://\\S+") && (host.equals("jamendo.com") || host.endsWith(".jamendo.com") || (url.startsWith(jamendoApi.replaceFirst("/v3.0$", "")) && !jamendoApi.startsWith("https://api.jamendo.com")));
        if (!allowed) { send(out, 403, "text/plain", "host not allowed".getBytes(), null); return; }
        Map<String, String> h = new HashMap<>();
        String range = r.headers.get("range");
        if (range != null) h.put("Range", range);
        HttpURLConnection c;
        int code;
        try {
            c = get(url, h, 30000);
            code = c.getResponseCode();
        } catch (IOException e) {
            Diag.add(store, "Jamendo", "поток: " + errText(e));
            send(out, 502, "text/plain; charset=utf-8", errText(e).getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        StringBuilder head = new StringBuilder("HTTP/1.1 ").append(code).append(code == 206 ? " Partial Content" : code < 400 ? " OK" : " Error").append("\r\n");
        String type = c.getContentType();
        head.append("Content-Type: ").append(type == null || type.startsWith("text/") && code < 400 ? "audio/mpeg" : type).append("\r\n");
        for (String k : new String[]{"Content-Length", "Content-Range", "Accept-Ranges"}) {
            String v = c.getHeaderField(k);
            if (v != null) head.append(k).append(": ").append(v).append("\r\n");
        }
        head.append("Cache-Control: no-store\r\nConnection: close\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
        InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream();
        if (in != null) {
            byte[] buf = new byte[65536];
            int n;
            try { while ((n = in.read(buf)) > 0) out.write(buf, 0, n); } finally { in.close(); c.disconnect(); }
        }
        out.flush();
    }

    // ------------------------------------------------------------------ радио

    /** Ссылка на плейлист (.m3u/.pls) → первая ссылка на поток в нём. */
    private String resolvePlaylist(String url, String type, byte[] body) {
        String t = new String(body, StandardCharsets.UTF_8);
        for (String line : t.split("[\\r\\n]+")) {
            line = line.trim();
            if (line.matches("(?i)^File\\d+=.*")) line = line.substring(line.indexOf('=') + 1).trim();
            if (line.matches("(?i)^https?://\\S+$")) return line;
        }
        return null;
    }

    private static boolean isPlaylist(String url, String type) {
        String u = url.toLowerCase(Locale.ROOT), t = type == null ? "" : type.toLowerCase(Locale.ROOT);
        return u.matches(".*\\.(m3u8?|pls)(\\?.*)?$") && !t.startsWith("audio/") || t.contains("mpegurl") || t.contains("scpls");
    }

    // ------------------------------------------------------------------ HLS (Radio Record и др.)

    static final class Hls {
        String url;          // адрес медиаплейлиста (после выбора варианта)
        int target = 6;
        long firstSeq;
        java.util.List<String> segments = new java.util.ArrayList<>();
        String artist, title;
    }

    /** Загрузить плейлист HLS; мастер-плейлист разворачивается в вариант с наибольшим битрейтом. */
    Hls hlsLoad(String url, int depth) throws IOException {
        HttpURLConnection c = get(url, null, 30000);
        int code = c.getResponseCode();
        if (code >= 400) { c.disconnect(); throw new IOException("HTTP " + code + (code == 404 ? " (не вещает)" : "")); }
        String finalUrl = c.getURL().toString();
        String body = new String(readAll(c.getInputStream()), StandardCharsets.UTF_8);
        c.disconnect();
        if (!body.contains("#EXTM3U")) throw new IOException("не плейлист HLS");
        String[] lines = body.split("\\r?\\n");
        if (body.contains("#EXT-X-STREAM-INF")) {
            if (depth > 2) throw new IOException("слишком много вложенных плейлистов");
            long best = -1;
            String pick = null;
            for (int i = 0; i < lines.length - 1; i++) {
                if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
                Matcher m = Pattern.compile("BANDWIDTH=(\\d+)").matcher(lines[i]);
                long bw = m.find() ? Long.parseLong(m.group(1)) : 0;
                String next = lines[i + 1].trim();
                if (!next.isEmpty() && !next.startsWith("#") && bw > best) { best = bw; pick = next; }
            }
            if (pick == null) throw new IOException("в HLS нет вариантов потока");
            return hlsLoad(new URL(new URL(finalUrl), pick).toString(), depth + 1);
        }
        Hls hl = new Hls();
        hl.url = finalUrl;
        for (String l : lines) {
            l = l.trim();
            if (l.startsWith("#EXT-X-TARGETDURATION:")) try { hl.target = Integer.parseInt(l.substring(22).trim()); } catch (NumberFormatException ignored) { }
            else if (l.startsWith("#EXT-X-MEDIA-SEQUENCE:")) try { hl.firstSeq = Long.parseLong(l.substring(22).trim()); } catch (NumberFormatException ignored) { }
            else if (l.startsWith("#EXT-X-DATERANGE") || l.startsWith("#EXTINF")) {
                Matcher a = Pattern.compile("X-ARTIST=\"([^\"]*)\"").matcher(l), t = Pattern.compile("X-TITLE=\"([^\"]*)\"").matcher(l);
                if (a.find()) hl.artist = a.group(1);
                if (t.find()) hl.title = t.group(1);
                Matcher st = Pattern.compile("title=\"([^\"]*)\"").matcher(l);
                if (hl.title == null && st.find()) hl.title = st.group(1);
            } else if (!l.isEmpty() && !l.startsWith("#")) {
                hl.segments.add(new URL(new URL(finalUrl), l).toString());
            }
        }
        if (hl.segments.isEmpty()) throw new IOException("в HLS нет сегментов");
        return hl;
    }

    /** Пропустить ID3-заголовок в начале сегмента AAC/MP3 («упакованное аудио» HLS). */
    static int id3Skip(byte[] b) {
        if (b.length > 10 && b[0] == 'I' && b[1] == 'D' && b[2] == '3') {
            int size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
            int skip = 10 + size + ((b[5] & 0x10) != 0 ? 10 : 0);
            return Math.min(skip, b.length);
        }
        return 0;
    }

    /** HLS → непрерывный поток: сегменты AAC/MP3 склеиваются по мере появления. */
    private void hls(Req r, OutputStream out, String url) throws IOException {
        Hls hl;
        try {
            hl = hlsLoad(url, 0);
        } catch (Exception e) {
            Diag.add(store, "радио", url + ": " + errText(e));
            send(out, 502, "text/plain; charset=utf-8", errText(e).getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        String first = hl.segments.get(0).toLowerCase(Locale.ROOT);
        if (first.matches(".*\\.(ts|mp4|m4s)(\\?.*)?$")) {
            Diag.add(store, "радио", url + ": HLS с видеоконтейнером (" + first.replaceAll(".*\\.", "") + ") не поддерживается");
            send(out, 415, "text/plain; charset=utf-8", "Этот формат HLS не поддерживается".getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        String type = first.matches(".*\\.mp3(\\?.*)?$") ? "audio/mpeg" : "audio/aac";
        out.write(("HTTP/1.1 200 OK\r\nContent-Type: " + type + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
        // начинаем с последних 3 сегментов (как обычные плееры), дальше — только новые
        long next = hl.firstSeq + Math.max(0, hl.segments.size() - 3);
        String key = r.param("u");
        int errors = 0;
        while (running) {
            if (hl.artist != null || hl.title != null)
                radioTitles.put(key, (hl.artist != null && !hl.artist.isEmpty() ? hl.artist + " - " : "") + nz(hl.title));
            for (int i = 0; i < hl.segments.size(); i++) {
                long seq = hl.firstSeq + i;
                if (seq < next) continue;
                byte[] b;
                try {
                    HttpURLConnection c = get(hl.segments.get(i), null, 30000);
                    b = readAll(c.getInputStream());
                    c.disconnect();
                    errors = 0;
                } catch (IOException e) {
                    if (++errors > 5) return;
                    continue;
                }
                int skip = id3Skip(b);
                if (b.length > skip + 188 && b[skip] == 0x47 && b[skip + 188] == 0x47) {
                    // внутри MPEG-TS, а не чистый AAC/MP3 — браузерный плеер такое не играет
                    Diag.add(store, "радио", url + ": HLS в контейнере MPEG-TS не поддерживается");
                    return;
                }
                out.write(b, skip, b.length - skip); // клиент закрыл — SocketException завершит поток
                out.flush();
                next = seq + 1;
            }
            try { Thread.sleep(Math.max(1000, hl.target * 500L)); } catch (InterruptedException e) { return; }
            try {
                hl = hlsLoad(hl.url, 2);
                if (next < hl.firstSeq) next = hl.firstSeq; // отстали — догоняем
            } catch (Exception e) {
                if (++errors > 5) return;
            }
        }
    }

    /** Проверка станции: в эфире ли, название, формат; для плейлистов — адрес потока. */
    String radioCheck(String url) {
        if (url == null || !url.matches("(?i)^https?://\\S+")) return "{\"ok\":false,\"error\":\"Нужна ссылка http(s)://\"}";
        long t = System.currentTimeMillis();
        if (url.toLowerCase(Locale.ROOT).matches(".*\\.m3u8(\\?.*)?$")) {
            try {
                Hls hl = hlsLoad(url, 0);
                String seg = hl.segments.get(0).toLowerCase(Locale.ROOT);
                if (seg.matches(".*\\.(ts|mp4|m4s)(\\?.*)?$")) return "{\"ok\":false,\"error\":\"формат HLS не поддерживается\"}";
                return "{\"ok\":true,\"code\":200,\"type\":\"HLS\",\"name\":null,\"bitrate\":null,\"ms\":" + (System.currentTimeMillis() - t) + "}";
            } catch (Exception e) {
                return "{\"ok\":false,\"error\":" + quote(errText(e)) + "}";
            }
        }
        HttpURLConnection c = null;
        try {
            Map<String, String> h = new HashMap<>();
            h.put("Icy-MetaData", "1");
            c = get(url, h, 8000);
            int code = c.getResponseCode();
            String type = c.getContentType();
            if (code >= 400) return "{\"ok\":false,\"code\":" + code + ",\"error\":" + quote(code == 404 ? "не вещает (канал не найден на сервере)" : "HTTP " + code) + "}";
            String stream = url;
            if (isPlaylist(url, type)) {
                byte[] b = readAll(c.getInputStream());
                stream = resolvePlaylist(url, type, b);
                if (stream == null) return "{\"ok\":false,\"error\":\"В плейлисте нет ссылки на поток\"}";
                c.disconnect();
                return radioCheck(stream).replaceFirst("^\\{", "{\"stream\":" + quote(stream) + ",");
            }
            String name = c.getHeaderField("icy-name");
            String br = c.getHeaderField("icy-br");
            return "{\"ok\":true,\"code\":" + code + ",\"type\":" + quote(nz(type)) + ",\"name\":" + (name == null ? "null" : quote(name))
                    + ",\"bitrate\":" + (br == null ? "null" : quote(br)) + ",\"ms\":" + (System.currentTimeMillis() - t) + "}";
        } catch (Exception e) {
            return "{\"ok\":false,\"error\":" + quote("нет связи: " + errText(e)) + "}";
        } finally {
            if (c != null) c.disconnect();
        }
    }

    /**
     * Поток радиостанции через локальный сервер: тот же адрес, что и у интерфейса (нужно визуализатору Webamp),
     * обычный http разрешён, а из ICY-метаданных вынимается «сейчас играет».
     */
    private void radio(Req r, OutputStream out) throws IOException {
        String url = r.param("u");
        if (url == null || !url.matches("(?i)^https?://\\S+")) { send(out, 400, "text/plain", "bad url".getBytes(), null); return; }
        if (url.toLowerCase(Locale.ROOT).matches(".*\\.m3u8(\\?.*)?$")) { hls(r, out, url); return; }
        Map<String, String> h = new HashMap<>();
        h.put("Icy-MetaData", "1");
        HttpURLConnection c;
        int code;
        try {
            try {
                c = get(url, h, 30000);
                code = c.getResponseCode();
            } catch (javax.net.ssl.SSLException e) {
                // некоторые серверы (hostingradio.ru…) рвут защищённое соединение с Java — пробуем тот же поток по http
                if (!url.regionMatches(true, 0, "https://", 0, 8)) throw e;
                String plain = "http://" + url.substring(8);
                c = get(plain, h, 30000);
                code = c.getResponseCode();
                if (code >= 400) throw e;
                url = plain;
            }
            if (code < 400 && isPlaylist(url, c.getContentType())) {
                String s = resolvePlaylist(url, c.getContentType(), readAll(c.getInputStream()));
                c.disconnect();
                if (s == null) throw new IOException("в плейлисте нет потока");
                c = get(s, h, 30000);
                code = c.getResponseCode();
            }
        } catch (Exception e) {
            Diag.add(store, "радио", url + ": " + errText(e));
            send(out, 502, "text/plain; charset=utf-8", errText(e).getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        if (code >= 400) {
            Diag.add(store, "радио", url + ": HTTP " + code + (code == 404 ? " (не вещает)" : ""));
            send(out, 404, "text/plain; charset=utf-8", ("HTTP " + code).getBytes(StandardCharsets.UTF_8), null);
            c.disconnect();
            return;
        }
        String type = c.getContentType();
        if (type == null || !type.startsWith("audio/") && !type.contains("ogg") && !type.contains("aac")) type = "audio/mpeg";
        int metaint = 0;
        try { metaint = Integer.parseInt(nz(c.getHeaderField("icy-metaint"), "0")); } catch (NumberFormatException ignored) { }
        out.write(("HTTP/1.1 200 OK\r\nContent-Type: " + type + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.ISO_8859_1));
        try (InputStream in = new BufferedInputStream(c.getInputStream(), 65536)) {
            byte[] buf = new byte[16384];
            if (metaint <= 0) {
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            } else {
                // звук metaint байт → 1 байт длины (×16) → метаданные «StreamTitle='…';»
                while (true) {
                    int left = metaint;
                    while (left > 0) {
                        int n = in.read(buf, 0, Math.min(buf.length, left));
                        if (n <= 0) return;
                        out.write(buf, 0, n);
                        left -= n;
                    }
                    int lenByte = in.read();
                    if (lenByte < 0) return;
                    int mlen = lenByte * 16;
                    if (mlen > 0) {
                        byte[] meta = new byte[mlen];
                        int off = 0;
                        while (off < mlen) {
                            int n = in.read(meta, off, mlen - off);
                            if (n <= 0) return;
                            off += n;
                        }
                        String ms = new String(meta, StandardCharsets.UTF_8);
                        Matcher m = Pattern.compile("StreamTitle='(.*?)';").matcher(ms);
                        if (m.find()) radioTitles.put(r.param("u"), m.group(1).trim());
                    }
                }
            }
        } finally {
            c.disconnect();
        }
    }

    // ------------------------------------------------------------------ самодиагностика

    static String nz(String s) { return s == null ? "" : s; }
    static String nz(String s, String d) { return s == null || s.isEmpty() ? d : s; }

    /** Время запроса к адресу или текст ошибки. */
    private String probe(String method, String url, Map<String, String> h) {
        long t = System.currentTimeMillis();
        try {
            Resp res = http(method, url, null, null, h, null);
            return (res.code < 400 ? "ok" : "HTTP " + res.code) + ", " + (System.currentTimeMillis() - t) + " мс";
        } catch (Throwable e) {
            return "ОШИБКА: " + e + " (" + (System.currentTimeMillis() - t) + " мс)";
        }
    }

    /** Полная самодиагностика (сетевые запросы — вызывается не из главного потока). */
    String selfTest(String trackId) { return selfTest(trackId, null); }

    /** part — одна часть проверки (для шкалы прогресса): head, yandex, nas, radio, updates, journal; null — всё сразу. */
    String selfTest(String trackId, String part) {
        StringBuilder sb = new StringBuilder();
        boolean all = part == null || part.isEmpty();
        if (all || part.equals("head")) {
        sb.append("Qwidamp ").append(appVersion).append('\n');
        try {
            if (deviceInfo != null) sb.append(deviceInfo.call());
        } catch (Exception e) {
            sb.append("Устройство: ошибка — ").append(e).append('\n');
        }
        sb.append("Время: ").append(Diag.now(System.currentTimeMillis())).append("\n");
        }

        if (all || part.equals("yandex")) {
        sb.append("\n— Яндекс Музыка\n");
        String token = store.get("token");
        boolean logged = token != null && !token.isEmpty();
        sb.append("Вход: ").append(logged ? "выполнен" : "НЕ ВЫПОЛНЕН").append('\n');
        String av = interceptor();
        sb.append("Защищённые соединения: ").append(av.isEmpty() ? "напрямую, без перехвата" : "ПРОВЕРЯЕТ АНТИВИРУС (" + av + ") — если треки перескакивают, добавьте Qwidamp в доверенные программы антивируса").append('\n');
        long t = System.currentTimeMillis();
        try {
            Resp res = http("GET", apiBase + "/account/status", null, null, authHeaders(null), null);
            String b = new String(res.body, StandardCharsets.UTF_8);
            sb.append("API (account/status): ").append(res.code == 200 ? "ok" : "HTTP " + res.code)
                    .append(", ").append(System.currentTimeMillis() - t).append(" мс");
            if (res.code == 401) sb.append(" — токен не принят, нужно войти заново");
            sb.append('\n');
            if (res.code == 200) {
                sb.append("Яндекс Плюс: ").append(b.matches("(?s).*\"hasPlus\"\\s*:\\s*true.*") ? "есть" : "НЕТ — Яндекс отдаёт только отрывки").append('\n');
                if (!b.contains("\"uid\"")) sb.append("Аккаунт: не определён (uid нет в ответе)\n");
            }
        } catch (Throwable e) {
            sb.append("API (account/status): ОШИБКА: ").append(e).append(" (").append(System.currentTimeMillis() - t).append(" мс)\n");
        }
        sb.append("Сервер входа (oauth.yandex.ru): ").append(probe("GET", oauthBase + "/", null)).append('\n');
        // корень сервера обложек отвечает 404 — значит, сервер доступен
        String cov = probe("GET", "https://avatars.yandex.net/get-music-content/", null);
        sb.append("Обложки (avatars.yandex.net): ").append(cov.matches("HTTP 4\\d\\d,.*") ? "ok (сервер отвечает)" + cov.replaceFirst("^HTTP 4\\d\\d", "") : cov).append('\n');
        if (trackId != null && trackId.matches("[0-9a-zA-Z:_\\-]+")) {
            t = System.currentTimeMillis();
            try {
                String[] link = resolve(trackId, true);
                String host = link[0].replaceFirst("^https?://", "").replaceFirst("/.*$", "");
                sb.append("Качество: выбрано ").append(nz(store.get("quality"), "hq")).append(", сейчас ").append(quality())
                        .append(metered != null && metered.getAsBoolean() ? " (мобильный интернет)" : "").append('\n');
                sb.append("Трек ").append(trackId).append(": ссылка получена (").append(link[2]).append(", ").append(link[3]).append(' ').append(link[4]).append(" кбит/с, ").append(link[1])
                        .append(", сервер ").append(host).append("), ").append(System.currentTimeMillis() - t).append(" мс\n");
                // три загрузки подряд, как при смене треков: так ловится антивирус, который пропускает только первый трек
                sb.append("Аудиопоток (3 загрузки подряд по 256 КБ):");
                for (int i = 0; i < 3; i++) {
                    t = System.currentTimeMillis();
                    try {
                        if (i > 0) link = resolve(trackId, true);
                        Map<String, String> h = new HashMap<>();
                        h.put("Range", "bytes=0-262143");
                        h.put("Connection", "close");
                        HttpURLConnection c = get(link[0], h, 90000);
                        int code = c.getResponseCode();
                        long got = 0;
                        try (InputStream in = code >= 400 ? c.getErrorStream() : c.getInputStream()) {
                            byte[] buf = new byte[65536]; int n;
                            while (in != null && (n = in.read(buf)) > 0) got += n;
                        }
                        c.disconnect();
                        sb.append(i == 0 ? " " : "; ").append(code == 206 || code == 200 ? "ok" : "ОШИБКА HTTP " + code).append(' ').append(got / 1024).append(" КБ за ").append(System.currentTimeMillis() - t).append(" мс");
                    } catch (Throwable e) {
                        sb.append(i == 0 ? " " : "; ").append("ОШИБКА ").append(e.getClass().getSimpleName()).append(": ").append(e.getMessage());
                    }
                }
                sb.append('\n');
            } catch (Throwable e) {
                sb.append("Трек ").append(trackId).append(": ОШИБКА: ").append(e.getMessage()).append('\n');
            }
        } else {
            sb.append("Трек: не проверялся (ничего не играет)\n");
        }
        }

        if (all || part.equals("nas")) {
        long t;
        sb.append("\n— Сетевые папки (NAS)\n");
        java.util.List<String> ids = nasIds();
        if (ids.isEmpty()) sb.append("Подключений нет\n");
        for (String id : ids) {
            t = System.currentTimeMillis();
            try {
                Nas.Conn c = nasConn(id);
                int n = nas == null ? 0 : nas.list(c, "").size();
                sb.append("smb://").append(c.host).append('/').append(c.share).append(c.base.isEmpty() ? "" : "/" + c.base)
                        .append(c.user.isEmpty() ? " (гость)" : " (с паролем)").append(": ok, ").append(n).append(" элементов, ")
                        .append(System.currentTimeMillis() - t).append(" мс\n");
            } catch (Throwable e) {
                sb.append("Подключение ").append(id).append(": ОШИБКА: ").append(errText(e)).append(" (").append(System.currentTimeMillis() - t).append(" мс)\n");
            }
        }

        }

        if (all || part.equals("radio")) {
        sb.append("\n— Радио\n");
        String rc = radioCheck("https://hls-01-radiorecord.hostingradio.ru/record-party/96/playlist.m3u8");
        sb.append("Радио Record (Party 24/7): ").append("true".equals(jsonRaw(rc, "ok")) ? "в эфире, " + nz(jsonRaw(rc, "ms")) + " мс" : nz(jsonStr(rc, "error"), "не вещает")).append('\n');

        }

        if (all || part.equals("updates")) {
        sb.append("\n— Обновления\n");
        sb.append("GitHub: ").append(probe("GET", githubApi + "/repos/anridro/qwidamp", null)).append('\n');
        sb.append("Автопроверка: ").append("0".equals(store.get("autoUpdate")) ? "выключена" : "раз в сутки").append('\n');
        sb.append("Канал: ").append("1".equals(store.get("betaUpdates")) ? "бета-версии" : "стабильные версии").append('\n');
        String checked = store.get("updateChecked");
        sb.append("Последняя проверка: ").append(checked == null || checked.isEmpty() ? "не было" : Diag.now(Long.parseLong(checked))).append('\n');

        }

        if (all || part.equals("journal")) {
        String crash = Diag.lastCrash(store);
        if (!crash.isEmpty()) sb.append("\n— Последний сбой приложения\n").append(crash).append('\n');
        java.util.List<String> log = Diag.lines(store);
        sb.append("\n— Журнал ошибок (").append(log.size()).append(", новые сверху)\n");
        for (int i = 0; i < Math.min(log.size(), 25); i++) sb.append(log.get(i)).append('\n');
        }
        return sb.toString();
    }

    // ------------------------------------------------------------------ обновления

    /** Последний выпуск на GitHub: {current, latest, newer, apkUrl, pageUrl, notes}. */
    String checkUpdate() {
        try {
            Map<String, String> h = new HashMap<>();
            h.put("Accept", "application/vnd.github+json");
            // бета-канал: самый свежий выпуск, включая бета-версии; обычный — только стабильные
            boolean beta = "1".equals(store.get("betaUpdates"));
            Resp res = http("GET", githubApi + "/repos/anridro/qwidamp/releases" + (beta ? "?per_page=1" : "/latest"), null, null, h, null);
            if (res.code != 200) throw new IOException("GitHub ответил HTTP " + res.code);
            String b = new String(res.body, StandardCharsets.UTF_8);
            String tag = nz(jsonStr(b, "tag_name"));
            String latest = tag.replaceFirst("^v", "");
            String page = nz(jsonStr(b, "html_url"), Diag.REPO + "/releases");
            String notes = nz(jsonStr(b, "body"));
            String apk = null;
            // файл обновления для своей платформы: на Android — .apk, на Windows — установщик -windows-setup.exe
            String ext = "windows".equals(platform) ? "-windows-setup\\.exe" : "\\.apk";
            Matcher m = Pattern.compile("\"browser_download_url\"\\s*:\\s*\"([^\"]+" + ext + ")\"").matcher(b);
            if (m.find()) apk = m.group(1);
            String cur = appVersion.replaceFirst(" .*$", "");
            boolean newer = !latest.isEmpty() && Diag.cmp(latest, cur) > 0;
            store.put("updateChecked", String.valueOf(System.currentTimeMillis()));
            return "{\"current\":" + quote(cur) + ",\"latest\":" + quote(latest) + ",\"newer\":" + newer
                    + ",\"apkUrl\":" + (apk == null ? "null" : quote(apk)) + ",\"pageUrl\":" + quote(page)
                    + ",\"notes\":" + quote(notes) + ",\"beta\":" + latest.contains("-") + "}";
        } catch (Throwable e) {
            Diag.add(store, "обновления", String.valueOf(e));
            return "{\"error\":" + quote("Не удалось проверить обновления: " + e.getMessage()) + "}";
        }
    }

    // ------------------------------------------------------------------ helpers

    static class Resp { int code; String type; byte[] body; }

    // ---- антивирус, который подменяет сертификаты (Касперский, ESET…): из-за него на Windows треки «перескакивают»
    private volatile String interceptor = null; // null — ещё не проверяли, "" — никто не перехватывает
    private static final Pattern AV = Pattern.compile("(?i)(kaspersky|eset|dr\\.?web|doctor web|avast|avg|bitdefender|norton|symantec|mcafee|sophos|fortinet|fortigate|trend micro|f-secure|comodo|panda|zscaler|netfilter|adguard)");
    String interceptor() {
        if (interceptor != null) return interceptor;
        String found = "";
        try {
            javax.net.ssl.HttpsURLConnection c = (javax.net.ssl.HttpsURLConnection) new URL(apiBase + "/").openConnection();
            c.setConnectTimeout(8000); c.setReadTimeout(8000); c.setRequestMethod("HEAD");
            c.connect();
            for (java.security.cert.Certificate cert : c.getServerCertificates()) {
                if (!(cert instanceof java.security.cert.X509Certificate)) continue;
                String dn = ((java.security.cert.X509Certificate) cert).getIssuerX500Principal().getName();
                Matcher m = AV.matcher(dn);
                if (m.find()) {
                    Matcher o = Pattern.compile("(?:^|,)O=([^,]+)").matcher(dn);
                    found = o.find() ? o.group(1).replace("\\", "") : m.group(1);
                    break;
                }
            }
            c.disconnect();
            interceptor = found;
            if (!found.isEmpty()) Diag.add(store, "сеть", "защищённые соединения проверяет антивирус: " + found + ". Если треки Яндекса перескакивают — добавьте Qwidamp в доверенные программы антивируса.");
        } catch (Exception e) { return ""; } // нет сети — проверим позже
        return found;
    }

    /** GET с переходами по адресам (301/302/303/307/308) вручную: Java на Windows не умеет 308,
     *  а Яндекс отдаёт ссылки на треки именно через 308 — из-за этого на Windows треки «перескакивали». */
    HttpURLConnection get(String url, Map<String, String> headers, int readTimeout) throws IOException {
        for (int i = 0; i < 8; i++) {
            HttpURLConnection c = open("GET", url, headers);
            c.setInstanceFollowRedirects(false);
            if (readTimeout > 0) c.setReadTimeout(readTimeout);
            int code = c.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String loc = c.getHeaderField("Location");
                c.disconnect();
                if (loc == null || loc.isEmpty()) throw new IOException("HTTP " + code + " без адреса перехода");
                url = new URL(new URL(url), loc).toString();
                continue;
            }
            return c;
        }
        throw new IOException("Слишком много переадресаций");
    }

    private HttpURLConnection open(String method, String url, Map<String, String> headers) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setRequestMethod(method);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setInstanceFollowRedirects(true);
        c.setRequestProperty("User-Agent", UA);
        if (headers != null) for (Map.Entry<String, String> e : headers.entrySet()) c.setRequestProperty(e.getKey(), e.getValue());
        return c;
    }

    Resp http(String method, String url, byte[] body, String contentType, Map<String, String> headers, Object unused) throws IOException {
        HttpURLConnection c = "GET".equals(method) ? get(url, headers, 0) : open(method, url, headers);
        if (body != null && !method.equals("GET")) {
            c.setDoOutput(true);
            if (contentType != null) c.setRequestProperty("Content-Type", contentType);
            try (OutputStream o = c.getOutputStream()) { o.write(body); }
        }
        Resp r = new Resp();
        r.code = c.getResponseCode();
        r.type = c.getContentType();
        InputStream in = r.code >= 400 ? c.getErrorStream() : c.getInputStream();
        r.body = in == null ? new byte[0] : readAll(in);
        c.disconnect();
        return r;
    }

    private static void send(OutputStream out, int code, String type, byte[] body, Map<String, String> extra) throws IOException {
        StringBuilder h = new StringBuilder();
        h.append("HTTP/1.1 ").append(code).append(code == 200 ? " OK" : " Status").append("\r\n");
        h.append("Content-Type: ").append(type).append("\r\n");
        h.append("Content-Length: ").append(body.length).append("\r\n");
        if (extra != null) for (Map.Entry<String, String> e : extra.entrySet()) h.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        h.append("Connection: close\r\n\r\n");
        out.write(h.toString().getBytes(StandardCharsets.UTF_8));
        out.write(body);
        out.flush();
    }

    static byte[] readAll(InputStream in) throws IOException {
        try (InputStream i = in) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int n;
            while ((n = i.read(buf)) > 0) b.write(buf, 0, n);
            return b.toByteArray();
        }
    }

    static String enc(String s) {
        try { return URLEncoder.encode(s, "UTF-8"); } catch (Exception e) { return s; }
    }

    /** Строковое значение ключа из JSON (без полноценного парсера — нам нужны единичные поля). */
    static String jsonStr(String json, String key) {
        // без регулярного выражения на значение: на длинном тексте (заметки к выпуску) оно падало со StackOverflowError
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*\"").matcher(json);
        if (!m.find()) return null;
        int i = m.end(), start = i;
        while (i < json.length()) {
            char ch = json.charAt(i);
            if (ch == '\\') i += 2;
            else if (ch == '"') return unescape(json.substring(start, i));
            else i++;
        }
        return null;
    }

    static String jsonRaw(String json, String key) {
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*([0-9a-z.\\-]+)").matcher(json);
        return m.find() ? m.group(1) : null;
    }

    static String unescape(String s) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char ch = s.charAt(i);
            if (ch == '\\' && i + 1 < s.length()) {
                char n = s.charAt(++i);
                switch (n) {
                    case 'n': b.append('\n'); break;
                    case 't': b.append('\t'); break;
                    case 'u':
                        if (i + 4 < s.length()) { b.append((char) Integer.parseInt(s.substring(i + 1, i + 5), 16)); i += 4; }
                        break;
                    default: b.append(n);
                }
            } else b.append(ch);
        }
        return b.toString();
    }

    static String quote(String s) {
        StringBuilder b = new StringBuilder("\"");
        for (char ch : s.toCharArray()) {
            if (ch == '"' || ch == '\\') b.append('\\').append(ch);
            else if (ch < 0x20) b.append(String.format("\\u%04x", (int) ch));
            else b.append(ch);
        }
        return b.append('"').toString();
    }

    static String xmlTag(String xml, String tag) {
        Matcher m = Pattern.compile("<" + tag + ">([^<]*)</" + tag + ">").matcher(xml);
        return m.find() ? m.group(1) : null;
    }

    static String md5(String s) {
        try {
            byte[] d = MessageDigest.getInstance("MD5").digest(s.getBytes(StandardCharsets.UTF_8));
            StringBuilder b = new StringBuilder();
            for (byte x : d) b.append(String.format("%02x", x));
            return b.toString();
        } catch (Exception e) { throw new RuntimeException(e); }
    }

    static String hmacB64(String key, String msg) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] d = mac.doFinal(msg.getBytes(StandardCharsets.UTF_8));
            return java.util.Base64.getEncoder().encodeToString(d);
        } catch (Exception e) { throw new RuntimeException(e); }
    }
}

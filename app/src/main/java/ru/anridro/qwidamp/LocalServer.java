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
    String cdnScheme = "https"; // меняется только в тестах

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
            serveAsset("index.html", out, extra);
            return;
        }
        boolean authed = secret.equals(r.cookie("yk"));
        if (p.startsWith("/api/") || p.startsWith("/stream/") || p.equals("/skin.wsz")) {
            if (!authed) { send(out, 403, "text/plain", "forbidden".getBytes(), null); return; }
            if (p.startsWith("/stream/")) { stream(r, out, p.substring(8)); return; }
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
        if (p.startsWith("/api/ym/")) {
            String url = apiBase + "/" + p.substring(8) + (r.query.isEmpty() ? "" : "?" + r.query);
            String ct = r.headers.get("content-type");
            Resp res = http(r.method, url, r.method.equals("GET") ? null : r.body, ct, authHeaders(null), null);
            send(out, res.code, res.type != null ? res.type : json, res.body, null);
            return;
        }
        send(out, 404, json, "{\"error\":\"unknown\"}".getBytes(), null);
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
    String[] resolve(String trackId, boolean force) throws IOException {
        String[] c = linkCache.get(trackId);
        if (!force && c != null && System.currentTimeMillis() - Long.parseLong(c[1]) < 10 * 60 * 1000) {
            return new String[]{c[0], c[2]};
        }
        String[] link = null;
        try {
            link = resolveDownloadInfo(trackId);
        } catch (IOException ignored) { }
        if (link == null) link = resolveFileInfo(trackId);
        if (link == null) throw new IOException("Трек недоступен");
        linkCache.put(trackId, new String[]{link[0], String.valueOf(System.currentTimeMillis()), link[1]});
        return link;
    }

    /** Классический способ: /tracks/{id}/download-info → XML → подпись get-mp3 (как в MarshalX). */
    private String[] resolveDownloadInfo(String trackId) throws IOException {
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
            if (br > bestRate) { bestRate = br; best = jsonStr(obj, "downloadInfoUrl"); }
        }
        if (best == null) return null;
        Resp x = http("GET", best, null, null, authHeaders(null), null);
        if (x.code != 200) return null;
        String xml = new String(x.body, StandardCharsets.UTF_8);
        String host = xmlTag(xml, "host"), path = xmlTag(xml, "path"), ts = xmlTag(xml, "ts"), s = xmlTag(xml, "s");
        if (host == null || path == null || ts == null || s == null) return null;
        String sign = md5(SIGN_SALT + path.substring(1) + s);
        return new String[]{cdnScheme + "://" + host + "/get-mp3/" + sign + "/" + ts + path, "audio/mpeg"};
    }

    /** Новый способ: /get-file-info с подписью десктопного клиента (raw — без шифрования). */
    private String[] resolveFileInfo(String trackId) throws IOException {
        String quality = "hq", codecs = "mp3,aac,he-aac", transport = "raw";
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
        String codec = jsonStr(body, "codec");
        String mime = codec != null && codec.contains("aac") ? "audio/aac" : "audio/mpeg";
        if (codec != null && codec.endsWith("mp4")) mime = "audio/mp4";
        return new String[]{u, mime};
    }

    private void stream(Req r, OutputStream out, String trackId) throws IOException {
        trackId = URLDecoder.decode(trackId, "UTF-8");
        if (!trackId.matches("[0-9a-zA-Z:_\\-]+")) { send(out, 400, "text/plain", "bad id".getBytes(), null); return; }
        String[] link;
        try {
            link = resolve(trackId, false);
        } catch (IOException e) {
            send(out, 404, "text/plain; charset=utf-8", e.getMessage().getBytes(StandardCharsets.UTF_8), null);
            return;
        }
        for (int attempt = 0; attempt < 2; attempt++) {
            Map<String, String> h = new HashMap<>();
            String range = r.headers.get("range");
            if (range != null) h.put("Range", range);
            HttpURLConnection c = open("GET", link[0], h);
            int code = c.getResponseCode();
            if ((code == 403 || code == 410 || code == 404) && attempt == 0) {
                c.disconnect();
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
                try {
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                } finally {
                    in.close();
                    c.disconnect();
                }
            }
            out.flush();
            return;
        }
        send(out, 502, "text/plain", "stream failed".getBytes(), null);
    }

    // ------------------------------------------------------------------ helpers

    static class Resp { int code; String type; byte[] body; }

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
        HttpURLConnection c = open(method, url, headers);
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
        Matcher m = Pattern.compile("\"" + Pattern.quote(key) + "\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").matcher(json);
        if (!m.find()) return null;
        return unescape(m.group(1));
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

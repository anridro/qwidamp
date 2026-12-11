package ru.anridro.qwidamp.desktop;

import java.awt.Desktop;
import java.awt.Image;
import java.awt.MenuItem;
import java.awt.PopupMenu;
import java.awt.SystemTray;
import java.awt.Toolkit;
import java.awt.TrayIcon;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Properties;

import ru.anridro.qwidamp.Diag;
import ru.anridro.qwidamp.LocalServer;
import ru.anridro.qwidamp.SmbNas;

/**
 * Qwidamp для Windows. Запускает тот же сервер приложения, что и на Android
 * (Яндекс Музыка, NAS, радио, Jamendo, самодиагностика, обновления), и открывает интерфейс
 * в окне Microsoft Edge в режиме приложения — без адресной строки и вкладок.
 * Закрыли окно — программа завершается.
 */
public final class DesktopMain {
    static final int PORT = 38457;
    static final String REPO_DOWNLOADS = "https://github.com/anridro/qwidamp/releases/download/";

    static File dataDir;
    static LocalServer server;
    static PropStore store;
    static String url;
    static String browserPath;
    static volatile Process browser;
    static volatile long browserStarted;
    static volatile long lastPing = System.currentTimeMillis();
    static TrayIcon tray;
    static String trustInfo = "";

    /**
     * Сертификаты: Java по умолчанию верит только своему списку, а антивирусы (Касперский, ESET и др.),
     * проверяя защищённые соединения, подставляют свой сертификат из хранилища Windows. Тогда Edge работает,
     * а Java не может открыть ни Яндекс, ни поток. Доверяем обоим спискам: своему и Windows.
     */
    static String installTrust() {
        try {
            java.util.List<javax.net.ssl.X509TrustManager> tms = new ArrayList<>();
            javax.net.ssl.TrustManagerFactory def = javax.net.ssl.TrustManagerFactory.getInstance(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm());
            def.init((java.security.KeyStore) null);
            for (javax.net.ssl.TrustManager t : def.getTrustManagers()) if (t instanceof javax.net.ssl.X509TrustManager) tms.add((javax.net.ssl.X509TrustManager) t);
            String win = "нет";
            if (System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win")) {
                try {
                    java.security.KeyStore ks = java.security.KeyStore.getInstance("Windows-ROOT");
                    ks.load(null, null);
                    javax.net.ssl.TrustManagerFactory wf = javax.net.ssl.TrustManagerFactory.getInstance(javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm());
                    wf.init(ks);
                    for (javax.net.ssl.TrustManager t : wf.getTrustManagers()) if (t instanceof javax.net.ssl.X509TrustManager) tms.add((javax.net.ssl.X509TrustManager) t);
                    win = ks.size() + " шт.";
                } catch (Exception e) { win = "ошибка: " + e; }
            }
            final java.util.List<javax.net.ssl.X509TrustManager> all = tms;
            javax.net.ssl.X509TrustManager both = new javax.net.ssl.X509TrustManager() {
                @Override public void checkClientTrusted(java.security.cert.X509Certificate[] c, String a) throws java.security.cert.CertificateException {
                    java.security.cert.CertificateException last = null;
                    for (javax.net.ssl.X509TrustManager t : all) { try { t.checkClientTrusted(c, a); return; } catch (java.security.cert.CertificateException e) { last = e; } }
                    throw last != null ? last : new java.security.cert.CertificateException("нет списка сертификатов");
                }
                @Override public void checkServerTrusted(java.security.cert.X509Certificate[] c, String a) throws java.security.cert.CertificateException {
                    java.security.cert.CertificateException last = null;
                    for (javax.net.ssl.X509TrustManager t : all) { try { t.checkServerTrusted(c, a); return; } catch (java.security.cert.CertificateException e) { last = e; } }
                    throw last != null ? last : new java.security.cert.CertificateException("нет списка сертификатов");
                }
                @Override public java.security.cert.X509Certificate[] getAcceptedIssuers() {
                    java.util.List<java.security.cert.X509Certificate> l = new ArrayList<>();
                    for (javax.net.ssl.X509TrustManager t : all) l.addAll(java.util.Arrays.asList(t.getAcceptedIssuers()));
                    return l.toArray(new java.security.cert.X509Certificate[0]);
                }
            };
            javax.net.ssl.SSLContext ctx = javax.net.ssl.SSLContext.getInstance("TLS");
            ctx.init(null, new javax.net.ssl.TrustManager[]{both}, null);
            javax.net.ssl.SSLContext.setDefault(ctx);
            javax.net.ssl.HttpsURLConnection.setDefaultSSLSocketFactory(ctx.getSocketFactory());
            return "Сертификаты: Java + Windows (" + win + ")";
        } catch (Exception e) {
            return "Сертификаты: только Java (" + e + ")";
        }
    }

    static String proxyInfo() {
        try {
            java.util.List<java.net.Proxy> l = java.net.ProxySelector.getDefault().select(new URI("https://api.music.yandex.net/"));
            return "Прокси: " + (l.isEmpty() || l.get(0).type() == java.net.Proxy.Type.DIRECT ? "нет (напрямую)" : l.get(0).toString());
        } catch (Exception e) { return "Прокси: ?"; }
    }

    public static void main(String[] args) throws Exception {
        // как Edge: через прокси Windows и с доверием к сертификатам из хранилища Windows
        System.setProperty("java.net.useSystemProxies", "true");
        // без повторного использования соединений: антивирусы с проверкой HTTPS рвут «простаивающие» соединения,
        // и после первого трека всё переставало играть
        System.setProperty("http.keepAlive", "false");
        trustInfo = installTrust();
        String local = System.getenv("LOCALAPPDATA");
        dataDir = new File(local != null ? local : System.getProperty("user.home"), local != null ? "Qwidamp" : ".qwidamp");
        dataDir.mkdirs();
        String version = version();

        // одна копия программы: вторая просто открывает окно первой
        File urlFile = new File(dataDir, "url.txt");
        FileChannel ch = new RandomAccessFile(new File(dataDir, "lock"), "rw").getChannel();
        FileLock lock = ch.tryLock();
        browserPath = findBrowser();
        if (lock == null) {
            String u = urlFile.exists() ? new String(Files.readAllBytes(urlFile.toPath()), StandardCharsets.UTF_8).trim() : null;
            if (u != null && !u.isEmpty()) { url = u; openWindow(); }
            return;
        }

        store = new PropStore(new File(dataDir, "settings.properties"));
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try { Diag.crash(store, version + " · " + System.getProperty("os.name"), e); } catch (Throwable ignored) { }
        });
        server = new LocalServer(store, name -> DesktopMain.class.getResourceAsStream("/web/" + name), dataDir);
        server.platform = "windows";
        server.appVersion = version + " (Windows)";
        server.nas = new SmbNas();
        server.metered = () -> false;
        server.deviceInfo = () -> "Устройство: " + System.getProperty("os.name") + " " + System.getProperty("os.version")
                + " (" + System.getProperty("os.arch") + "), Java " + System.getProperty("java.version") + "\n"
                + "Окно: " + (browserPath == null ? "браузер по умолчанию" : browserPath) + "\n"
                + "Папка данных: " + dataDir + "\n"
                + trustInfo + "\n" + proxyInfo() + "\n";
        server.nativeCall = DesktopMain::nativeCall;
        int port = server.start(PORT);
        url = "http://127.0.0.1:" + port + "/?k=" + server.getSecret();
        Files.write(urlFile.toPath(), url.getBytes(StandardCharsets.UTF_8));

        setupTray();
        openWindow();
        watchdog();
    }

    static String version() {
        String v = DesktopMain.class.getPackage().getImplementationVersion();
        return v == null || v.isEmpty() ? "dev" : v;
    }

    // ------------------------------------------------------------------ окно

    /** Edge (есть в каждой Windows 10/11), иначе Chrome; на Linux — Chromium (для проверки). */
    static String findBrowser() {
        List<String> c = new ArrayList<>();
        String pf86 = System.getenv("ProgramFiles(x86)"), pf = System.getenv("ProgramFiles"), la = System.getenv("LOCALAPPDATA");
        for (String base : new String[]{pf86, pf, la}) {
            if (base == null) continue;
            c.add(base + "\\Microsoft\\Edge\\Application\\msedge.exe");
        }
        for (String base : new String[]{pf, pf86, la}) {
            if (base == null) continue;
            c.add(base + "\\Google\\Chrome\\Application\\chrome.exe");
        }
        c.add("/usr/bin/microsoft-edge");
        c.add("/usr/bin/google-chrome");
        c.add("/usr/bin/chromium");
        c.add("/usr/bin/chromium-browser");
        String env = System.getenv("QWIDAMP_BROWSER");
        if (env != null) c.add(0, env);
        for (String p : c) if (new File(p).isFile()) return p;
        return null;
    }

    static synchronized void openWindow() {
        try {
            if (browserPath == null) { openExternal(url); return; }
            File profile = new File(dataDir, "window");
            boolean first = !profile.exists();
            List<String> cmd = new ArrayList<>();
            cmd.add(browserPath);
            cmd.add("--app=" + url);
            cmd.add("--user-data-dir=" + profile.getAbsolutePath());
            cmd.add("--no-first-run");
            cmd.add("--no-default-browser-check");
            cmd.add("--autoplay-policy=no-user-gesture-required");
            cmd.add("--disable-background-timer-throttling");
            cmd.add("--disable-renderer-backgrounding");
            cmd.add("--disable-backgrounding-occluded-windows");
            cmd.add("--disable-features=Translate,msEdgeSidebarV2,msHubApps,EdgeCollections");
            // размер и положение окна запоминаем сами: Edge сохраняет их только при обычном закрытии,
            // а при выходе из программы (кнопка «Выход», трей) окно закрывается принудительно
            String[] g = nz(store == null ? null : store.get("winGeom")).split(",");
            if (g.length == 5 && String.join(",", g).matches("-?\\d+,-?\\d+,\\d+,\\d+,[01]")) {
                int x = Integer.parseInt(g[0]), y = Integer.parseInt(g[1]);
                int w = Math.max(320, Integer.parseInt(g[2])), h = Math.max(300, Integer.parseInt(g[3]));
                cmd.add("--window-size=" + w + "," + h);
                if (onScreen(x, y, w, h)) cmd.add("--window-position=" + x + "," + y);
                if ("1".equals(g[4])) cmd.add("--start-maximized");
            } else if (first) cmd.add("--window-size=460,1000");
            // для автоматической проверки при сборке (например, --remote-debugging-port)
            String extra = System.getenv("QWIDAMP_BROWSER_ARGS");
            if (extra != null) for (String a : extra.trim().split("\\s+")) if (!a.isEmpty()) cmd.add(a);
            browser = new ProcessBuilder(cmd).redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            browserStarted = System.currentTimeMillis();
            final Process p = browser;
            Thread t = new Thread(() -> {
                try { p.waitFor(); } catch (InterruptedException ignored) { }
                // окно закрыли (процесс жил дольше 10 с — значит, это было наше окно, а не передача уже открытому браузеру)
                if (p == browser && System.currentTimeMillis() - browserStarted > 10_000) exit();
            }, "window");
            t.setDaemon(true);
            t.start();
        } catch (Exception e) {
            if (store != null) Diag.add(store, "окно", String.valueOf(e));
            openExternal(url);
        }
    }

    static String nz(String s) { return s == null ? "" : s; }

    /** Окно хотя бы на 100×60 точек попадает на один из мониторов (монитор могли отключить). */
    static boolean onScreen(int x, int y, int w, int h) {
        try {
            for (java.awt.GraphicsDevice d : java.awt.GraphicsEnvironment.getLocalGraphicsEnvironment().getScreenDevices()) {
                java.awt.Rectangle r = d.getDefaultConfiguration().getBounds().intersection(new java.awt.Rectangle(x, y, w, h));
                if (r.width >= 100 && r.height >= 60) return true;
            }
            return false;
        } catch (Throwable e) {
            return true; // список мониторов недоступен — доверяем сохранённому положению
        }
    }

    /** Окно закрыто, а процесс браузера остался жить — завершаемся, если интерфейс давно не отвечал. */
    static void watchdog() {
        long tick = System.currentTimeMillis();
        while (true) {
            try { Thread.sleep(5000); } catch (InterruptedException e) { return; }
            long now = System.currentTimeMillis();
            boolean justWoke = now - tick > 15_000; // компьютер спал — не считаем это молчанием интерфейса
            tick = now;
            if (justWoke) { lastPing = now; continue; }
            if (browserPath != null && now - lastPing > 90_000) exit();
        }
    }

    static void exit() {
        try {
            Process p = browser;
            if (p != null) {
                p.descendants().forEach(ProcessHandle::destroy);
                p.destroy();
            }
        } catch (Throwable ignored) { }
        try { if (tray != null) SystemTray.getSystemTray().remove(tray); } catch (Throwable ignored) { }
        try { server.stop(); } catch (Throwable ignored) { }
        System.exit(0);
    }

    static void openExternal(String u) {
        try {
            if (Desktop.isDesktopSupported() && Desktop.getDesktop().isSupported(Desktop.Action.BROWSE)) {
                Desktop.getDesktop().browse(new URI(u));
                return;
            }
        } catch (Exception ignored) { }
        try {
            String os = System.getProperty("os.name").toLowerCase(Locale.ROOT);
            if (os.contains("win")) new ProcessBuilder("rundll32", "url.dll,FileProtocolHandler", u).start();
            else new ProcessBuilder("xdg-open", u).start();
        } catch (IOException e) {
            if (store != null) Diag.add(store, "ссылка", String.valueOf(e));
        }
    }

    // ------------------------------------------------------------------ значок у часов

    static void setupTray() {
        try {
            if (!SystemTray.isSupported()) return;
            Image img = Toolkit.getDefaultToolkit().getImage(DesktopMain.class.getResource("/qwidamp.png"));
            PopupMenu m = new PopupMenu();
            MenuItem open = new MenuItem("Открыть Qwidamp");
            open.addActionListener(e -> openWindow());
            MenuItem music = new MenuItem("Папка со скачанной музыкой");
            music.addActionListener(e -> { try { File d = musicDir(); d.mkdirs(); Desktop.getDesktop().open(d); } catch (Exception ignored) { } });
            MenuItem quit = new MenuItem("Выход");
            quit.addActionListener(e -> exit());
            m.add(open);
            m.add(music);
            m.addSeparator();
            m.add(quit);
            tray = new TrayIcon(img, "Qwidamp", m);
            tray.setImageAutoSize(true);
            tray.addActionListener(e -> openWindow());
            SystemTray.getSystemTray().add(tray);
        } catch (Throwable e) {
            Diag.add(store, "значок у часов", String.valueOf(e));
        }
    }

    static File musicDir() {
        return new File(new File(System.getProperty("user.home"), "Music"), "Qwidamp");
    }

    // ------------------------------------------------------------------ вызовы из интерфейса

    static String nativeCall(String fn, String arg) {
        switch (fn) {
            case "exit": {
                Thread t = new Thread(() -> { try { Thread.sleep(400); } catch (InterruptedException ignored) { } exit(); });
                t.start();
                return null;
            }
            case "ping":
                lastPing = System.currentTimeMillis();
                return null;
            case "geom": // x,y,ширина,высота,развёрнуто — из окна, при каждом изменении
                if (arg.matches("-?\\d{1,5},-?\\d{1,5},\\d{2,5},\\d{2,5},[01]") && store != null) store.put("winGeom", arg);
                return null;
            case "show":
                openWindow();
                return null;
            case "openUrl":
                if (arg.matches("(?i)^https?://\\S+")) openExternal(arg);
                return null;
            case "installUpdate":
                return installUpdate(arg);
            case "download":
                return download(arg);
            default:
                return null;
        }
    }

    /** Скачать установщик новой версии с GitHub, запустить его без вопросов и выйти — установщик запустит программу снова. */
    static String installUpdate(String u) {
        if (!u.startsWith(REPO_DOWNLOADS) || !u.endsWith("-windows-setup.exe")) return "{\"error\":\"неизвестный адрес обновления\"}";
        try {
            File f = new File(System.getProperty("java.io.tmpdir"), u.substring(u.lastIndexOf('/') + 1));
            fetch(u, f);
            new ProcessBuilder(f.getAbsolutePath(), "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/CLOSEAPPLICATIONS").start();
            Thread t = new Thread(() -> { try { Thread.sleep(800); } catch (InterruptedException ignored) { } exit(); });
            t.start();
            return null;
        } catch (Exception e) {
            Diag.add(store, "обновление", String.valueOf(e));
            return "{\"error\":" + LocalServerJson.quote(String.valueOf(e.getMessage())) + "}";
        }
    }

    /** Трек Jamendo (свободная музыка) — в «Музыка\Qwidamp». arg: адрес и имя файла через перевод строки. */
    static String download(String arg) {
        String[] p = arg.split("\n", 2);
        if (p.length < 2) return "{\"error\":\"нет имени файла\"}";
        String u = p[0], name = p[1].replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_").trim();
        String host = u.replaceFirst("^(?i)https://", "").replaceFirst("[/:?].*$", "").toLowerCase(Locale.ROOT);
        if (!u.toLowerCase(Locale.ROOT).startsWith("https://") || !(host.equals("jamendo.com") || host.endsWith(".jamendo.com")))
            return "{\"error\":\"скачивать можно только с Jamendo\"}";
        Thread t = new Thread(() -> {
            try {
                File d = musicDir();
                d.mkdirs();
                fetch(u, new File(d, name.isEmpty() ? "track.mp3" : name));
            } catch (Exception e) {
                Diag.add(store, "скачивание", name + ": " + e);
            }
        }, "download");
        t.start();
        return null;
    }

    static void fetch(String u, File to) throws IOException {
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(15000);
            c.setReadTimeout(60000);
            c.setRequestProperty("User-Agent", "Qwidamp/" + version() + " (Windows)");
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                u = new URL(new URL(u), c.getHeaderField("Location")).toString();
                c.disconnect();
                continue;
            }
            if (code != 200) throw new IOException("HTTP " + code);
            File tmp = new File(to.getParentFile(), to.getName() + ".part");
            try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(tmp)) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
            Files.move(tmp.toPath(), to.toPath(), StandardCopyOption.REPLACE_EXISTING);
            return;
        }
        throw new IOException("слишком много перенаправлений");
    }

    // ------------------------------------------------------------------ настройки в файле

    static final class PropStore implements LocalServer.Store {
        private final File file;
        private final Properties p = new Properties();

        PropStore(File file) {
            this.file = file;
            if (file.exists()) {
                try (InputStream in = new FileInputStream(file)) { p.load(new java.io.InputStreamReader(in, StandardCharsets.UTF_8)); } catch (IOException ignored) { }
            }
        }

        @Override public synchronized String get(String key) {
            if ("lastPing".equals(key)) return null;
            return p.getProperty(key);
        }

        @Override public synchronized void put(String key, String value) {
            if (value == null) p.remove(key); else p.setProperty(key, value);
            File tmp = new File(file.getParentFile(), file.getName() + ".tmp");
            try (OutputStream out = new FileOutputStream(tmp)) {
                p.store(new java.io.OutputStreamWriter(out, StandardCharsets.UTF_8), "Qwidamp");
            } catch (IOException e) { return; }
            try { Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE); }
            catch (IOException e) {
                try { Files.move(tmp.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING); } catch (IOException ignored) { }
            }
        }
    }

    /** Строка в JSON (кавычки и спецсимволы). */
    static final class LocalServerJson {
        static String quote(String s) {
            StringBuilder b = new StringBuilder("\"");
            for (char ch : s.toCharArray()) {
                if (ch == '"' || ch == '\\') b.append('\\').append(ch);
                else if (ch < 0x20) b.append(String.format("\\u%04x", (int) ch));
                else b.append(ch);
            }
            return b.append('"').toString();
        }
    }
}

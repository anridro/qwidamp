package ru.anridro.qwidamp.desktop;

import java.awt.CheckboxMenuItem;
import java.awt.Desktop;
import java.awt.EventQueue;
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

    // ---- трей: команды для плеера (окно забирает их раз в 0,7 с) и что сейчас играет
    static final java.util.concurrent.ConcurrentLinkedQueue<String> uiCmds = new java.util.concurrent.ConcurrentLinkedQueue<>();
    static volatile String nowTrack = "", nowState = "";
    static volatile boolean nowLiked, nowYandex;
    static volatile List<com.sun.jna.Pointer> hiddenWins = new ArrayList<>();
    static volatile boolean trayHintShown;

    static TrayIcon tiPrev, tiPlay, tiNext;
    static Image imgPlay, imgPause;

    static final boolean WINDOWS = System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("win");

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
        // координаты окон — в настоящих пикселях экрана (иначе при масштабе 110–150% форма окна не совпадёт со страницей)
        if (WINDOWS) try { U32.I.SetProcessDpiAwarenessContext(new com.sun.jna.Pointer(-4)); } catch (Throwable ignored) { }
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
            // программа уже запущена (может быть, свёрнута в трей) — просим её показать своё окно,
            // а не открываем второе окно с вторым плеером
            String u = urlFile.exists() ? new String(Files.readAllBytes(urlFile.toPath()), StandardCharsets.UTF_8).trim() : null;
            if (u != null && !u.isEmpty() && !askRunningToShow(u)) { url = u; openWindow(); }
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
                + "Браузер: " + (browserPath == null ? "не найден" : browserPath) + "\n"
                + "Папка данных: " + dataDir + "\n"
                + trustInfo + "\n" + proxyInfo() + "\n"
                + "Окно: " + (hostMode ? "своё (WebView2)" + ("1".equals(store.get("nativeFrame")) ? ", с заголовком Windows" : ", без заголовка")
                        : "Edge" + (hostFailed ? " (своё окно не запустилось)" : "") + "; без заголовка: " + (framelessOn() ? frameInfo : "выключено")) + "; найдено окон: " + appWindows(false).size() + "\n";
        server.nativeCall = DesktopMain::nativeCall;
        int port = server.start(PORT);
        url = "http://127.0.0.1:" + port + "/?k=" + server.getSecret();
        Files.write(urlFile.toPath(), url.getBytes(StandardCharsets.UTF_8));

        setupTray();
        openWindow();
        frameKeeper();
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

    // ---- своё окно (QwidampWindow.exe, WebView2): без рамки, перетаскивание и размер средствами Windows
    static volatile boolean hostMode, hostFailed;

    static File hostExe() {
        try {
            File jar = new File(DesktopMain.class.getProtectionDomain().getCodeSource().getLocation().toURI());
            File f = new File(jar.isDirectory() ? jar : jar.getParentFile(), "QwidampWindow.exe");
            return f.isFile() ? f : null;
        } catch (Exception e) {
            return null;
        }
    }

    /** Настройки страницы (пресеты эквалайзера, сохранённые плейлисты…) лежат в профиле окна Edge — переносим в WebView2. */
    static void migrateStorage(File wvData) {
        File src = new File(dataDir, "window" + File.separator + "Default" + File.separator + "Local Storage");
        File dst = new File(wvData, "EBWebView" + File.separator + "Default" + File.separator + "Local Storage");
        if (!src.isDirectory() || dst.exists()) return;
        try {
            java.nio.file.Path from = src.toPath(), to = dst.toPath();
            try (java.util.stream.Stream<java.nio.file.Path> st = Files.walk(from)) {
                for (java.nio.file.Path p : (Iterable<java.nio.file.Path>) st::iterator) {
                    java.nio.file.Path t = to.resolve(from.relativize(p).toString());
                    if (Files.isDirectory(p)) Files.createDirectories(t);
                    else if (!p.getFileName().toString().equals("LOCK")) Files.copy(p, t, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        } catch (Exception e) {
            Diag.add(store, "окно", "перенос настроек окна: " + e);
        }
    }

    static boolean launchHost() {
        File exe = hostExe();
        if (!WINDOWS || exe == null || hostFailed || "1".equals(store.get("edgeWindow")) || "1".equals(System.getenv("QWIDAMP_EDGE_WINDOW"))) return false;
        try {
            File wvData = new File(dataDir, "webview2");
            migrateStorage(wvData);
            List<String> cmd = new ArrayList<>();
            cmd.add(exe.getAbsolutePath());
            cmd.add("--url"); cmd.add(url);
            cmd.add("--data"); cmd.add(wvData.getAbsolutePath());
            String g = store.get("winGeom");
            if (g != null && g.matches("-?\\d+,-?\\d+,\\d+,\\d+,[01]")) { cmd.add("--geom"); cmd.add(g); }
            cmd.add("--frame"); cmd.add("1".equals(store.get("nativeFrame")) ? "1" : "0");
            Process p = new ProcessBuilder(cmd).redirectErrorStream(true).start();
            browser = p;
            browserStarted = System.currentTimeMillis();
            hostMode = true;
            Thread out = new Thread(() -> {
                try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = r.readLine()) != null) {
                        if (line.startsWith("geom ") && line.substring(5).matches("-?\\d+,-?\\d+,\\d+,\\d+,[01]")) store.put("winGeom", line.substring(5));
                        else if (line.startsWith("error ")) Diag.add(store, "окно", line.substring(6));
                    }
                } catch (IOException ignored) { }
            }, "host-out");
            out.setDaemon(true);
            out.start();
            Thread w = new Thread(() -> {
                int code;
                try {
                    if (!p.waitFor(20, java.util.concurrent.TimeUnit.SECONDS) && "1".equals(store.get("webview2Missing"))) store.put("webview2Missing", "0"); // поставили WebView2
                    code = p.waitFor();
                } catch (InterruptedException e) { return; }
                if (p != browser) return;
                long lived = System.currentTimeMillis() - browserStarted;
                if (code == 3) store.put("webview2Missing", "1");
                if ((code == 3 || code == 4) && lived < 30_000) { // нет WebView2 или не запустился — окно Edge, как раньше
                    Diag.add(store, "окно", code == 3 ? "WebView2 не найден — открываю окно Edge" : "своё окно не запустилось — открываю окно Edge");
                    hostFailed = true;
                    hostMode = false;
                    browser = null;
                    openWindow();
                } else if (lived > 10_000) exit(); // окно закрыли — выходим
            }, "host");
            w.setDaemon(true);
            w.start();
            return true;
        } catch (Exception e) {
            Diag.add(store, "окно", "своё окно: " + e);
            hostFailed = true;
            hostMode = false;
            return false;
        }
    }

    static synchronized void openWindow() {
        try {
            if (browserPath == null && hostExe() == null) { openExternal(url); return; }
            // осталось окно от прошлой копии программы (например, до обновления) — закрываем, чтобы не было двух плееров
            if (WINDOWS && (browser == null || !browser.isAlive()) && !appWindows(false).isEmpty()) {
                closeAppWindows();
                for (int i = 0; i < 30 && !appWindows(false).isEmpty(); i++) Thread.sleep(100);
            }
            if (launchHost()) return;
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
                int w = Integer.parseInt(g[2]), h = Integer.parseInt(g[3]);
                if (x < -10000 || y < -10000 || w < 250 || h < 200) { w = 460; h = 1000; x = Integer.MIN_VALUE; } // запомнили свёрнутое окно — берём обычный размер
                cmd.add("--window-size=" + w + "," + h);
                if (x != Integer.MIN_VALUE && onScreen(x, y, w, h)) cmd.add("--window-position=" + x + "," + y);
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

    /** Закрыть окно плеера целиком: запущенный нами Edge и тот, которому он мог отдать окно
     *  (иначе при обновлении старое окно продолжало играть, а рядом открывалось новое). */
    static void closeAppWindows() {
        java.util.Set<Long> pids = new java.util.HashSet<>();
        try {
            Process p = browser;
            if (p != null) { pids.add(p.pid()); p.descendants().forEach(h -> pids.add(h.pid())); }
        } catch (Throwable ignored) { }
        try {
            if (WINDOWS && U32.I != null)
                for (com.sun.jna.Pointer w : appWindows(false)) { int[] pid = new int[1]; U32.I.GetWindowThreadProcessId(w, pid); if (pid[0] > 0) pids.add((long) pid[0]); }
        } catch (Throwable ignored) { }
        long me = ProcessHandle.current().pid();
        for (long pid : pids) {
            if (pid == me) continue;
            ProcessHandle.of(pid).ifPresent(h -> { try { h.descendants().forEach(ProcessHandle::destroy); h.destroy(); } catch (Throwable ignored) { } });
        }
    }

    static void exit() {
        closeAppWindows();
        try { if (tray != null) SystemTray.getSystemTray().remove(tray); } catch (Throwable ignored) { }
        for (TrayIcon b : new TrayIcon[]{tiPrev, tiPlay, tiNext}) try { if (b != null) SystemTray.getSystemTray().remove(b); } catch (Throwable ignored) { }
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

    static boolean askRunningToShow(String u) {
        try {
            String base = u.replaceFirst("/\\?.*$", ""), key = u.replaceFirst("^.*[?&]k=", "");
            HttpURLConnection c = (HttpURLConnection) new URL(base + "/api/native").openConnection();
            c.setConnectTimeout(2000); c.setReadTimeout(4000);
            c.setRequestMethod("POST"); c.setDoOutput(true);
            c.setRequestProperty("Cookie", "yk=" + key);
            c.setRequestProperty("Content-Type", "application/x-www-form-urlencoded");
            try (OutputStream o = c.getOutputStream()) { o.write("fn=show&arg=".getBytes(StandardCharsets.UTF_8)); }
            return c.getResponseCode() == 200;
        } catch (Exception e) {
            return false;
        }
    }

    // ------------------------------------------------------------------ окно в трей (Windows)
    // Окно Edge нельзя закрыть без остановки музыки, поэтому прячем его средствами Windows: оно продолжает играть.

    interface U32 extends com.sun.jna.win32.StdCallLibrary {
        U32 I = WINDOWS ? com.sun.jna.Native.load("user32", U32.class) : null;
        interface EnumProc extends com.sun.jna.win32.StdCallLibrary.StdCallCallback {
            boolean callback(com.sun.jna.Pointer hwnd, com.sun.jna.Pointer data);
        }
        boolean EnumWindows(EnumProc f, com.sun.jna.Pointer data);
        int GetWindowThreadProcessId(com.sun.jna.Pointer hwnd, int[] pid);
        int GetClassNameW(com.sun.jna.Pointer hwnd, char[] buf, int max);
        int GetWindowTextLengthW(com.sun.jna.Pointer hwnd);
        int GetWindowTextW(com.sun.jna.Pointer hwnd, char[] buf, int max);
        com.sun.jna.Pointer GetWindow(com.sun.jna.Pointer hwnd, int cmd);
        boolean IsWindowVisible(com.sun.jna.Pointer hwnd);
        boolean IsIconic(com.sun.jna.Pointer hwnd);
        boolean ShowWindow(com.sun.jna.Pointer hwnd, int cmd);
        boolean SetForegroundWindow(com.sun.jna.Pointer hwnd);
        boolean EnumChildWindows(com.sun.jna.Pointer parent, EnumProc f, com.sun.jna.Pointer data);
        boolean GetWindowRect(com.sun.jna.Pointer hwnd, int[] rect);
        int SetWindowRgn(com.sun.jna.Pointer hwnd, com.sun.jna.Pointer rgn, boolean redraw);
        boolean SetWindowPos(com.sun.jna.Pointer hwnd, com.sun.jna.Pointer after, int x, int y, int cx, int cy, int flags);
        boolean GetCursorPos(int[] pt);
        short GetAsyncKeyState(int vk);
        int GetSystemMetrics(int i);
        boolean IsZoomed(com.sun.jna.Pointer hwnd);
        com.sun.jna.Pointer MonitorFromWindow(com.sun.jna.Pointer hwnd, int flags);
        boolean GetMonitorInfoW(com.sun.jna.Pointer mon, int[] info);
        boolean SetProcessDpiAwarenessContext(com.sun.jna.Pointer ctx);
    }
    interface Dwm extends com.sun.jna.win32.StdCallLibrary {
        Dwm I = WINDOWS ? com.sun.jna.Native.load("dwmapi", Dwm.class) : null;
        int DwmGetWindowAttribute(com.sun.jna.Pointer hwnd, int attr, int[] value, int size);
    }
    interface G32 extends com.sun.jna.win32.StdCallLibrary {
        G32 I = WINDOWS ? com.sun.jna.Native.load("gdi32", G32.class) : null;
        com.sun.jna.Pointer CreateRectRgn(int l, int t, int r, int b);
    }
    static final int SW_HIDE = 0, SW_SHOW = 5, SW_MINIMIZE = 6, SW_RESTORE = 9, GW_OWNER = 4;
    static final int SWP_NOSIZE = 1, SWP_NOMOVE = 2, SWP_NOZORDER = 4, SWP_NOACTIVATE = 0x10;

    // ------------------------------------------------------------------ окно без серого заголовка
    // Заголовок рисует Edge, убрать его настройками нельзя. Поэтому окну задаётся «форма» (регион Windows)
    // ровно по области страницы: заголовок и рамка не видны и не нажимаются. Перетаскивание (за заголовок
    // Winamp), «развернуть» и изменение размера (уголок справа внизу) делает программа.

    static boolean framelessOn() { return WINDOWS && !hostMode && store != null && "0".equals(store.get("nativeFrame")); } // окно без заголовка — пока по желанию (⚙ → Окно)

    static volatile double vpW, vpH, vpDpr; // размер страницы от окна (CSS-пиксели) и масштаб экрана
    static volatile String frameInfo = "ещё не применялось";

    /** Область страницы: по дочернему окну Edge, а если его нет — по размеру страницы внутри видимой рамки окна. */
    static int[] contentRect(com.sun.jna.Pointer top) {
        int[] r = childContentRect(top);
        if (r != null) return r;
        if (vpW <= 0 || vpH <= 0 || vpDpr <= 0) return null;
        int[] vis = new int[4];
        if (Dwm.I == null || Dwm.I.DwmGetWindowAttribute(top, 9, vis, 16) != 0) { if (!U32.I.GetWindowRect(top, vis)) return null; }
        int inW = (int) Math.round(vpW * vpDpr), inH = (int) Math.round(vpH * vpDpr);
        int visW = vis[2] - vis[0], visH = vis[3] - vis[1];
        if (inW > visW + 2 || inH > visH + 2) return null;
        int side = Math.max(0, (visW - inW) / 2);
        int left = vis[0] + side, bottom = vis[3] - side;
        return new int[]{left, bottom - inH, left + inW, bottom};
    }

    static int[] childContentRect(com.sun.jna.Pointer top) {
        int[][] found = {null};
        U32.I.EnumChildWindows(top, (h, d) -> {
            char[] cls = new char[64];
            int n = U32.I.GetClassNameW(h, cls, cls.length);
            if (new String(cls, 0, Math.max(0, n)).equals("Chrome_RenderWidgetHostHWND") && U32.I.IsWindowVisible(h)) {
                int[] r = new int[4];
                if (U32.I.GetWindowRect(h, r) && r[2] - r[0] > 50 && r[3] - r[1] > 50) { found[0] = r; return false; }
            }
            return true;
        }, null);
        return found[0];
    }

    static volatile String lastRgn = "";
    static volatile int[] restoreRect = null; // размер до «развернуть»

    /** Раз в 0,25 с: окно изменилось — обновить форму; заголовок включили в настройках — вернуть рамку. */
    static void frameKeeper() {
        if (!WINDOWS || U32.I == null) return;
        Thread t = new Thread(() -> {
            while (true) {
                try {
                    Thread.sleep(250);
                    for (com.sun.jna.Pointer w : appWindows(true)) {
                        if (!framelessOn()) {
                            if (!lastRgn.isEmpty()) { U32.I.SetWindowRgn(w, null, true); lastRgn = ""; }
                            continue;
                        }
                        int[] wr = new int[4];
                        if (!U32.I.GetWindowRect(w, wr)) continue;
                        int[] cr = contentRect(w);
                        if (cr == null) { frameInfo = "не найдена область страницы в окне"; continue; }
                        String key = java.util.Arrays.toString(wr) + java.util.Arrays.toString(cr);
                        if (key.equals(lastRgn)) continue;
                        com.sun.jna.Pointer rgn = G32.I.CreateRectRgn(cr[0] - wr[0], cr[1] - wr[1], cr[2] - wr[0], cr[3] - wr[1]);
                        int ok = U32.I.SetWindowRgn(w, rgn, true); // регион теперь принадлежит Windows — удалять не нужно
                        lastRgn = key;
                        frameInfo = (ok != 0 ? "заголовок скрыт" : "НЕ удалось скрыть заголовок") + " (окно " + java.util.Arrays.toString(wr) + ", страница " + java.util.Arrays.toString(cr)
                                + (childContentRect(w) == null ? ", по размеру страницы" : "") + ")";
                    }
                } catch (InterruptedException e) {
                    return;
                } catch (Throwable e) {
                    Diag.add(store, "окно без рамки", String.valueOf(e));
                    try { Thread.sleep(5000); } catch (InterruptedException ie) { return; }
                }
            }
        }, "frame");
        t.setDaemon(true);
        t.start();
    }

    static volatile boolean pageDragging; // страница держит кнопку мыши (её сигнал «отпустили» — dragEnd)
    static volatile String dragInfo = "";

    static boolean leftDown() {
        int vk = U32.I.GetSystemMetrics(23) != 0 ? 0x02 : 0x01; // кнопки мыши поменяны местами
        return (U32.I.GetAsyncKeyState(vk) & 0x8000) != 0;
    }

    /** Тянем окно за курсором, пока зажата кнопка мыши (mode: move | r | b | rb). */
    static void dragLoop(String mode) {
        List<com.sun.jna.Pointer> ws = appWindows(true);
        if (ws.isEmpty() || U32.I == null) return;
        com.sun.jna.Pointer w = ws.get(0);
        int[] p0 = new int[2], wr = new int[4], cr0 = contentRect(w);
        U32.I.GetCursorPos(p0);
        U32.I.GetWindowRect(w, wr);
        if ("move".equals(mode) && restoreRect != null) { // «развёрнутое» окно потянули — возвращаем прежний размер под курсором
            // но только если курсор правда сдвинулся (иначе двойной щелчок «вернуть» срабатывал как перетаскивание)
            long t0 = System.currentTimeMillis();
            boolean moved = false;
            while (pageDragging && System.currentTimeMillis() - t0 < 5000) {
                int[] p = new int[2];
                U32.I.GetCursorPos(p);
                if (Math.abs(p[0] - p0[0]) > 6 || Math.abs(p[1] - p0[1]) > 6) { moved = true; break; }
                try { Thread.sleep(10); } catch (InterruptedException e) { return; }
            }
            if (!moved) { dragInfo = "move: без движения"; return; }
            int[] rr = restoreRect; restoreRect = null;
            int nw = rr[2] - rr[0], nh = rr[3] - rr[1];
            double fx = (p0[0] - wr[0]) / (double) Math.max(1, wr[2] - wr[0]);
            int nx = p0[0] - (int) (nw * fx), ny = wr[1];
            U32.I.SetWindowPos(w, null, nx, ny, nw, nh, SWP_NOZORDER);
            wr = new int[]{nx, ny, nx + nw, ny + nh};
        }
        int minW = 320, minH = 300;
        long until = System.currentTimeMillis() + 60_000;
        // тянем, пока страница не скажет «отпустили»; если Windows видит кнопку мыши — заодно следим и за ней
        boolean osSaw = false;
        int steps = 0;
        while (pageDragging && System.currentTimeMillis() < until) {
            boolean down = leftDown();
            if (down) osSaw = true; else if (osSaw) break;
            steps++;
            int[] p = new int[2];
            U32.I.GetCursorPos(p);
            int dx = p[0] - p0[0], dy = p[1] - p0[1];
            if ("move".equals(mode)) {
                U32.I.SetWindowPos(w, null, wr[0] + dx, wr[1] + dy, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            } else {
                int nw = wr[2] - wr[0] + (mode.contains("r") ? dx : 0), nh = wr[3] - wr[1] + (mode.contains("b") ? dy : 0);
                U32.I.SetWindowPos(w, null, 0, 0, Math.max(minW, nw), Math.max(minH, nh), SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
                restoreRect = null;
            }
            try { Thread.sleep(8); } catch (InterruptedException e) { return; }
        }
        dragInfo = mode + ": шагов " + steps + ", Windows видела кнопку: " + osSaw;
    }

    /** «Развернуть»: страница занимает всю рабочую область экрана (без панели задач); ещё раз — прежний размер. */
    static void toggleMaximize() {
        List<com.sun.jna.Pointer> ws = appWindows(true);
        if (ws.isEmpty() || U32.I == null) return;
        com.sun.jna.Pointer w = ws.get(0);
        if (!framelessOn()) { U32.I.ShowWindow(w, U32.I.IsZoomed(w) ? SW_RESTORE : 3); return; }
        int[] wr = new int[4];
        U32.I.GetWindowRect(w, wr);
        if (restoreRect != null) {
            int[] r = restoreRect; restoreRect = null;
            U32.I.SetWindowPos(w, null, r[0], r[1], r[2] - r[0], r[3] - r[1], SWP_NOZORDER);
            return;
        }
        int[] cr = contentRect(w);
        int[] mi = new int[10];
        mi[0] = 40;
        if (cr == null || !U32.I.GetMonitorInfoW(U32.I.MonitorFromWindow(w, 2), mi)) return;
        int wl = mi[5], wt = mi[6], wrt = mi[7], wb = mi[8]; // рабочая область
        restoreRect = wr;
        // окно больше страницы на скрытые заголовок и рамку — растягиваем так, чтобы страница совпала с рабочей областью
        int l = wl - (cr[0] - wr[0]), t = wt - (cr[1] - wr[1]);
        int r = wrt + (wr[2] - cr[2]), b = wb + (wr[3] - cr[3]);
        U32.I.SetWindowPos(w, null, l, t, r - l, b - t, SWP_NOZORDER);
    }

    static void minimizeWindow() {
        if (trayMinimizeOn() && tray != null) { hideToTray(false); return; }
        for (com.sun.jna.Pointer w : appWindows(true)) U32.I.ShowWindow(w, SW_MINIMIZE);
    }

    /** Главные окна нашего Edge (процесс окна и его дочерние). */
    static List<com.sun.jna.Pointer> appWindows(boolean onlyVisible) {
        List<com.sun.jna.Pointer> out = byProcess(onlyVisible);
        // Edge мог отдать окно уже запущенному Edge с нашей папкой (например, после обновления программы) —
        // тогда ищем по заголовку окна: он всегда кончается на «Qwidamp»
        return out.isEmpty() ? byTitle(onlyVisible) : out;
    }

    static List<com.sun.jna.Pointer> byTitle(boolean onlyVisible) {
        List<com.sun.jna.Pointer> out = new ArrayList<>();
        if (!WINDOWS || U32.I == null) return out;
        String exe = browserPath == null ? "" : new File(browserPath).getName().toLowerCase(Locale.ROOT);
        U32.I.EnumWindows((h, data) -> {
            char[] cls = new char[64];
            int n = U32.I.GetClassNameW(h, cls, cls.length);
            String c = new String(cls, 0, Math.max(0, n));
            if (!c.startsWith("Chrome_WidgetWin_1") && !c.startsWith("WindowsForms10.Window")) return true;
            if (onlyVisible && !U32.I.IsWindowVisible(h)) return true;
            char[] t = new char[512];
            int tn = U32.I.GetWindowTextW(h, t, t.length);
            String title = new String(t, 0, Math.max(0, tn));
            if (!(title.equals("Qwidamp") || title.endsWith(" · Qwidamp"))) return true;
            int[] pid = new int[1];
            U32.I.GetWindowThreadProcessId(h, pid);
            String cmd = ProcessHandle.of(pid[0]).flatMap(ph -> ph.info().command()).orElse("").toLowerCase(Locale.ROOT);
            if (!exe.isEmpty() && !cmd.endsWith(exe) && !cmd.endsWith("qwidampwindow.exe")) return true;
            out.add(h);
            return true;
        }, null);
        return out;
    }

    static List<com.sun.jna.Pointer> byProcess(boolean onlyVisible) {
        List<com.sun.jna.Pointer> out = new ArrayList<>();
        Process p = browser;
        if (!WINDOWS || p == null || U32.I == null) return out;
        java.util.Set<Long> pids = new java.util.HashSet<>();
        pids.add(p.pid());
        p.descendants().forEach(h -> pids.add(h.pid()));
        U32.I.EnumWindows((h, data) -> {
            int[] pid = new int[1];
            U32.I.GetWindowThreadProcessId(h, pid);
            if (!pids.contains((long) pid[0])) return true;
            char[] cls = new char[64];
            int n = U32.I.GetClassNameW(h, cls, cls.length);
            String c = new String(cls, 0, Math.max(0, n));
            if (!c.startsWith("Chrome_WidgetWin_1") && !c.startsWith("WindowsForms10.Window")) return true; // окно Edge или своё окно
            if (U32.I.GetWindow(h, GW_OWNER) != null || U32.I.GetWindowTextLengthW(h) == 0) return true;
            if (onlyVisible && !U32.I.IsWindowVisible(h)) return true;
            out.add(h);
            return true;
        }, null);
        return out;
    }

    static boolean trayMinimizeOn() { return store != null && !"0".equals(store.get("trayMinimize")); }

    /** Спрятать окно к значку у часов (музыка играет дальше). */
    static synchronized void hideToTray(boolean onlyIfMinimized) {
        try {
            if (tray == null) return;
            List<com.sun.jna.Pointer> w = appWindows(true);
            if (w.isEmpty()) return;
            if (onlyIfMinimized) { boolean min = false; for (com.sun.jna.Pointer h : w) if (U32.I.IsIconic(h)) min = true; if (!min) return; }
            for (com.sun.jna.Pointer h : w) U32.I.ShowWindow(h, SW_HIDE);
            hiddenWins = w;
            Island.dismissed = false;
            refreshTray();
            if (!trayHintShown && !"1".equals(store.get("trayHintShown"))) {
                trayHintShown = true;
                store.put("trayHintShown", "1");
                tray.displayMessage("Qwidamp играет в трее", "Щёлкните по значку, чтобы открыть окно. Правая кнопка — управление плеером.", TrayIcon.MessageType.INFO);
            }
        } catch (Throwable e) {
            Diag.add(store, "трей", String.valueOf(e));
        }
    }

    /** Показать окно: спрятанное — вернуть, свёрнутое — развернуть, закрытое — открыть заново. */
    static synchronized void showWindow() {
        try {
            List<com.sun.jna.Pointer> w = hiddenWins;
            if (WINDOWS && U32.I != null) {
                if (w.isEmpty()) w = appWindows(false);
                if (!w.isEmpty()) {
                    for (com.sun.jna.Pointer h : w) {
                        U32.I.ShowWindow(h, SW_SHOW);
                        if (U32.I.IsIconic(h)) U32.I.ShowWindow(h, SW_RESTORE);
                        U32.I.SetForegroundWindow(h);
                    }
                    hiddenWins = new ArrayList<>();
                    refreshTray();
                    return;
                }
            }
        } catch (Throwable e) {
            Diag.add(store, "трей", String.valueOf(e));
        }
        hiddenWins = new ArrayList<>();
        if (appWindows(false).isEmpty()) openWindow();
        refreshTray();
    }

    static boolean windowHidden() { return !hiddenWins.isEmpty(); }

    /** Значки, всплывающие подсказки и мини-панель — по тому, что играет. */
    static void refreshTray() {
        if (tray == null) return;
        EventQueue.invokeLater(() -> {
            try {
                boolean playing = "PLAYING".equals(nowState);
                if (tiPlay != null) {
                    Image want = playing ? imgPause : imgPlay;
                    if (tiPlay.getImage() != want) tiPlay.setImage(want);
                    tiPlay.setToolTip(cut((playing ? "Пауза" : "Играть") + (nowTrack.isEmpty() ? "" : " — " + nowTrack), 120));
                }
                tray.setToolTip(cut((nowTrack.isEmpty() ? "Qwidamp" : nowTrack + (playing ? "" : " (пауза)")), 120));
                Island.update();
            } catch (Throwable ignored) { }
        });
    }

    static String cut(String s, int n) { return s.length() <= n ? s : s.substring(0, n - 1) + "…"; }

    // по умолчанию выключены — включаются в меню значка у часов
    static boolean trayButtonsOn() { return store != null && "1".equals(store.get("trayButtons")); }
    static boolean islandOn() { return store != null && "1".equals(store.get("island")); }

    static javax.swing.ImageIcon icon16(String kind) {
        return new javax.swing.ImageIcon(glyph(kind).getScaledInstance(18, 18, Image.SCALE_SMOOTH));
    }

    /** Меню значка у часов: как в Winamp, со значками (обычное меню Windows значков не умеет — поэтому своё). */
    static void showTrayMenu(int x, int y) {
        EventQueue.invokeLater(() -> {
            try {
                javax.swing.JPopupMenu m = new javax.swing.JPopupMenu();
                boolean playing = "PLAYING".equals(nowState);
                // что играет — ярко и крупно; щелчок открывает окно плеера
                javax.swing.JMenuItem title = new javax.swing.JMenuItem(nowTrack.isEmpty() ? "Ничего не играет" : cut(nowTrack, 60),
                        nowTrack.isEmpty() ? null : icon16(playing ? "play" : "pause"));
                title.setFont(title.getFont().deriveFont(java.awt.Font.BOLD, title.getFont().getSize2D() + 1f));
                title.setForeground(nowTrack.isEmpty() ? java.awt.Color.GRAY : new java.awt.Color(0x00, 0x8a, 0x2a));
                title.setToolTipText(windowHidden() ? "Показать окно плеера" : null);
                title.addActionListener(e -> new Thread(DesktopMain::showWindow).start());
                m.add(title);
                m.addSeparator();
                m.add(item(playing ? "Пауза" : "Играть", icon16(playing ? "pause" : "play"), () -> uiCmds.add("toggle")));
                m.add(item("Предыдущий трек", icon16("prev"), () -> uiCmds.add("prev")));
                m.add(item("Следующий трек", icon16("next"), () -> uiCmds.add("next")));
                m.add(item("Стоп", icon16("stop"), () -> uiCmds.add("stop")));
                javax.swing.JMenuItem like = item(nowLiked ? "Убрать из «Мне нравится»" : "Мне нравится", icon16("like"), () -> uiCmds.add("like"));
                like.setEnabled(nowYandex);
                m.add(like);
                m.addSeparator();
                m.add(item(windowHidden() ? "Показать окно" : "Спрятать в трей", null, () -> new Thread(() -> { if (windowHidden()) showWindow(); else hideToTray(false); }).start()));
                m.add(item("Настройки…", null, () -> { uiCmds.add("settings"); new Thread(DesktopMain::showWindow).start(); }));
                m.add(check("Сворачивать в трей", trayMinimizeOn(), on -> store.put("trayMinimize", on ? "1" : "0")));
                m.add(check("Кнопки ⏮ ⏯ ⏭ у часов", trayButtonsOn(), on -> { store.put("trayButtons", on ? "1" : "0"); setTrayButtons(on); }));
                m.add(check("Мини-панель у часов", islandOn(), on -> { store.put("island", on ? "1" : "0"); Island.update(); }));
                m.add(item("Папка со скачанной музыкой", null, () -> { try { File d = musicDir(); d.mkdirs(); Desktop.getDesktop().open(d); } catch (Exception ignored) { } }));
                m.addSeparator();
                m.add(item("♥ Поддержать Qwidamp…", icon16("like"), () -> { uiCmds.add("donate"); new Thread(DesktopMain::showWindow).start(); }));
                m.add(item("Выход", null, DesktopMain::exit));
                // меню из значка у часов: невидимое окно-владелец, чтобы меню закрывалось щелчком мимо
                javax.swing.JDialog owner = new javax.swing.JDialog();
                owner.setUndecorated(true);
                owner.setSize(1, 1);
                owner.setLocation(x, y);
                owner.setAlwaysOnTop(true);
                owner.setVisible(true);
                m.addPopupMenuListener(new javax.swing.event.PopupMenuListener() {
                    public void popupMenuWillBecomeVisible(javax.swing.event.PopupMenuEvent e) { }
                    public void popupMenuWillBecomeInvisible(javax.swing.event.PopupMenuEvent e) { owner.dispose(); }
                    public void popupMenuCanceled(javax.swing.event.PopupMenuEvent e) { owner.dispose(); }
                });
                java.awt.Dimension d = m.getPreferredSize();
                java.awt.Rectangle scr = java.awt.GraphicsEnvironment.getLocalGraphicsEnvironment().getMaximumWindowBounds();
                int mx = Math.min(x, scr.x + scr.width - d.width), my = y - d.height < scr.y ? y : y - d.height;
                m.show(owner, mx - x, my - y);
            } catch (Throwable e) {
                Diag.add(store, "значок у часов", "меню: " + e);
            }
        });
    }

    static javax.swing.JMenuItem item(String label, javax.swing.Icon ic, Runnable r) {
        javax.swing.JMenuItem i = new javax.swing.JMenuItem(label, ic);
        i.addActionListener(e -> r.run());
        return i;
    }

    static javax.swing.JCheckBoxMenuItem check(String label, boolean on, java.util.function.Consumer<Boolean> r) {
        javax.swing.JCheckBoxMenuItem i = new javax.swing.JCheckBoxMenuItem(label, on);
        i.addActionListener(e -> r.accept(i.getState()));
        return i;
    }

    static void setTrayButtons(boolean on) {
        try {
            SystemTray st = SystemTray.getSystemTray();
            for (TrayIcon b : new TrayIcon[]{tiPrev, tiPlay, tiNext}) {
                boolean has = java.util.Arrays.asList(st.getTrayIcons()).contains(b);
                if (on && !has) st.add(b);
                if (!on && has) st.remove(b);
            }
        } catch (Throwable e) {
            Diag.add(store, "значок у часов", String.valueOf(e));
        }
    }

    static void setupTray() {
        try {
            if (!SystemTray.isSupported()) return;
            try { javax.swing.UIManager.setLookAndFeel(javax.swing.UIManager.getSystemLookAndFeelClassName()); } catch (Throwable ignored) { }
            Image img = Toolkit.getDefaultToolkit().getImage(DesktopMain.class.getResource("/qwidamp.png"));
            tray = new TrayIcon(img, "Qwidamp");
            tray.setImageAutoSize(true);
            // щелчок по значку — показать/спрятать окно; правая кнопка — меню
            tray.addMouseListener(new java.awt.event.MouseAdapter() {
                @Override public void mouseClicked(java.awt.event.MouseEvent e) {
                    if (e.getButton() == java.awt.event.MouseEvent.BUTTON1 && e.getClickCount() == 1)
                        new Thread(() -> { if (windowHidden() || !WINDOWS) showWindow(); else hideToTray(false); }).start();
                }
                @Override public void mouseReleased(java.awt.event.MouseEvent e) {
                    if (e.isPopupTrigger() || e.getButton() == java.awt.event.MouseEvent.BUTTON3) showTrayMenu(e.getXOnScreen(), e.getYOnScreen());
                }
            });
            // кнопки плеера — отдельные значки у часов: ⏮ ⏯ ⏭
            imgPlay = glyph("play"); imgPause = glyph("pause");
            tiNext = button(glyph("next"), "Следующий трек", "next");
            tiPlay = button(imgPlay, "Играть", "toggle");
            tiPrev = button(glyph("prev"), "Предыдущий трек", "prev");
            SystemTray.getSystemTray().add(tray);
            if (trayButtonsOn()) setTrayButtons(true);
            refreshTray();
        } catch (Throwable e) {
            Diag.add(store, "значок у часов", String.valueOf(e));
        }
    }

    // ------------------------------------------------------------------ мини-панель у часов («островок»)
    /** Маленькая плашка в стиле Winamp поверх окон у правого нижнего угла: название трека и ⏮ ⏯ ⏭.
     *  Видна, пока окно плеера спрятано в трей. Двигается мышью, положение запоминается; × — убрать. */
    static final class Island {
        static javax.swing.JWindow w;
        static javax.swing.JLabel title, play;
        static boolean dismissed; // закрыли крестиком — до следующего «в трей»

        static void update() {
            boolean want = tray != null && islandOn() && windowHidden() && !dismissed;
            if (!want) { if (w != null) w.setVisible(false); if (!windowHidden()) dismissed = false; return; }
            if (w == null) build();
            boolean playing = "PLAYING".equals(nowState);
            title.setText(nowTrack.isEmpty() ? "Qwidamp" : nowTrack);
            title.setToolTipText(nowTrack.isEmpty() ? null : nowTrack);
            play.setIcon(new javax.swing.ImageIcon(glyph(playing ? "pause" : "play").getScaledInstance(22, 22, Image.SCALE_SMOOTH)));
            if (!w.isVisible()) { place(); w.setVisible(true); }
        }

        static void place() {
            java.awt.Rectangle scr = java.awt.GraphicsEnvironment.getLocalGraphicsEnvironment().getMaximumWindowBounds();
            String p = store.get("islandPos");
            int x = scr.x + scr.width - w.getWidth() - 10, y = scr.y + scr.height - w.getHeight() - 10;
            if (p != null && p.matches("-?\\d+,-?\\d+")) {
                int px = Integer.parseInt(p.split(",")[0]), py = Integer.parseInt(p.split(",")[1]);
                if (onScreen(px, py, w.getWidth(), w.getHeight())) { x = px; y = py; }
            }
            w.setLocation(x, y);
        }

        static void build() {
            w = new javax.swing.JWindow();
            w.setAlwaysOnTop(true);
            w.setFocusableWindowState(false);
            java.awt.Color fg = new java.awt.Color(0x00, 0xff, 0x3c), dim = new java.awt.Color(0x8a, 0x8a, 0xa2);
            javax.swing.JPanel pnl = new javax.swing.JPanel(new java.awt.BorderLayout(6, 0)) {
                @Override protected void paintComponent(java.awt.Graphics g0) {
                    java.awt.Graphics2D g = (java.awt.Graphics2D) g0;
                    g.setPaint(new java.awt.GradientPaint(0, 0, new java.awt.Color(0x3a, 0x3a, 0x52), 0, getHeight(), new java.awt.Color(0x16, 0x16, 0x22)));
                    g.fillRect(0, 0, getWidth(), getHeight());
                    g.setColor(new java.awt.Color(0xc8, 0xc8, 0xd8)); g.drawLine(0, 0, getWidth() - 1, 0); g.drawLine(0, 0, 0, getHeight() - 1);
                    g.setColor(new java.awt.Color(0x0a, 0x0a, 0x12)); g.drawLine(getWidth() - 1, 0, getWidth() - 1, getHeight() - 1); g.drawLine(0, getHeight() - 1, getWidth() - 1, getHeight() - 1);
                }
            };
            pnl.setBorder(javax.swing.BorderFactory.createEmptyBorder(5, 8, 5, 6));
            // «табло» с названием трека — как в Winamp: чёрное, зелёные буквы
            title = new javax.swing.JLabel("Qwidamp");
            title.setForeground(fg);
            title.setFont(new java.awt.Font(java.awt.Font.MONOSPACED, java.awt.Font.BOLD, 12));
            title.setOpaque(true);
            title.setBackground(java.awt.Color.BLACK);
            title.setBorder(javax.swing.BorderFactory.createCompoundBorder(javax.swing.BorderFactory.createLineBorder(new java.awt.Color(0x0a, 0x0a, 0x12)), javax.swing.BorderFactory.createEmptyBorder(3, 6, 3, 6)));
            title.setPreferredSize(new java.awt.Dimension(190, 26));
            javax.swing.JPanel btns = new javax.swing.JPanel(new java.awt.FlowLayout(java.awt.FlowLayout.RIGHT, 3, 0));
            btns.setOpaque(false);
            btns.add(btn("prev", "Предыдущий трек", () -> uiCmds.add("prev")));
            play = btn("play", "Играть / пауза", () -> uiCmds.add("toggle"));
            btns.add(play);
            btns.add(btn("next", "Следующий трек", () -> uiCmds.add("next")));
            javax.swing.JLabel x = new javax.swing.JLabel("×");
            x.setForeground(dim);
            x.setFont(new java.awt.Font(java.awt.Font.SANS_SERIF, java.awt.Font.BOLD, 14));
            x.setToolTipText("Убрать мини-панель (вернуть — в меню значка у часов). Правый щелчок по панели — меню");
            x.setBorder(javax.swing.BorderFactory.createEmptyBorder(0, 6, 0, 0));
            x.addMouseListener(new java.awt.event.MouseAdapter() { @Override public void mouseClicked(java.awt.event.MouseEvent e) { dismissed = true; w.setVisible(false); } });
            btns.add(x);
            pnl.add(title, java.awt.BorderLayout.CENTER);
            pnl.add(btns, java.awt.BorderLayout.EAST);
            // перетаскивание за любое место; двойной щелчок по названию — открыть плеер
            java.awt.event.MouseAdapter drag = new java.awt.event.MouseAdapter() {
                java.awt.Point from;
                @Override public void mousePressed(java.awt.event.MouseEvent e) { from = e.getLocationOnScreen(); from.translate(-w.getX(), -w.getY()); }
                @Override public void mouseDragged(java.awt.event.MouseEvent e) { java.awt.Point p = e.getLocationOnScreen(); w.setLocation(p.x - from.x, p.y - from.y); }
                @Override public void mouseReleased(java.awt.event.MouseEvent e) { if (store != null) store.put("islandPos", w.getX() + "," + w.getY()); }
                @Override public void mouseClicked(java.awt.event.MouseEvent e) { if (e.getClickCount() == 2) new Thread(DesktopMain::showWindow).start(); }
            };
            pnl.addMouseListener(drag); pnl.addMouseMotionListener(drag);
            title.addMouseListener(drag); title.addMouseMotionListener(drag);
            // правый щелчок по мини-панели — то же меню, что у значка у часов
            java.awt.event.MouseAdapter ctx = new java.awt.event.MouseAdapter() {
                void popup(java.awt.event.MouseEvent e) { if (e.isPopupTrigger()) showTrayMenu(e.getXOnScreen(), e.getYOnScreen()); }
                @Override public void mousePressed(java.awt.event.MouseEvent e) { popup(e); }
                @Override public void mouseReleased(java.awt.event.MouseEvent e) { popup(e); }
            };
            pnl.addMouseListener(ctx);
            for (java.awt.Component c : new java.awt.Component[]{title, btns, x}) c.addMouseListener(ctx);
            for (java.awt.Component c : btns.getComponents()) c.addMouseListener(ctx);
            w.setContentPane(pnl);
            w.pack();
        }

        static javax.swing.JLabel btn(String kind, String tip, Runnable r) {
            javax.swing.JLabel b = new javax.swing.JLabel(new javax.swing.ImageIcon(glyph(kind).getScaledInstance(22, 22, Image.SCALE_SMOOTH)));
            b.setToolTipText(tip);
            b.setCursor(java.awt.Cursor.getPredefinedCursor(java.awt.Cursor.HAND_CURSOR));
            b.addMouseListener(new java.awt.event.MouseAdapter() { @Override public void mouseClicked(java.awt.event.MouseEvent e) { if (e.getButton() == java.awt.event.MouseEvent.BUTTON1) r.run(); } });
            return b;
        }
    }

    static TrayIcon button(Image img, String tip, String cmd) {
        TrayIcon t = new TrayIcon(img, tip);
        t.setImageAutoSize(true);
        t.addMouseListener(new java.awt.event.MouseAdapter() {
            @Override public void mouseClicked(java.awt.event.MouseEvent e) {
                if (e.getButton() == java.awt.event.MouseEvent.BUTTON1) uiCmds.add(cmd);
            }
        });
        return t;
    }

    /** Значок кнопки плеера: светлый символ на тёмной «кнопке Winamp». */
    static Image glyph(String kind) {
        int S = 32;
        java.awt.image.BufferedImage im = new java.awt.image.BufferedImage(S, S, java.awt.image.BufferedImage.TYPE_INT_ARGB);
        java.awt.Graphics2D g = im.createGraphics();
        g.setRenderingHint(java.awt.RenderingHints.KEY_ANTIALIASING, java.awt.RenderingHints.VALUE_ANTIALIAS_ON);
        g.setPaint(new java.awt.GradientPaint(0, 0, new java.awt.Color(0x4a, 0x4a, 0x62), 0, S, new java.awt.Color(0x1a, 0x1a, 0x28)));
        g.fillRoundRect(1, 1, S - 2, S - 2, 7, 7);
        g.setColor(new java.awt.Color(0x8a, 0x8a, 0xa2));
        g.drawRoundRect(1, 1, S - 3, S - 3, 7, 7);
        g.setColor(new java.awt.Color(0x00, 0xff, 0x3c));
        java.awt.geom.Path2D p = new java.awt.geom.Path2D.Double();
        switch (kind) {
            case "play": p.moveTo(11, 8); p.lineTo(24, 16); p.lineTo(11, 24); p.closePath(); g.fill(p); break;
            case "pause": g.fillRect(10, 8, 5, 16); g.fillRect(18, 8, 5, 16); break;
            case "next": p.moveTo(7, 9); p.lineTo(16, 16); p.lineTo(7, 23); p.closePath(); p.moveTo(15, 9); p.lineTo(24, 16); p.lineTo(15, 23); p.closePath(); g.fill(p); g.fillRect(24, 9, 3, 14); break;
            case "prev": p.moveTo(25, 9); p.lineTo(16, 16); p.lineTo(25, 23); p.closePath(); p.moveTo(17, 9); p.lineTo(8, 16); p.lineTo(17, 23); p.closePath(); g.fill(p); g.fillRect(5, 9, 3, 14); break;
            case "stop": g.fillRect(9, 9, 14, 14); break;
            case "like":
                g.setColor(new java.awt.Color(0xff, 0x3c, 0x6e));
                p.moveTo(16, 25); p.curveTo(4, 17, 6, 7, 12, 8); p.curveTo(14, 8, 16, 10, 16, 12); p.curveTo(16, 10, 18, 8, 20, 8); p.curveTo(26, 7, 28, 17, 16, 25); p.closePath(); g.fill(p); break;
        }
        g.dispose();
        return im;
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
                showWindow();
                return null;
            case "poll": { // окно забирает команды из трея
                String c = uiCmds.poll();
                return c == null ? null : "{\"cmd\":\"" + c + "\"}";
            }
            case "trayCmd": // для проверки при сборке: как будто нажали пункт меню у значка
                if (arg.matches("toggle|play|pause|next|prev|stop|like|donate|settings")) uiCmds.add(arg);
                return null;
            case "state":
                nowState = arg;
                refreshTray();
                return null;
            case "track": {
                int i = arg.indexOf('\n');
                nowYandex = i >= 0 && "1".equals(arg.substring(0, i));
                nowTrack = i >= 0 ? arg.substring(i + 1) : arg;
                refreshTray();
                return null;
            }
            case "liked": // «лайк,это трек Яндекса»
                nowLiked = arg.startsWith("1");
                nowYandex = arg.endsWith(",1");
                refreshTray();
                return null;
            case "minimized": // окно свернули кнопкой «_»
                if (trayMinimizeOn()) new Thread(() -> { try { Thread.sleep(150); } catch (InterruptedException ignored) { } hideToTray(true); }).start();
                return null;
            case "hide": // «Спрятать в трей» из меню Qwidamp
                new Thread(() -> hideToTray(false)).start();
                return null;
            case "drag": // заголовок Winamp / уголок: тянем окно, пока зажата кнопка мыши
                if (WINDOWS && arg.matches("move|r|b|rb")) { pageDragging = true; new Thread(() -> dragLoop(arg)).start(); }
                return null;
            case "dragEnd":
                pageDragging = false;
                return null;
            case "maximize":
                if (WINDOWS) new Thread(DesktopMain::toggleMaximize).start();
                return null;
            case "minimize":
                if (WINDOWS) new Thread(DesktopMain::minimizeWindow).start();
                return null;
            case "frame":
                return "{\"frameless\":" + framelessOn() + ",\"info\":" + LocalServerJson.quote(frameInfo) + "}";
            case "viewport": { // «ширина,высота,масштаб» страницы
                String[] v = arg.split(",");
                try { vpW = Double.parseDouble(v[0]); vpH = Double.parseDouble(v[1]); vpDpr = Double.parseDouble(v[2]); lastRgn = ""; } catch (Exception ignored) { }
                return null;
            }
            case "shown":
                if (windowHidden()) { hiddenWins = new ArrayList<>(); refreshTray(); }
                return null;
            case "trayState":
                return "{\"hidden\":" + windowHidden() + ",\"tray\":" + (tray != null) + ",\"track\":" + LocalServerJson.quote(nowTrack) + ",\"state\":" + LocalServerJson.quote(nowState) + ",\"drag\":" + LocalServerJson.quote(dragInfo) + "}";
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
            closeAppWindows(); // сначала закрываем окно плеера — установщик запустит программу заново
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

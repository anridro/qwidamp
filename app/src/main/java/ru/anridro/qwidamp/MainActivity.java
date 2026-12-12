package ru.anridro.qwidamp;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.Cursor;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

public class MainActivity extends Activity {
    private static WeakReference<MainActivity> current = new WeakReference<>(null);
    static Context appContext;
    private String pendingCmd;

    static boolean alive() {
        MainActivity a = current.get();
        return a != null && a.web != null;
    }
    private static final int FILE_REQUEST = 7;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private long downloadId = -1;
    private String pendingUpdateUrl, pendingUpdateVersion;
    private BroadcastReceiver downloadReceiver;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        current = new WeakReference<>(this);
        appContext = getApplicationContext();
        pendingCmd = getIntent() != null ? getIntent().getStringExtra("cmd") : null;
        QwidampWidget.updateAll(this);
        Window w = getWindow();
        w.setStatusBarColor(Color.parseColor("#14141c"));
        w.setNavigationBarColor(Color.parseColor("#23232f"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#14141c"));
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        web.addJavascriptInterface(new Bridge(this), "QwidampNative");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageFinished(WebView view, String url) {
                if (pendingCmd != null) {
                    final String c = pendingCmd;
                    pendingCmd = null;
                    // дождёмся, пока интерфейс войдёт в аккаунт и загрузится
                    ui.postDelayed(() -> js("qwidamp.cmd('" + c.replaceAll("[^a-z0-9:.]", "") + "')"), 2500);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if ("127.0.0.1".equals(u.getHost())) return false;
                openExternal(u.toString());
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                try {
                    startActivityForResult(Intent.createChooser(i, "Скин Winamp (.wsz)"), FILE_REQUEST);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl(App.startUrl());

        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String c = intent.getStringExtra("cmd");
        if (c != null) js("qwidamp.cmd('" + c.replaceAll("[^a-z0-9:.]", "") + "')");
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_REQUEST && fileCallback != null) {
            Uri[] res = (resultCode == RESULT_OK && data != null && data.getData() != null) ? new Uri[]{data.getData()} : null;
            fileCallback.onReceiveValue(res);
            fileCallback = null;
        }
    }

    // Музыка должна играть в фоне: WebView не ставим на паузу при сворачивании.
    @Override
    public void onBackPressed() {
        moveTaskToBack(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // вернулись из настроек «Установка неизвестных приложений» — продолжаем обновление
        if (pendingUpdateUrl != null && getPackageManager().canRequestPackageInstalls()) {
            String u = pendingUpdateUrl, v = pendingUpdateVersion;
            pendingUpdateUrl = null;
            startDownload(u, v);
        } else if (pendingUpdateUrl != null) {
            pendingUpdateUrl = null;
            js("qwidamp.updateStatus('Установка из этого источника не разрешена — обновление отменено', true)");
        }
    }

    void js(String code) {
        ui.post(() -> { if (web != null) web.evaluateJavascript("window.qwidamp && " + code, null); });
    }

    static String jsStr(String s) {
        return "'" + s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ") + "'";
    }

    // ------------------------------------------------------------ обновление
    void installUpdate(String url, String version) {
        if (!getPackageManager().canRequestPackageInstalls()) {
            pendingUpdateUrl = url;
            pendingUpdateVersion = version;
            js("qwidamp.updateStatus('Разрешите установку обновлений для Qwidamp и вернитесь назад', false)");
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            } catch (ActivityNotFoundException e) {
                pendingUpdateUrl = null;
                openExternal(url);
            }
            return;
        }
        startDownload(url, version);
    }

    void startDownload(String url, String version) {
        try {
            DownloadManager dm = getSystemService(DownloadManager.class);
            String name = "Qwidamp-" + version + ".apk";
            java.io.File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir != null) {
                java.io.File[] old = dir.listFiles();
                if (old != null) for (java.io.File f : old) if (f.getName().endsWith(".apk")) //noinspection ResultOfMethodCallIgnored
                    f.delete();
            }
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url))
                    .setTitle("Qwidamp " + version)
                    .setDescription("Обновление")
                    .setMimeType("application/vnd.android.package-archive")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                    .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, name);
            if (downloadReceiver == null) {
                downloadReceiver = new BroadcastReceiver() {
                    @Override public void onReceive(Context c, Intent i) {
                        long id = i.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
                        if (id == downloadId) onDownloaded(id);
                    }
                };
                IntentFilter f = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
                if (Build.VERSION.SDK_INT >= 33) registerReceiver(downloadReceiver, f, Context.RECEIVER_EXPORTED);
                else registerReceiver(downloadReceiver, f);
            }
            downloadId = dm.enqueue(req);
            js("qwidamp.updateStatus('Скачиваю версию " + version + "…', false)");
            pollProgress(dm, downloadId);
        } catch (Exception e) {
            Diag.add(App.store(), "обновления", "скачивание: " + e);
            js("qwidamp.updateStatus(" + jsStr("Не удалось скачать: " + e.getMessage()) + ", true)");
            openExternal(url);
        }
    }

    void pollProgress(DownloadManager dm, long id) {
        ui.postDelayed(() -> {
            if (id != downloadId) return;
            try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
                if (c == null || !c.moveToFirst()) return;
                int st = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                long done = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                long total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                if (st == DownloadManager.STATUS_RUNNING || st == DownloadManager.STATUS_PENDING || st == DownloadManager.STATUS_PAUSED) {
                    if (total > 0) js("qwidamp.updateStatus('Скачано " + (done * 100 / total) + "%', false)");
                    pollProgress(dm, id);
                }
            } catch (Exception ignored) { }
        }, 700);
    }

    void onDownloaded(long id) {
        DownloadManager dm = getSystemService(DownloadManager.class);
        try (Cursor c = dm.query(new DownloadManager.Query().setFilterById(id))) {
            if (c != null && c.moveToFirst() && c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_SUCCESSFUL) {
                Uri uri = dm.getUriForDownloadedFile(id);
                Intent i = new Intent(Intent.ACTION_VIEW)
                        .setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                js("qwidamp.updateStatus('Скачано — подтвердите установку', false)");
                startActivity(i);
                return;
            }
            int reason = c != null && c.moveToFirst() ? c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON)) : -1;
            Diag.add(App.store(), "обновления", "скачивание не удалось, код " + reason);
            js("qwidamp.updateStatus('Скачивание не удалось (код " + reason + ")', true)");
        } catch (Exception e) {
            Diag.add(App.store(), "обновления", "установка: " + e);
            js("qwidamp.updateStatus(" + jsStr("Не удалось открыть установщик: " + e.getMessage()) + ", true)");
        }
    }

    @Override
    protected void onDestroy() {
        if (current.get() == this) current = new WeakReference<>(null);
        QwidampWidget.updateAll(this);
        if (downloadReceiver != null) {
            try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) { }
        }
        PlaybackService.stop(this);
        if (web != null) {
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }

    void openExternal(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (ActivityNotFoundException ignored) { }
    }

    /** Команда плееру из уведомления, наушников или экрана блокировки. */
    static void command(String cmd) {
        MainActivity a = current.get();
        if (a == null || a.web == null) {
            // приложение закрыто (кнопка виджета или руля) — открываем и выполняем команду после загрузки
            Context c = App.server() != null ? appContext : null;
            if (c != null) {
                try {
                    c.startActivity(new Intent(c, MainActivity.class).putExtra("cmd", cmd).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                } catch (Exception ignored) { }
            }
            return;
        }
        a.runOnUiThread(() -> {
            if (a.web != null) a.web.evaluateJavascript("window.qwidamp && qwidamp.cmd('" + cmd + "')", null);
        });
    }

    /** Вызовы из JavaScript. */
    static class Bridge {
        private final MainActivity a;
        Bridge(MainActivity a) { this.a = a; }

        @JavascriptInterface
        public void onTrack(String json) {
            try {
                JSONObject o = new JSONObject(json);
                PlaybackService.updateTrack(a, o.optString("title"), o.optString("artist"), o.optString("cover", null));
            } catch (Exception ignored) { }
        }

        @JavascriptInterface
        public void onInfo(String json) {
            try {
                JSONObject o = new JSONObject(json);
                PlaybackService.updateInfo(a, o.optBoolean("liked"), o.optString("quality"), o.optString("source"));
            } catch (Exception ignored) { }
        }

        /** «Поделиться» треком — системное окно Android (мессенджеры, почта…). */
        @JavascriptInterface
        public void share(String text) {
            a.runOnUiThread(() -> {
                try {
                    Intent i = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text == null ? "" : text);
                    a.startActivity(Intent.createChooser(i, "Поделиться треком"));
                } catch (Exception ignored) { }
            });
        }

        /** Избранные станции (до 4 названий) — для виджета «Радио». */
        @JavascriptInterface
        public void onFavs(String json) {
            a.getSharedPreferences("qwidamp", MODE_PRIVATE).edit().putString("radioFavs", json == null ? "[]" : json).apply();
            QwidampWidget.updateAll(a);
        }

        @JavascriptInterface
        public void onState(String state) {
            PlaybackService.updateState(a, state);
        }

        @JavascriptInterface
        public void onPosition(double pos, double len) {
            PlaybackService.updatePosition(a, pos, len);
        }

        /** Визуализация на весь экран: прячем строку состояния и кнопки навигации. */
        @JavascriptInterface
        public void setImmersive(boolean on) {
            a.runOnUiThread(() -> {
                Window w = a.getWindow();
                if (Build.VERSION.SDK_INT >= 30) {
                    WindowInsetsController c = w.getInsetsController();
                    if (c == null) return;
                    if (on) {
                        c.hide(WindowInsets.Type.systemBars());
                        c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    } else {
                        c.show(WindowInsets.Type.systemBars());
                    }
                } else {
                    //noinspection deprecation
                    w.getDecorView().setSystemUiVisibility(on
                            ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                            : 0);
                }
            });
        }

        /** Пока открыт «Визуал», экран не гаснет. */
        @JavascriptInterface
        public void keepScreenOn(boolean on) {
            a.runOnUiThread(() -> {
                if (on) a.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else a.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        /** Скачать трек (свободная музыка Jamendo) в «Музыка/Qwidamp» через системный загрузчик. */
        @JavascriptInterface
        public void download(String url, String fileName, String title) {
            a.runOnUiThread(() -> {
                try {
                    String name = fileName.replaceAll("[\\\\/:*?\"<>|]", "_");
                    DownloadManager dm = a.getSystemService(DownloadManager.class);
                    DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url))
                            .setTitle(title)
                            .setDescription("Qwidamp · Jamendo")
                            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                            .setDestinationInExternalPublicDir(Environment.DIRECTORY_MUSIC, "Qwidamp/" + name);
                    req.allowScanningByMediaScanner();
                    dm.enqueue(req);
                    a.js("qwidamp.toast(" + jsStr("Скачиваю в «Музыка/Qwidamp»: " + name) + ")");
                } catch (Exception e) {
                    Diag.add(App.store(), "скачивание", fileName + ": " + e);
                    a.js("qwidamp.toast(" + jsStr("Не удалось скачать: " + e.getMessage()) + ")");
                }
            });
        }

        /** Полностью закрыть приложение (крестик окна Winamp → «Закрыть»). */
        @JavascriptInterface
        public void exitApp() {
            a.runOnUiThread(() -> {
                PlaybackService.stop(a);
                a.finishAndRemoveTask();
                a.ui.postDelayed(() -> android.os.Process.killProcess(android.os.Process.myPid()), 400);
            });
        }

        @JavascriptInterface
        public void copy(String text) {
            a.runOnUiThread(() -> {
                ClipboardManager cm = a.getSystemService(ClipboardManager.class);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Qwidamp", text));
            });
        }

        @JavascriptInterface
        public void installUpdate(String url, String version) {
            if (!BuildConfig.SELF_UPDATE) return; // версия из F-Droid обновляется через F-Droid
            a.runOnUiThread(() -> a.installUpdate(url, version));
        }

        /** false — сборка для F-Droid: своё обновление выключено. */
        @JavascriptInterface
        public boolean selfUpdate() { return BuildConfig.SELF_UPDATE; }

        /** Попросить не ограничивать приложение в фоне (из самодиагностики). */
        @JavascriptInterface
        @SuppressLint("BatteryLife")
        public void fixBattery() {
            a.runOnUiThread(() -> {
                try {
                    a.startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + a.getPackageName())));
                } catch (Exception e) {
                    try { a.startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); } catch (Exception ignored) { }
                }
            });
        }

        @JavascriptInterface
        public void openUrl(String url) {
            a.runOnUiThread(() -> a.openExternal(url));
        }
    }
}

package ru.anridro.qwidamp;

import android.app.Application;
import android.app.NotificationManager;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.PowerManager;
import android.util.Log;
import android.webkit.WebView;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/** Запускает локальный сервер один раз на весь процесс, ловит сбои. */
public class App extends Application {
    public static final int PORT = 38457;
    private static LocalServer server;
    private static LocalServer.Store store;

    @Override
    public void onCreate() {
        super.onCreate();
        final SharedPreferences prefs = getSharedPreferences("qwidamp", MODE_PRIVATE);
        store = new LocalServer.Store() {
            @Override public String get(String key) { return prefs.getString(key, null); }
            @Override public void put(String key, String value) {
                // журнал и сбой пишем сразу на диск: процесс может вот-вот завершиться
                if (key.equals("lastCrash") || key.equals("diagLog") || key.equals("crashUnseen")) prefs.edit().putString(key, value).commit();
                else prefs.edit().putString(key, value).apply();
            }
        };
        MainActivity.appContext = this;
        final String version = version();
        final Thread.UncaughtExceptionHandler prev = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            Diag.crash(store, version + " · Android " + Build.VERSION.RELEASE, e);
            if (prev != null) prev.uncaughtException(t, e);
        });

        LocalServer.Assets assets = path -> {
            try {
                return getAssets().open("web/" + path);
            } catch (FileNotFoundException e) {
                return null;
            }
        };
        server = new LocalServer(store, assets, getFilesDir());
        server.appVersion = version;
        server.deviceInfo = this::deviceInfo;
        server.metered = () -> {
            ConnectivityManager cm = getSystemService(ConnectivityManager.class);
            return cm != null && cm.isActiveNetworkMetered();
        };
        try {
            server.nas = new SmbNas();
        } catch (Throwable e) {
            Diag.add(store, "NAS", "SMB не загрузился: " + e);
        }
        try {
            server.start(PORT);
        } catch (IOException e) {
            Log.e("Qwidamp", "server start failed", e);
            Diag.add(store, "сервер", "не запустился: " + e);
        }
    }

    public static LocalServer server() { return server; }
    public static LocalServer.Store store() { return store; }

    public static String startUrl() {
        return "http://127.0.0.1:" + server.getPort() + "/?k=" + server.getSecret();
    }

    @SuppressWarnings("deprecation")
    String version() {
        try {
            PackageInfo pi = getPackageManager().getPackageInfo(getPackageName(), 0);
            long code = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : pi.versionCode;
            return pi.versionName + " (" + code + ")";
        } catch (Exception e) {
            return "?";
        }
    }

    /** Устройство, разрешения и сеть — для самодиагностики. */
    String deviceInfo() {
        StringBuilder sb = new StringBuilder();
        sb.append("Устройство: ").append(Build.MANUFACTURER).append(' ').append(Build.MODEL)
                .append(", Android ").append(Build.VERSION.RELEASE).append(" (API ").append(Build.VERSION.SDK_INT).append(")\n");
        try {
            PackageInfo wv = WebView.getCurrentWebViewPackage();
            if (wv != null) sb.append("WebView: ").append(wv.packageName).append(' ').append(wv.versionName).append('\n');
        } catch (Throwable ignored) { }
        sb.append("\n— Разрешения и фон\n");
        NotificationManager nm = getSystemService(NotificationManager.class);
        sb.append("Уведомления: ").append(nm != null && nm.areNotificationsEnabled() ? "разрешены" : "ЗАПРЕЩЕНЫ — не будет кнопок в шторке").append('\n');
        PowerManager pm = getSystemService(PowerManager.class);
        sb.append("Экономия батареи для Qwidamp: ")
                .append(pm != null && pm.isIgnoringBatteryOptimizations(getPackageName()) ? "отключена (хорошо)" : "включена — Android может останавливать музыку в фоне")
                .append('\n');
        sb.append("Установка обновлений: ").append(getPackageManager().canRequestPackageInstalls() ? "разрешена" : "не разрешена (спросит при первом обновлении)").append('\n');
        sb.append("\n— Сеть\n");
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        String net = "нет данных";
        if (cm != null) {
            Network n = cm.getActiveNetwork();
            NetworkCapabilities cap = n != null ? cm.getNetworkCapabilities(n) : null;
            if (cap == null) net = "НЕТ ПОДКЛЮЧЕНИЯ";
            else {
                List<String> t = new ArrayList<>();
                if (cap.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) t.add("Wi-Fi");
                if (cap.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)) t.add("мобильная");
                if (cap.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) t.add("VPN");
                if (cap.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) t.add("Ethernet");
                net = (t.isEmpty() ? "есть" : String.join(", ", t))
                        + (cap.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) ? "" : ", интернет не подтверждён");
            }
        }
        sb.append("Подключение: ").append(net).append('\n');
        sb.append("Локальный сервер: порт ").append(server != null ? server.getPort() : -1).append('\n');
        return sb.toString();
    }
}

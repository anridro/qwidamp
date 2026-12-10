package ru.anridro.qwidamp;

import android.app.Application;
import android.content.SharedPreferences;
import android.util.Log;

import java.io.FileNotFoundException;
import java.io.IOException;

/** Запускает локальный сервер один раз на весь процесс. */
public class App extends Application {
    public static final int PORT = 38457;
    private static LocalServer server;

    @Override
    public void onCreate() {
        super.onCreate();
        final SharedPreferences prefs = getSharedPreferences("qwidamp", MODE_PRIVATE);
        LocalServer.Store store = new LocalServer.Store() {
            @Override public String get(String key) { return prefs.getString(key, null); }
            @Override public void put(String key, String value) { prefs.edit().putString(key, value).apply(); }
        };
        LocalServer.Assets assets = path -> {
            try {
                return getAssets().open("web/" + path);
            } catch (FileNotFoundException e) {
                return null;
            }
        };
        server = new LocalServer(store, assets, getFilesDir());
        try {
            server.start(PORT);
        } catch (IOException e) {
            Log.e("Qwidamp", "server start failed", e);
        }
    }

    public static LocalServer server() { return server; }

    public static String startUrl() {
        return "http://127.0.0.1:" + server.getPort() + "/?k=" + server.getSecret();
    }
}

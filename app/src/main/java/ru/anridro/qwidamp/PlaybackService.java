package ru.anridro.qwidamp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.drawable.Icon;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Фоновое воспроизведение: держит процесс живым, показывает уведомление с кнопками
 * и принимает команды с наушников / экрана блокировки (MediaSession).
 * Сам звук играет WebView (Webamp), сервис только пересылает ему команды.
 */
public class PlaybackService extends Service {
    static final String CHANNEL = "playback";
    static final int NOTIF_ID = 1;
    static final String ACTION_CMD = "ru.anridro.qwidamp.CMD";
    static final String ACTION_UPDATE = "ru.anridro.qwidamp.UPDATE";

    // Текущее состояние (общее для процесса)
    static volatile String title = "Qwidamp", artist = "", coverUrl;
    static volatile Bitmap cover;
    static volatile boolean playing;
    private static PlaybackService instance;

    private MediaSession session;
    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private boolean foreground;
    private final Handler main = new Handler(Looper.getMainLooper());

    // ------------------------------------------------------------ вызовы из MainActivity

    static void updateTrack(Context c, String t, String a, String coverUrlNew) {
        title = t == null || t.isEmpty() ? "Qwidamp" : t;
        artist = a == null ? "" : a;
        if (coverUrlNew != null && !coverUrlNew.equals(coverUrl)) {
            coverUrl = coverUrlNew;
            cover = null;
            final String u = coverUrlNew;
            new Thread(() -> {
                Bitmap b = download(u);
                if (u.equals(coverUrl)) {
                    cover = b;
                    poke(c);
                }
            }).start();
        }
        poke(c);
    }

    static void updateState(Context c, String state) {
        boolean p = "PLAYING".equals(state);
        boolean changed = p != playing;
        playing = p;
        if (p || instance != null || changed) poke(c);
    }

    static void stop(Context c) {
        c.stopService(new Intent(c, PlaybackService.class));
    }

    private static void poke(Context c) {
        Intent i = new Intent(c, PlaybackService.class).setAction(ACTION_UPDATE);
        try {
            if (playing && !(instance != null && instance.foreground)) c.startForegroundService(i.putExtra("fg", true));
            else if (instance != null) c.startService(i);
        } catch (Exception ignored) {
            // Android может запретить запуск из фона — обновим уведомление при следующем событии
        }
    }

    private static Bitmap download(String url) {
        try {
            HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
            con.setConnectTimeout(10000);
            con.setReadTimeout(15000);
            try (InputStream in = con.getInputStream()) {
                return BitmapFactory.decodeStream(in);
            }
        } catch (Exception e) {
            return null;
        }
    }

    // ------------------------------------------------------------ сервис

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "Воспроизведение", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);

        session = new MediaSession(this, "Qwidamp");
        session.setCallback(new MediaSession.Callback() {
            @Override public void onPlay() { MainActivity.command("play"); }
            @Override public void onPause() { MainActivity.command("pause"); }
            @Override public void onSkipToNext() { MainActivity.command("next"); }
            @Override public void onSkipToPrevious() { MainActivity.command("prev"); }
            @Override public void onStop() { MainActivity.command("stop"); }
        });
        session.setActive(true);

        PowerManager pm = getSystemService(PowerManager.class);
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Qwidamp:playback");
        wakeLock.setReferenceCounted(false);
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wm != null) {
            wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "Qwidamp:stream");
            wifiLock.setReferenceCounted(false);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_CMD.equals(intent.getAction())) {
            String cmd = intent.getStringExtra("cmd");
            if (cmd != null) MainActivity.command(cmd);
            if ("toggle".equals(cmd)) playing = !playing; // мгновенно меняем кнопку, точное состояние придёт из плеера
        }
        if (intent != null && intent.getBooleanExtra("fg", false) && !foreground) {
            // запущены через startForegroundService — уведомление обязательно, даже если уже пауза
            goForeground(build());
        }
        refresh();
        return START_NOT_STICKY;
    }

    private void refresh() {
        // метаданные для экрана блокировки, часов, Bluetooth
        MediaMetadata.Builder md = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist);
        if (cover != null) md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover);
        session.setMetadata(md.build());
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP)
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, PlaybackState.PLAYBACK_POSITION_UNKNOWN, 1f)
                .build());

        Notification n = build();
        if (playing) {
            goForeground(n);
            if (!wakeLock.isHeld()) wakeLock.acquire(6 * 60 * 60 * 1000L);
            if (wifiLock != null && !wifiLock.isHeld()) wifiLock.acquire();
        } else {
            if (foreground) {
                stopForeground(STOP_FOREGROUND_DETACH);
                foreground = false;
            }
            getSystemService(NotificationManager.class).notify(NOTIF_ID, n);
            if (wakeLock.isHeld()) wakeLock.release();
            if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        }
    }

    private void goForeground(Notification n) {
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTIF_ID, n);
            foreground = true;
        } catch (Exception e) {
            // Android 12+ может запретить из фона — просто покажем обычное уведомление
            getSystemService(NotificationManager.class).notify(NOTIF_ID, n);
        }
    }

    private PendingIntent cmd(String c, int code) {
        Intent i = new Intent(this, PlaybackService.class).setAction(ACTION_CMD).putExtra("cmd", c);
        return PendingIntent.getService(this, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification build() {
        Intent open = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent content = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(artist)
                .setContentIntent(content)
                .setDeleteIntent(cmd("stop", 9))
                .setOngoing(playing)
                .setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PUBLIC)
                .addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_prev), "Назад", cmd("prev", 1)).build())
                .addAction(new Notification.Action.Builder(Icon.createWithResource(this, playing ? R.drawable.ic_pause : R.drawable.ic_play),
                        playing ? "Пауза" : "Играть", cmd("toggle", 2)).build())
                .addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_next), "Вперёд", cmd("next", 3)).build())
                .addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_like), "Нравится", cmd("like", 4)).build())
                .setStyle(new Notification.MediaStyle().setMediaSession(session.getSessionToken()).setShowActionsInCompactView(0, 1, 2));
        if (cover != null) b.setLargeIcon(cover);
        return b.build();
    }

    @Override
    public void onDestroy() {
        instance = null;
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        session.release();
        getSystemService(NotificationManager.class).cancel(NOTIF_ID);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}

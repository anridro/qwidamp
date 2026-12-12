package ru.anridro.qwidamp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.media.browse.MediaBrowser;
import android.service.media.MediaBrowserService;
import java.util.ArrayList;
import java.util.List;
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
public class PlaybackService extends MediaBrowserService {
    static final String CHANNEL = "playback";
    static final int NOTIF_ID = 1;
    static final String ACTION_CMD = "ru.anridro.qwidamp.CMD";
    static final String ACTION_UPDATE = "ru.anridro.qwidamp.UPDATE";

    // Текущее состояние (общее для процесса)
    static volatile String title = "Qwidamp", artist = "", coverUrl;
    static volatile Bitmap cover;
    static volatile boolean playing, liked;
    static volatile String quality = "", source = "";  // для виджетов: «MP3 320» / «FLAC», «Моя волна» / «Радио» …
    static volatile long positionMs = PlaybackState.PLAYBACK_POSITION_UNKNOWN, durationMs = -1, positionAt;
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

    /** Дополнительно для виджетов: лайк, качество, источник. */
    static void updateInfo(Context c, boolean like, String q, String src) {
        liked = like;
        quality = q == null ? "" : q;
        source = src == null ? "" : src;
        QwidampWidget.updateAll(c);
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

    /** Позиция и длительность — для виджетов магнитолы, часов и экрана блокировки. */
    static void updatePosition(Context c, double posSec, double lenSec) {
        positionMs = posSec >= 0 ? (long) (posSec * 1000) : PlaybackState.PLAYBACK_POSITION_UNKNOWN;
        durationMs = lenSec > 0 && !Double.isInfinite(lenSec) ? (long) (lenSec * 1000) : -1;
        positionAt = android.os.SystemClock.elapsedRealtime();
        PlaybackService s = instance;
        if (s != null) s.main.post(s::updateSession);
        QwidampWidget.updateProgress(c);
    }

    private static Bitmap download(String url) {
        try {
            boolean local = url.startsWith("/");
            if (local) url = "http://127.0.0.1:" + App.server().getPort() + url; // обложка из папки NAS
            HttpURLConnection con = (HttpURLConnection) new URL(url).openConnection();
            if (local) con.setRequestProperty("Cookie", "yk=" + App.server().getSecret());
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
            @Override public void onSeekTo(long pos) { MainActivity.command("seek:" + (pos / 1000.0)); }
            @Override public void onPlayFromMediaId(String id, android.os.Bundle extras) {
                MainActivity.command("wave".equals(id) ? "wave" : "play");
            }
        });
        session.setFlags(MediaSession.FLAG_HANDLES_MEDIA_BUTTONS | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
        Intent launch = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        session.setSessionActivity(PendingIntent.getActivity(this, 60, launch, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        session.setActive(true);
        setSessionToken(session.getSessionToken()); // лаунчер магнитолы подключается через медиа-браузер
        updateSession();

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

    /** Медиасессия: её читают виджет музыки магнитолы (Teyes и др.), руль, Bluetooth, часы, экран блокировки. */
    void updateSession() {
        if (session == null) return;
        MediaMetadata.Builder md = new MediaMetadata.Builder()
                .putString(MediaMetadata.METADATA_KEY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_TITLE, title)
                .putString(MediaMetadata.METADATA_KEY_ARTIST, artist)
                .putString(MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE, artist);
        if (durationMs > 0) md.putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
        if (source != null && !source.isEmpty()) md.putString(MediaMetadata.METADATA_KEY_ALBUM, source);
        if (cover != null) {
            md.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, cover);
            md.putBitmap(MediaMetadata.METADATA_KEY_ART, cover);
        }
        session.setMetadata(md.build());
        long pos = positionMs;
        if (pos >= 0 && playing) pos += android.os.SystemClock.elapsedRealtime() - positionAt;
        session.setPlaybackState(new PlaybackState.Builder()
                .setActions(PlaybackState.ACTION_PLAY | PlaybackState.ACTION_PAUSE | PlaybackState.ACTION_PLAY_PAUSE
                        | PlaybackState.ACTION_SKIP_TO_NEXT | PlaybackState.ACTION_SKIP_TO_PREVIOUS | PlaybackState.ACTION_STOP
                        | (durationMs > 0 ? PlaybackState.ACTION_SEEK_TO : 0))
                .setState(playing ? PlaybackState.STATE_PLAYING : PlaybackState.STATE_PAUSED, pos, playing ? 1f : 0f)
                .build());
        legacyBroadcast();
        QwidampWidget.updateAll(this);
    }

    /**
     * Старые «музыкальные» широковещательные сообщения (как у стандартного плеера Android).
     * Их слушают лаунчеры и виджеты многих магнитол (в т.ч. на Teyes), скробблеры и часы,
     * которые не читают медиасессию. Шлём только при смене трека или паузе — не на каждую секунду.
     */
    private String lastLegacy = null;
    private void legacyBroadcast() {
        String key = title + "\u0001" + artist + "\u0001" + playing + "\u0001" + durationMs;
        if (key.equals(lastLegacy)) return;
        boolean trackChanged = lastLegacy == null || !lastLegacy.startsWith(title + "\u0001" + artist + "\u0001");
        lastLegacy = key;
        try {
            for (String action : trackChanged
                    ? new String[]{"com.android.music.metachanged", "com.android.music.playstatechanged"}
                    : new String[]{"com.android.music.playstatechanged"}) {
                Intent i = new Intent(action)
                        .putExtra("track", title).putExtra("artist", artist)
                        .putExtra("album", source == null ? "" : source)
                        .putExtra("playing", playing).putExtra("isPlaying", playing)
                        .putExtra("duration", durationMs > 0 ? durationMs : 0L)
                        .putExtra("position", Math.max(0L, positionMs))
                        .putExtra("package", getPackageName());
                sendBroadcast(i);
            }
        } catch (Exception ignored) { }
    }

    private void refresh() {
        updateSession();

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
        playing = false;
        QwidampWidget.updateAll(this);
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        if (wifiLock != null && wifiLock.isHeld()) wifiLock.release();
        session.release();
        getSystemService(NotificationManager.class).cancel(NOTIF_ID);
        super.onDestroy();
    }

    // ------------------------------------------------------------ медиа-браузер (лаунчеры магнитол, Android Auto-подобные оболочки)

    @Override
    public BrowserRoot onGetRoot(String clientPackageName, int clientUid, android.os.Bundle rootHints) {
        return new BrowserRoot("root", null);
    }

    @Override
    public void onLoadChildren(String parentId, Result<List<MediaBrowser.MediaItem>> result) {
        List<MediaBrowser.MediaItem> items = new ArrayList<>();
        if ("root".equals(parentId)) {
            items.add(item("resume", "Продолжить", "То, что играло последним"));
            items.add(item("wave", "Моя волна", "Яндекс Музыка"));
        }
        result.sendResult(items);
    }

    private static MediaBrowser.MediaItem item(String id, String t, String sub) {
        return new MediaBrowser.MediaItem(new android.media.MediaDescription.Builder().setMediaId(id).setTitle(t).setSubtitle(sub).build(),
                MediaBrowser.MediaItem.FLAG_PLAYABLE);
    }
}

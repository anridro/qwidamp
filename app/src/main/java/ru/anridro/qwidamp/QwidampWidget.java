package ru.anridro.qwidamp;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.SystemClock;
import android.widget.RemoteViews;

/**
 * Виджеты на рабочий стол (телефон, магнитола). Пять вариантов — каждый отдельно в списке виджетов:
 *  «Плеер» (этот класс)  — обложка, название, ⏮ ⏯ ⏭;
 *  «Кнопки»  (Mini)      — только ♥ ⏮ ⏯ ⏹ ⏭ и «Моя волна»;
 *  «Полный»  (Full)      — обложка, название, источник и качество, время, прогресс, все кнопки;
 *  «Winamp»  (Classic)   — чёрное табло с зелёными цифрами и кнопками как в Winamp 2;
 *  «Обложка» (Cover)     — обложка 2×2 с кнопкой ▶/⏸ посередине;
 *  «Радио»   (Radio)     — четыре станции из «★ Избранного», ⏯ и ⏭;
 *  «Для авто» (Car)      — крупное название и большие кнопки ⏮ ⏯ ⏭ (магнитола, Teyes CC3).
 * Если приложение закрыто, кнопки открывают его и сразу выполняют команду.
 */
public class QwidampWidget extends AppWidgetProvider {
    static final String ACTION = "ru.anridro.qwidamp.WIDGET";

    public static class Mini extends QwidampWidget { }
    public static class Full extends QwidampWidget { }
    public static class Classic extends QwidampWidget { }
    public static class Cover extends QwidampWidget { }
    public static class Radio extends QwidampWidget { }
    public static class Car extends QwidampWidget { }

    @Override
    public void onUpdate(Context c, AppWidgetManager m, int[] ids) {
        updateAll(c);
    }

    @Override
    public void onReceive(Context c, Intent i) {
        super.onReceive(c, i);
        if (ACTION.equals(i.getAction())) {
            String cmd = i.getStringExtra("cmd");
            if (cmd != null) MainActivity.command(cmd);
        }
    }

    private static final String[] CMDS = {"prev", "toggle", "next", "stop", "like", "wave", "quality", "play", "pause",
            "radio:0", "radio:1", "radio:2", "radio:3"};

    private static PendingIntent button(Context c, String cmd) {
        int code = 1;
        for (int k = 0; k < CMDS.length; k++) if (CMDS[k].equals(cmd)) code = k + 1;
        if (MainActivity.alive()) {
            Intent i = new Intent(c, QwidampWidget.class).setAction(ACTION).putExtra("cmd", cmd);
            return PendingIntent.getBroadcast(c, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        }
        Intent i = new Intent(c, MainActivity.class).putExtra("cmd", cmd).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, 100 + code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private static final Class<?>[] KINDS = {QwidampWidget.class, Mini.class, Full.class, Classic.class, Cover.class, Radio.class, Car.class};

    static void updateAll(Context ctx) {
        updateKinds(ctx, KINDS);
    }

    /** Только виджеты со временем и прогрессом — их обновляем при смене позиции. */
    static void updateProgress(Context ctx) {
        updateKinds(ctx, new Class<?>[]{Full.class, Classic.class});
    }

    private static void updateKinds(Context ctx, Class<?>[] kinds) {
        Context c = ctx.getApplicationContext();
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        for (Class<?> k : kinds) {
            try {
                int[] ids = m.getAppWidgetIds(new ComponentName(c, k));
                if (ids != null && ids.length > 0) m.updateAppWidget(ids, build(c, k));
            } catch (Throwable ignored) { }
        }
    }

    private static Bitmap scaledCover(int max) {
        Bitmap cover = PlaybackService.cover;
        if (cover == null) return null;
        int w = cover.getWidth(), h = cover.getHeight();
        if (w <= max && h <= max) return cover;
        return Bitmap.createScaledBitmap(cover, max, Math.max(1, max * h / Math.max(1, w)), true);
    }

    static String fmt(long ms) {
        long s = Math.max(0, ms / 1000);
        return (s / 60) + ":" + (s % 60 < 10 ? "0" : "") + (s % 60);
    }

    /** Названия избранных станций для виджета «Радио» (присылает интерфейс). */
    static String[] radioFavs(Context c) {
        String[] out = new String[4];
        try {
            org.json.JSONArray a = new org.json.JSONArray(c.getSharedPreferences("qwidamp", Context.MODE_PRIVATE).getString("radioFavs", "[]"));
            for (int k = 0; k < 4 && k < a.length(); k++) out[k] = a.optString(k, null);
        } catch (Exception ignored) { }
        return out;
    }

    private static final int[] STATION_IDS = {R.id.w_r1, R.id.w_r2, R.id.w_r3, R.id.w_r4};

    private static RemoteViews buildRadio(Context c) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget_radio);
        boolean running = MainActivity.alive();
        boolean playing = running && PlaybackService.playing;
        boolean radio = running && "Радио".equals(PlaybackService.source);
        v.setTextViewText(R.id.w_title, radio ? PlaybackService.artist.isEmpty() ? "★ Радио" : PlaybackService.artist : "★ Радио");
        v.setTextViewText(R.id.w_artist, radio ? PlaybackService.title : "Выберите станцию");
        v.setImageViewResource(R.id.w_play, playing ? R.drawable.ic_pause : R.drawable.ic_play);
        v.setOnClickPendingIntent(R.id.w_play, button(c, "toggle"));
        v.setOnClickPendingIntent(R.id.w_next, button(c, "next"));
        v.setOnClickPendingIntent(R.id.w_text, PendingIntent.getActivity(c, 51, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        String[] favs = radioFavs(c);
        boolean any = false;
        for (int k = 0; k < 4; k++) {
            String name = favs[k];
            any |= name != null && !name.isEmpty();
            v.setTextViewText(STATION_IDS[k], name == null || name.isEmpty() ? "—" : name);
            v.setOnClickPendingIntent(STATION_IDS[k], button(c, "radio:" + k));
        }
        if (!any) v.setTextViewText(STATION_IDS[0], "★ — отметьте станции во вкладке «Радио»");
        return v;
    }

    private static RemoteViews build(Context c, Class<?> kind) {
        if (kind == Radio.class) return buildRadio(c);
        boolean car = kind == Car.class;
        boolean mini = kind == Mini.class, full = kind == Full.class, classic = kind == Classic.class, coverOnly = kind == Cover.class;
        int layout = mini ? R.layout.widget_mini : full ? R.layout.widget_full : classic ? R.layout.widget_classic
                : coverOnly ? R.layout.widget_cover : car ? R.layout.widget_car : R.layout.widget;
        RemoteViews v = new RemoteViews(c.getPackageName(), layout);
        boolean running = MainActivity.alive();
        boolean playing = running && PlaybackService.playing;
        String title = running ? PlaybackService.title : "Qwidamp";
        String artist = running ? PlaybackService.artist : "Нажмите ▶, чтобы продолжить";

        PendingIntent open = PendingIntent.getActivity(c, 50, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);

        // кнопки
        if (!classic) {
            v.setImageViewResource(R.id.w_play, playing ? R.drawable.ic_pause : R.drawable.ic_play);
            v.setOnClickPendingIntent(R.id.w_play, button(c, "toggle"));
        }
        if (!coverOnly) v.setOnClickPendingIntent(R.id.w_prev, button(c, "prev"));
        v.setOnClickPendingIntent(R.id.w_next, button(c, "next"));
        if (mini || full || classic) v.setOnClickPendingIntent(R.id.w_stop, button(c, "stop"));
        if (mini || full) {
            v.setOnClickPendingIntent(R.id.w_like, button(c, "like"));
            v.setOnClickPendingIntent(R.id.w_wave, button(c, "wave"));
            v.setInt(R.id.w_like, "setColorFilter", running && PlaybackService.liked ? 0xFF00FF3C : 0xFF6E6E86);
        }
        if (classic) {
            v.setOnClickPendingIntent(R.id.w_playonly, button(c, "play"));
            v.setOnClickPendingIntent(R.id.w_pause, button(c, "pause"));
        }

        // текст и обложка
        if (!mini) {
            v.setTextViewText(R.id.w_title, classic ? (title + (artist.isEmpty() || !running ? "" : " — " + artist)).toUpperCase() : title);
            if (!classic) v.setTextViewText(R.id.w_artist, artist);
            v.setOnClickPendingIntent(R.id.w_text, open);
        }
        if (!mini && !classic) {
            Bitmap b = running ? scaledCover(coverOnly || full ? 400 : 256) : null;
            if (b != null) v.setImageViewBitmap(R.id.w_cover, b);
            else v.setImageViewResource(R.id.w_cover, R.drawable.ic_launcher_fg);
            v.setOnClickPendingIntent(R.id.w_cover, coverOnly ? button(c, "toggle") : open);
        }

        // время, прогресс, качество
        if (full || classic) {
            long pos = PlaybackService.positionMs, dur = PlaybackService.durationMs;
            if (!running || pos < 0) pos = 0;
            else if (playing) pos += SystemClock.elapsedRealtime() - PlaybackService.positionAt;
            v.setChronometer(R.id.w_time, SystemClock.elapsedRealtime() - pos, null, playing);
            String q = running ? PlaybackService.quality : "";
            String src = running ? PlaybackService.source : "";
            if (full) {
                v.setProgressBar(R.id.w_progress, 1000, dur > 0 ? (int) Math.min(1000, pos * 1000 / dur) : 0, false);
                v.setTextViewText(R.id.w_dur, dur > 0 ? fmt(dur) : running && pos > 0 ? "∞" : "");
                v.setTextViewText(R.id.w_info, src + (src.isEmpty() || q.isEmpty() ? "" : " · ") + q);
                v.setTextViewText(R.id.w_quality, q.isEmpty() ? "HQ" : q.replace("MP3 ", ""));
                v.setOnClickPendingIntent(R.id.w_quality, button(c, "quality"));
            } else {
                v.setTextViewText(R.id.w_state, playing ? "▶" : running && pos > 0 ? "❚❚" : "■");
                v.setTextViewText(R.id.w_info, (q.isEmpty() ? "" : q.toUpperCase()) + (dur > 0 ? "  " + fmt(dur) : "") + (src.isEmpty() ? "" : "  " + src.toUpperCase()));
            }
        }
        return v;
    }
}

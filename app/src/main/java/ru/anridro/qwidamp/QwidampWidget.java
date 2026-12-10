package ru.anridro.qwidamp;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.widget.RemoteViews;

/**
 * Виджет воспроизведения на рабочий стол (телефон, магнитола): обложка, название, ⏮ ⏯ ⏭.
 * Если приложение закрыто, кнопки открывают его и сразу выполняют команду.
 */
public class QwidampWidget extends AppWidgetProvider {
    static final String ACTION = "ru.anridro.qwidamp.WIDGET";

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

    private static PendingIntent button(Context c, String cmd, int code) {
        if (MainActivity.alive()) {
            Intent i = new Intent(c, QwidampWidget.class).setAction(ACTION).putExtra("cmd", cmd);
            return PendingIntent.getBroadcast(c, code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        }
        Intent i = new Intent(c, MainActivity.class).putExtra("cmd", cmd).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        return PendingIntent.getActivity(c, 100 + code, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    static void updateAll(Context ctx) {
        try {
            Context c = ctx.getApplicationContext();
            AppWidgetManager m = AppWidgetManager.getInstance(c);
            int[] ids = m.getAppWidgetIds(new ComponentName(c, QwidampWidget.class));
            if (ids == null || ids.length == 0) return;
            RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
            boolean running = MainActivity.alive();
            v.setTextViewText(R.id.w_title, running ? PlaybackService.title : "Qwidamp");
            v.setTextViewText(R.id.w_artist, running ? PlaybackService.artist : "Нажмите ▶, чтобы продолжить");
            v.setImageViewResource(R.id.w_play, PlaybackService.playing && running ? R.drawable.ic_pause : R.drawable.ic_play);
            Bitmap cover = running ? PlaybackService.cover : null;
            if (cover != null) {
                int w = cover.getWidth(), h = cover.getHeight();
                if (w > 256 || h > 256) cover = Bitmap.createScaledBitmap(cover, 256, Math.max(1, 256 * h / Math.max(1, w)), true);
                v.setImageViewBitmap(R.id.w_cover, cover);
            } else {
                v.setImageViewResource(R.id.w_cover, R.drawable.ic_launcher_fg);
            }
            Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            PendingIntent openPi = PendingIntent.getActivity(c, 50, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
            v.setOnClickPendingIntent(R.id.w_cover, openPi);
            v.setOnClickPendingIntent(R.id.w_text, openPi);
            v.setOnClickPendingIntent(R.id.w_prev, button(c, "prev", 1));
            v.setOnClickPendingIntent(R.id.w_play, button(c, "toggle", 2));
            v.setOnClickPendingIntent(R.id.w_next, button(c, "next", 3));
            m.updateAppWidget(ids, v);
        } catch (Throwable ignored) { }
    }
}

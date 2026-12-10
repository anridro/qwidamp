package ru.anridro.qwidamp;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.view.KeyEvent;

/** Кнопки руля магнитолы и гарнитуры, если активной медиасессии нет (приложение закрыто). */
public class MediaButtonReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent i) {
        KeyEvent e = i.getParcelableExtra(Intent.EXTRA_KEY_EVENT);
        if (e == null || e.getAction() != KeyEvent.ACTION_DOWN) return;
        switch (e.getKeyCode()) {
            case KeyEvent.KEYCODE_MEDIA_PLAY: MainActivity.command("play"); break;
            case KeyEvent.KEYCODE_MEDIA_PAUSE: MainActivity.command("pause"); break;
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE:
            case KeyEvent.KEYCODE_HEADSETHOOK: MainActivity.command("toggle"); break;
            case KeyEvent.KEYCODE_MEDIA_NEXT: MainActivity.command("next"); break;
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS: MainActivity.command("prev"); break;
            default: break;
        }
    }
}

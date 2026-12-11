package ru.anridro.qwidamp;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * Журнал ошибок и последний сбой — как в LiveRadar.
 * Журнал: последние 60 ошибок (сбои приложения, ошибки API, потока, интерфейса) с временем и источником;
 * одинаковая ошибка подряд не дублируется, а увеличивает счётчик.
 * Без зависимостей от Android: хранение через LocalServer.Store.
 */
public final class Diag {
    private Diag() { }

    static final int MAX = 60;
    public static final String REPO = "https://github.com/anridro/qwidamp";
    private static final Object LOCK = new Object();
    private static final String SEP = "\u001e"; // между записями
    private static final String FS = "\u001f";  // между полями

    static String now(long t) {
        return new SimpleDateFormat("dd.MM.yyyy HH:mm:ss", new Locale("ru")).format(new Date(t));
    }

    /** Добавить ошибку в журнал. */
    public static void add(LocalServer.Store s, String src, String msg) {
        if (s == null || msg == null || msg.trim().isEmpty()) return;
        msg = msg.replace(SEP, " ").replace(FS, " ").trim();
        src = src.replace(SEP, " ").replace(FS, " ");
        if (msg.length() > 1500) msg = msg.substring(0, 1500) + "…";
        synchronized (LOCK) {
            List<String[]> list = read(s);
            long t = System.currentTimeMillis();
            if (!list.isEmpty()) {
                String[] last = list.get(list.size() - 1);
                if (last[1].equals(src) && last[2].equals(msg)) {
                    last[0] = String.valueOf(t);
                    last[3] = String.valueOf(Integer.parseInt(last[3]) + 1);
                    write(s, list);
                    return;
                }
            }
            list.add(new String[]{String.valueOf(t), src, msg, "1"});
            while (list.size() > MAX) list.remove(0);
            write(s, list);
        }
    }

    private static List<String[]> read(LocalServer.Store s) {
        List<String[]> out = new ArrayList<>();
        String raw = s.get("diagLog");
        if (raw == null || raw.isEmpty()) return out;
        for (String e : raw.split(SEP)) {
            String[] f = e.split(FS, -1);
            if (f.length == 4) out.add(f);
        }
        return out;
    }

    private static void write(LocalServer.Store s, List<String[]> list) {
        StringBuilder b = new StringBuilder();
        for (String[] f : list) {
            if (b.length() > 0) b.append(SEP);
            b.append(f[0]).append(FS).append(f[1]).append(FS).append(f[2]).append(FS).append(f[3]);
        }
        s.put("diagLog", b.toString());
    }

    /** Записи журнала, новые сверху. */
    public static List<String> lines(LocalServer.Store s) {
        List<String> out = new ArrayList<>();
        List<String[]> list = read(s);
        for (int i = list.size() - 1; i >= 0; i--) {
            String[] f = list.get(i);
            int n = Integer.parseInt(f[3]);
            out.add(now(Long.parseLong(f[0])) + " · " + f[1] + (n > 1 ? " (×" + n + ")" : "") + "\n" + f[2]);
        }
        return out;
    }

    public static int count(LocalServer.Store s) {
        return read(s).size();
    }

    public static void clear(LocalServer.Store s) {
        s.put("diagLog", "");
        s.put("lastCrash", "");
    }

    /** Записать сбой приложения (из обработчика необработанных исключений). */
    public static void crash(LocalServer.Store s, String version, Throwable e) {
        try {
            StringWriter sw = new StringWriter();
            e.printStackTrace(new PrintWriter(sw));
            String text = now(System.currentTimeMillis()) + " · " + version + "\n" + sw;
            if (text.length() > 6000) text = text.substring(0, 6000);
            s.put("lastCrash", text);
            s.put("crashUnseen", "1");
            String[] ls = sw.toString().split("\n", 3);
            add(s, "сбой приложения", ls.length > 1 ? ls[0] + " " + ls[1].trim() : ls[0]);
        } catch (Throwable ignored) { }
    }

    public static String lastCrash(LocalServer.Store s) {
        String c = s.get("lastCrash");
        return c == null ? "" : c;
    }

    /** Сравнение версий «1.2.10» и «1.3»: >0, если a новее b. */
    /** Сравнение версий: 1.10.2 < 1.11.0-beta.1 < 1.11.0-beta.2 < 1.11.0 (бета ниже выпуска с тем же номером). */
    public static int cmp(String a, String b) {
        a = a.replaceFirst("^v", "").trim(); b = b.replaceFirst("^v", "").trim();
        String ac = a.replaceFirst("-.*$", ""), bc = b.replaceFirst("-.*$", "");
        String[] x = ac.split("\\."), y = bc.split("\\.");
        for (int i = 0; i < Math.max(x.length, y.length); i++) {
            int p = i < x.length ? num(x[i]) : 0, q = i < y.length ? num(y[i]) : 0;
            if (p != q) return Integer.compare(p, q);
        }
        boolean ap = a.contains("-"), bp = b.contains("-");
        if (ap != bp) return ap ? -1 : 1;
        if (!ap) return 0;
        return Integer.compare(num(a.replaceFirst("^[^-]*-", "")), num(b.replaceFirst("^[^-]*-", "")));
    }

    static int num(String s) {
        try {
            return Integer.parseInt(s.replaceAll("\\D", ""));
        } catch (NumberFormatException e) {
            return 0;
        }
    }
}

package ru.anridro.qwidamp;

import java.io.IOException;
import java.io.InputStream;
import java.util.List;

/** Доступ к сетевой папке (на Android — SMB через jcifs-ng, в тестах — обычная папка). */
public interface Nas {

    final class Entry {
        public String name;
        public boolean dir;
        public long size;
    }

    /** Разобранный адрес: \\host\share\путь или smb://host/share/путь. */
    final class Conn {
        public String host, share, base = "", user = "", pass = "", domain = "";

        public static Conn parse(String address) throws IOException {
            String a = address == null ? "" : address.trim().replace('\\', '/');
            a = a.replaceFirst("^(?i)smb:", "").replaceFirst("^/+", "");
            String[] p = a.split("/+");
            if (p.length < 2 || p[0].isEmpty() || p[1].isEmpty())
                throw new IOException("Адрес папки должен быть вида \\\\192.168.1.57\\music");
            Conn c = new Conn();
            c.host = p[0];
            c.share = p[1];
            StringBuilder b = new StringBuilder();
            for (int i = 2; i < p.length; i++) if (!p[i].isEmpty()) b.append(b.length() > 0 ? "/" : "").append(p[i]);
            c.base = b.toString();
            return c;
        }

        /** Путь от корня общей папки: base + относительный путь. */
        public String full(String rel) {
            String r = rel == null ? "" : rel.replace('\\', '/').replaceAll("^/+|/+$", "");
            if (r.contains("..")) throw new IllegalArgumentException("bad path");
            if (base.isEmpty()) return r;
            return r.isEmpty() ? base : base + "/" + r;
        }
    }

    List<Entry> list(Conn c, String path) throws IOException;

    long length(Conn c, String path) throws IOException;

    InputStream open(Conn c, String path, long offset) throws IOException;
}

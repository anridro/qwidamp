package ru.anridro.qwidamp;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.ConcurrentHashMap;

import jcifs.CIFSContext;
import jcifs.CIFSException;
import jcifs.config.PropertyConfiguration;
import jcifs.context.BaseContext;
import jcifs.smb.NtlmPasswordAuthenticator;
import jcifs.smb.SmbFile;
import jcifs.smb.SmbRandomAccessFile;

/** Сетевая папка по SMB 2/3 (Windows, TerraMaster, Synology, Samba) через jcifs-ng. */
public class SmbNas implements Nas {
    private CIFSContext base;
    private final Map<String, CIFSContext> contexts = new ConcurrentHashMap<>();

    private synchronized CIFSContext base() throws CIFSException {
        if (base == null) {
            Properties p = new Properties();
            p.setProperty("jcifs.smb.client.minVersion", "SMB202");
            p.setProperty("jcifs.smb.client.maxVersion", "SMB311");
            p.setProperty("jcifs.resolveOrder", "DNS,BCAST");
            p.setProperty("jcifs.smb.client.responseTimeout", "20000");
            p.setProperty("jcifs.smb.client.soTimeout", "35000");
            p.setProperty("jcifs.smb.client.connTimeout", "10000");
            p.setProperty("jcifs.smb.client.ipcSigningEnforced", "false");
            base = new BaseContext(new PropertyConfiguration(p));
        }
        return base;
    }

    private CIFSContext ctx(Conn c) throws CIFSException {
        String key = c.domain + "\\" + c.user + "\\" + c.pass;
        CIFSContext x = contexts.get(key);
        if (x == null) {
            if (c.user == null || c.user.isEmpty()) x = base().withGuestCrendentials();
            else x = base().withCredentials(new NtlmPasswordAuthenticator(c.domain, c.user, c.pass));
            contexts.put(key, x);
        }
        return x;
    }

    /** SmbFile по пути: сегменты добавляются по одному, чтобы пробелы и кириллица не ломали адрес. */
    private SmbFile file(Conn c, String path, boolean dir) throws IOException {
        SmbFile f = new SmbFile("smb://" + c.host + "/" + c.share + "/", ctx(c));
        String full = c.full(path);
        if (full.isEmpty()) return f;
        String[] seg = full.split("/");
        for (int i = 0; i < seg.length; i++) {
            boolean last = i == seg.length - 1;
            f = new SmbFile(f, seg[i] + (!last || dir ? "/" : ""));
        }
        return f;
    }

    @Override
    public List<Entry> list(Conn c, String path) throws IOException {
        List<Entry> out = new ArrayList<>();
        try (SmbFile d = file(c, path, true)) {
            for (SmbFile f : d.listFiles()) {
                try {
                    Entry e = new Entry();
                    String n = f.getName();
                    e.dir = n.endsWith("/");
                    e.name = e.dir ? n.substring(0, n.length() - 1) : n;
                    if (e.name.startsWith(".") || e.name.startsWith("@") || e.name.startsWith("#")) continue; // служебные папки NAS
                    e.size = e.dir ? 0 : f.length();
                    out.add(e);
                } finally {
                    f.close();
                }
            }
        }
        return out;
    }

    @Override
    public long length(Conn c, String path) throws IOException {
        try (SmbFile f = file(c, path, false)) {
            return f.length();
        }
    }

    @Override
    public InputStream open(Conn c, String path, long offset) throws IOException {
        final SmbFile f = file(c, path, false);
        final SmbRandomAccessFile raf = new SmbRandomAccessFile(f, "r");
        if (offset > 0) raf.seek(offset);
        return new InputStream() {
            @Override public int read() throws IOException { return raf.read(); }
            @Override public int read(byte[] b, int off, int len) throws IOException { return raf.read(b, off, len); }
            @Override public void close() throws IOException {
                try { raf.close(); } finally { f.close(); }
            }
        };
    }
}

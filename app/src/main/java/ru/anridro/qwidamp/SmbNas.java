package ru.anridro.qwidamp;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import jcifs.CIFSContext;
import jcifs.CIFSException;
import jcifs.config.PropertyConfiguration;
import jcifs.context.BaseContext;
import jcifs.smb.NtlmPasswordAuthenticator;
import jcifs.smb.SmbException;
import jcifs.smb.SmbFile;
import jcifs.smb.SmbRandomAccessFile;

/**
 * Сетевая папка по SMB 2/3 (Windows, TerraMaster, Synology, Samba) через jcifs-ng.
 *
 * Соединение с NAS может «зависнуть»: пока трек играет, плеер надолго перестаёт читать файл
 * (буфер полон), и NAS или библиотека закрывают простаивающее соединение. Поэтому у каждой
 * операции есть предел по времени; при зависании или обрыве соединение создаётся заново и
 * операция повторяется, а чтение файла продолжается с того же места.
 */
public class SmbNas implements Nas {
    private CIFSContext base;
    private final Map<String, CIFSContext> contexts = new ConcurrentHashMap<>();
    private final ExecutorService exec = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "smb");
        t.setDaemon(true);
        return t;
    });
    static int opTimeoutMs = 20000;

    private synchronized CIFSContext base() throws CIFSException {
        if (base == null) {
            Properties p = new Properties();
            p.setProperty("jcifs.smb.client.minVersion", "SMB202");
            p.setProperty("jcifs.smb.client.maxVersion", "SMB311");
            p.setProperty("jcifs.resolveOrder", "DNS,BCAST");
            p.setProperty("jcifs.smb.client.responseTimeout", "20000");
            // простаивающее соединение держим 5 минут: плеер может долго не читать файл, пока буфер полон
            p.setProperty("jcifs.smb.client.soTimeout", "300000");
            p.setProperty("jcifs.smb.client.connTimeout", "10000");
            p.setProperty("jcifs.smb.client.ipcSigningEnforced", "false");
            base = new BaseContext(new PropertyConfiguration(p));
        }
        return base;
    }

    /** Забыть все соединения: следующая операция подключится к NAS заново. */
    private synchronized void reset() {
        contexts.clear();
        CIFSContext b = base;
        base = null;
        if (b != null) {
            exec.submit(() -> { try { b.close(); } catch (Exception ignored) { } });
        }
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

    /** Ошибки, при которых переподключаться бесполезно: нет файла, нет доступа, неверный пароль. */
    private static boolean permanent(Throwable e) {
        if (!(e instanceof SmbException)) return false;
        int s = ((SmbException) e).getNtStatus();
        return s == SmbException.NT_STATUS_OBJECT_NAME_NOT_FOUND || s == SmbException.NT_STATUS_OBJECT_PATH_NOT_FOUND
                || s == SmbException.NT_STATUS_NO_SUCH_FILE || s == SmbException.NT_STATUS_ACCESS_DENIED
                || s == SmbException.NT_STATUS_LOGON_FAILURE || s == SmbException.NT_STATUS_BAD_NETWORK_NAME
                || s == SmbException.NT_STATUS_WRONG_PASSWORD;
    }

    /** Выполнить операцию с пределом по времени; при зависании или обрыве — переподключиться и повторить один раз. */
    private <T> T call(String what, Callable<T> op) throws IOException {
        for (int attempt = 0; ; attempt++) {
            Future<T> f = exec.submit(op);
            try {
                return f.get(opTimeoutMs, TimeUnit.MILLISECONDS);
            } catch (TimeoutException e) {
                f.cancel(true);
                reset();
                if (attempt > 0) throw new IOException("NAS не отвечает (" + what + ")");
            } catch (ExecutionException e) {
                Throwable c = e.getCause();
                if (attempt > 0 || permanent(c)) throw c instanceof IOException ? (IOException) c : new IOException(String.valueOf(c), c);
                reset();
            } catch (InterruptedException e) {
                f.cancel(true);
                Thread.currentThread().interrupt();
                throw new IOException("прервано");
            }
        }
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
        return call("список папки", () -> {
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
        });
    }

    @Override
    public long length(Conn c, String path) throws IOException {
        return call("размер файла", () -> {
            try (SmbFile f = file(c, path, false)) {
                return f.length();
            }
        });
    }

    /** Открытый файл: SmbFile и чтение с нужного места. */
    private static final class Handle {
        SmbFile f;
        SmbRandomAccessFile raf;
        void close() {
            try { if (raf != null) raf.close(); } catch (Exception ignored) { }
            try { if (f != null) f.close(); } catch (Exception ignored) { }
        }
    }

    private Handle openAt(Conn c, String path, long offset) throws IOException {
        return call("открыть файл", () -> {
            Handle h = new Handle();
            try {
                h.f = file(c, path, false);
                h.raf = new SmbRandomAccessFile(h.f, "r");
                if (offset > 0) h.raf.seek(offset);
                return h;
            } catch (IOException | RuntimeException e) {
                h.close();
                throw e;
            }
        });
    }

    @Override
    public InputStream open(Conn c, String path, long offset) throws IOException {
        final Handle first = openAt(c, path, offset);
        return new InputStream() {
            Handle h = first;
            long pos = offset;
            int retries = 0;

            @Override public int read() throws IOException {
                byte[] b = new byte[1];
                int n = read(b, 0, 1);
                return n <= 0 ? -1 : b[0] & 0xff;
            }

            @Override public int read(byte[] b, int off, int len) throws IOException {
                while (true) {
                    try {
                        int n = h.raf.read(b, off, len);
                        if (n > 0) { pos += n; retries = 0; }
                        return n;
                    } catch (IOException e) {
                        // соединение оборвалось посреди файла — подключаемся заново и читаем с того же места
                        if (++retries > 2) throw e;
                        h.close();
                        reset();
                        h = openAt(c, path, pos);
                    }
                }
            }

            @Override public void close() {
                h.close();
            }
        };
    }
}

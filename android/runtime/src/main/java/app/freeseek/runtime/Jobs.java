package app.freeseek.runtime;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.system.Os;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;

/** Signature-protected, job-specific file descriptors. The companion has no network permission. */
public final class Jobs extends ContentProvider {
    private static final long INPUT_LIMIT = 72L << 20, OUTPUT_LIMIT = 40L << 20;
    private static final String CLIENT = "app.freeseek.chat";
    private static final String EXECUTE = "app.freeseek.runtime.permission.EXECUTE";
    private static final String ORIGIN = "https://guest.freeseek.invalid/";
    private final Handler ui = new Handler(Looper.getMainLooper());
    private volatile String active;
    private WebView view;
    private File jobs;
    private final Runnable timeout = () -> {
        String id = active;
        if (id != null)
            finish(id, "timed-out");
    };

    @Override
    public boolean onCreate() {
        jobs = new File(getContext().getNoBackupFilesDir(), "jobs");
        if (!jobs.isDirectory() && !jobs.mkdirs())
            return false;
        File[] old = jobs.listFiles();
        if (old != null)
            for (File dir : old) {
                if (!dir.isDirectory())
                    continue;
                if (System.currentTimeMillis() - dir.lastModified() > 3L * 86400000)
                    discard(dir);
                else if (new File(dir, "started").isFile() && !new File(dir, "state").isFile()) {
                    long bytes = new File(dir, "result.zip").length();
                    setState(dir, bytes > 0 && bytes <= OUTPUT_LIMIT ? "done" : "interrupted");
                    clearInput(dir);
                }
            }
        return true;
    }

    private File directory(String id) {
        if (id == null || !id.matches("[a-zA-Z0-9_-]{1,110}"))
            throw new IllegalArgumentException("Invalid job ID");
        return new File(jobs, id);
    }
    private static void discard(File dir) {
        for (String n :
            new String[] {"input.zip", "result.part", "result.zip", "started", "state", "state.part"})
            new File(dir, n).delete();
        dir.delete();
    }
    private static void clearInput(File dir) {
        new File(dir, "input.zip").delete();
        new File(dir, "result.part").delete();
    }
    private void requireClient() {
        Context context = getContext();
        // Android does not enforce provider read/write permissions for call().
        context.enforceCallingPermission(EXECUTE, "FreeSeek runtime requires a signed host");
        PackageManager packages = context.getPackageManager();
        if (!CLIENT.equals(getCallingPackage())
            || packages.checkSignatures(Binder.getCallingUid(), android.os.Process.myUid())
                != PackageManager.SIGNATURE_MATCH) {
            throw new SecurityException("Unrecognized FreeSeek runtime host");
        }
    }
    private static void setState(File dir, String state) {
        File temp = new File(dir, "state.part");
        try (FileOutputStream out = new FileOutputStream(temp)) {
            out.write(state.getBytes(StandardCharsets.US_ASCII));
            out.getFD().sync();
            Os.rename(temp.getPath(), new File(dir, "state").getPath());
        } catch (Exception e) {
            throw new IllegalStateException("Job checkpoint unavailable", e);
        }
    }
    private String state(File dir) {
        try {
            File terminal = new File(dir, "state");
            if (terminal.exists())
                return new String(Files.readAllBytes(terminal.toPath()), StandardCharsets.US_ASCII);
            if (dir.getName().equals(active))
                return phase;
            return new File(dir, "started").isFile() ? "interrupted" : "new";
        } catch (Exception e) {
            return "storage-error";
        }
    }
    private volatile String phase = "starting", stage = "", tail = "";
    private void heartbeat() {
        ui.removeCallbacks(timeout);
        ui.postDelayed(timeout, 5 * 60000L);
    }
    @Override
    public synchronized Bundle call(String method, String arg, Bundle extras) {
        requireClient();
        Bundle result = new Bundle();
        if ("info".equals(method)) {
            result.putInt("protocol", 1);
            return result;
        }
        switch (method) {
            case "status":
            case "submit":
            case "cancel":
            case "ack":
                break;
            default:
                throw new UnsupportedOperationException("Unknown runtime method");
        }
        File dir = directory(arg);
        String status = state(dir);
        if ("submit".equals(method) && status.equals("new")) {
            if (active != null)
                status = "busy";
            else if (new File(dir, "input.zip").length() == 0
                || new File(dir, "input.zip").length() > INPUT_LIMIT)
                status = "invalid-input";
            else {
                try {
                    if (!new File(dir, "started").createNewFile())
                        throw new IllegalStateException("Already claimed");
                    active = arg;
                    stage = "preparing";
                    tail = "";
                    phase = status = "starting";
                    ui.post(() -> start(arg, dir));
                } catch (Exception e) {
                    status = "storage-error";
                }
            }
        } else if ("cancel".equals(method) && arg.equals(active)) {
            finish(arg, "cancelled");
            status = "cancelled";
        } else if ("ack".equals(method) && !arg.equals(active)) {
            discard(dir);
            status = "removed";
        }
        result.putString("state", status);
        if (arg.equals(active)) {
            result.putString("stage", stage);
            result.putString("output", tail);
        }
        return result;
    }
    @Override
    public synchronized ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        requireClient();
        List<String> p = uri.getPathSegments();
        if (p.size() != 2)
            throw new FileNotFoundException();
        File dir = directory(p.get(0));
        if (p.get(1).equals("input") && mode.equals("w") && state(dir).equals("new")) {
            if (!dir.isDirectory() && !dir.mkdir())
                throw new FileNotFoundException();
            return ParcelFileDescriptor.open(new File(dir, "input.zip"),
                ParcelFileDescriptor.MODE_CREATE | ParcelFileDescriptor.MODE_WRITE_ONLY
                    | ParcelFileDescriptor.MODE_TRUNCATE);
        }
        if (p.get(1).equals("output") && mode.equals("r") && state(dir).equals("done"))
            return ParcelFileDescriptor.open(new File(dir, "result.zip"), ParcelFileDescriptor.MODE_READ_ONLY);
        throw new FileNotFoundException();
    }
    private void start(String id, File dir) {
        if (!id.equals(active))
            return;
        try {
            Output output = new Output(id, dir);
            if ("office".equals(operation(dir))) {
                heartbeat();
                new Thread(() -> runOffice(id, dir, output), "FreeSeek-office").start();
                return;
            }
            WebView w = new WebView(getContext());
            view = w;
            w.getSettings().setJavaScriptEnabled(true);
            w.getSettings().setAllowFileAccess(false);
            w.getSettings().setAllowContentAccess(false);
            w.getSettings().setDomStorageEnabled(false);
            w.setWebViewClient(new WebViewClient() {
                @Override
                public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                    return true;
                }
                @Override
                public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest request) {
                    String url = request.getUrl().toString();
                    try {
                        if (!url.startsWith(ORIGIN) || !"GET".equals(request.getMethod()))
                            throw new FileNotFoundException();
                        String name = url.substring(ORIGIN.length());
                        if (!name.matches("(base/[a-f0-9]{64}|[a-zA-Z0-9_-]+\\.(html|js|wasm|bin|json|zip))"))
                            throw new FileNotFoundException();
                        InputStream stream = name.equals("request.zip")
                            ? new FileInputStream(new File(dir, "input.zip"))
                            : getContext().getAssets().open(name);
                        String mime = name.endsWith(".js") ? "application/javascript"
                            : name.endsWith(".html")       ? "text/html"
                            : name.endsWith(".wasm")       ? "application/wasm"
                            : name.endsWith(".json")       ? "application/json"
                                                           : "application/octet-stream";
                        return new WebResourceResponse(mime, null, stream);
                    } catch (Exception e) {
                        return new WebResourceResponse("text/plain", "utf-8", 404, "Unavailable", null,
                            new ByteArrayInputStream(new byte[0]));
                    }
                }
                @Override
                public boolean onRenderProcessGone(WebView v, android.webkit.RenderProcessGoneDetail detail) {
                    finish(id, "renderer-stopped");
                    return true;
                }
            });
            w.addJavascriptInterface(output, "FreeSeekJob");
            ui.postDelayed(timeout, 5 * 60000L);
            w.loadUrl(ORIGIN + "index.html");
        } catch (RuntimeException e) {
            finish(id, "guest-start-failed");
        }
    }

    private void runOffice(String id, File dir, Output output) {
        try {
            File fonts = new File(getContext().getCodeCacheDir(), "office-v1.ttc");
            synchronized (Jobs.class) {
                if (!fonts.isFile()) {
                    File tmp = new File(getContext().getCodeCacheDir(), "office-v1.part");
                    try (InputStream in = getContext().getAssets().open("office-font.ttc");
                         FileOutputStream out = new FileOutputStream(tmp)) {
                        byte[] buf = new byte[65536];
                        for (int n; (n = in.read(buf)) != -1;)
                            out.write(buf, 0, n);
                    }
                    Os.rename(tmp.getPath(), fonts.getPath());
                }
                if (!Python.isStarted())
                    Python.start(new AndroidPlatform(getContext()));
            }
            Python.getInstance()
                .getModule("native_office")
                .callAttr("generate_archive", new File(dir, "input.zip").getPath(),
                    new File(dir, "result.part").getPath(), fonts.getPath(),
                    getContext().getCacheDir().getPath(), output);
            output.done((int) new File(dir, "result.part").length());
        } catch (Exception | LinkageError error) {
            if ((getContext().getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE)
                != 0) {
                android.util.Log.w("FreeSeekOffice", "Office template execution failed", error);
            }
            finish(id, "office-report-error");
        }
    }

    private synchronized void finish(String id, String result) {
        if (!id.equals(active))
            return;
        File dir = directory(id);
        try {
            setState(dir, result);
        } finally {
            clearInput(dir);
            active = null;
            WebView previous = view;
            view = null;
            ui.removeCallbacks(timeout);
            if (previous != null)
                ui.post(() -> {
                    previous.removeJavascriptInterface("FreeSeekJob");
                    previous.destroy();
                });
        }
    }

    private static String operation(File dir) {
        try (java.util.zip.ZipFile zip = new java.util.zip.ZipFile(new File(dir, "input.zip"))) {
            java.util.zip.ZipEntry entry = zip.getEntry("request.json");
            if (entry == null || entry.getSize() < 1 || entry.getSize() > 64000)
                return "";
            try (InputStream in = zip.getInputStream(entry)) {
                byte[] bytes = new byte[(int) entry.getSize()];
                new java.io.DataInputStream(in).readFully(bytes);
                return new org.json.JSONObject(new String(bytes, StandardCharsets.UTF_8))
                    .optString("operation", "");
            }
        } catch (Exception e) {
            return "";
        }
    }
    public final class Output {
        private final String id;
        private final File dir;
        Output(String id, File dir) {
            this.id = id;
            this.dir = dir;
        }
        public void progress(String stage) {
            if (!id.equals(active))
                throw new IllegalStateException("Job cancelled");
            phase(stage);
        }
        @JavascriptInterface
        public synchronized void phase(String p) {
            if (id.equals(active)
                && p.matches("running|reading|writing|verifying|packages|executing|testing")) {
                phase = "running";
                if (!"running".equals(p))
                    stage = p;
                heartbeat();
            }
        }
        @JavascriptInterface
        public synchronized void log(String text) {
            if (!id.equals(active) || text.length() > 2000)
                return;
            String combined = tail + text;
            tail = combined.substring(Math.max(0, combined.length() - 4000));
            heartbeat();
        }
        @JavascriptInterface
        public void fail(String reason) {
            finish(id,
                "guest-start-failed".equals(reason) || "output-invalid".equals(reason) ? reason
                                                                                         : "guest-failed");
        }
        @JavascriptInterface
        public void write(int offset, String b64) {
            synchronized (Jobs.this) {
                if (!id.equals(active))
                    return;
                File partial = new File(dir, "result.part");
                if (offset < 0 || partial.length() != offset || b64.length() > 65536) {
                    finish(id, "output-invalid");
                    return;
                }
                try (FileOutputStream stream = new FileOutputStream(partial, true)) {
                    byte[] chunk = Base64.decode(b64, Base64.NO_WRAP);
                    if ((long) offset + chunk.length > OUTPUT_LIMIT)
                        throw new IllegalArgumentException();
                    stream.write(chunk);
                } catch (Exception e) {
                    finish(id, "output-invalid");
                }
            }
        }
        @JavascriptInterface
        public void done(int length) {
            synchronized (Jobs.this) {
                if (!id.equals(active))
                    return;
                File partial = new File(dir, "result.part");
                if (length < 1 || length > OUTPUT_LIMIT || partial.length() != length) {
                    finish(id, "output-invalid");
                    return;
                }
                try (RandomAccessFile out = new RandomAccessFile(partial, "rw")) {
                    out.getFD().sync();
                    Os.rename(partial.getPath(), new File(dir, "result.zip").getPath());
                } catch (Exception e) {
                    finish(id, "storage-error");
                    return;
                }
                finish(id, "done");
            }
        }
    }
    @Override
    public Cursor query(Uri u, String[] p, String s, String[] a, String o) {
        throw new UnsupportedOperationException();
    }
    @Override
    public String getType(Uri u) {
        return "application/zip";
    }
    @Override
    public Uri insert(Uri u, ContentValues v) {
        throw new UnsupportedOperationException();
    }
    @Override
    public int delete(Uri u, String s, String[] a) {
        throw new UnsupportedOperationException();
    }
    @Override
    public int update(Uri u, ContentValues v, String s, String[] a) {
        throw new UnsupportedOperationException();
    }
}

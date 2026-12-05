package app.freeseek.chat;

import android.app.DownloadManager;
import android.content.ContentProviderClient;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.annotation.ChecksSdkIntAtLeast;
import androidx.annotation.RequiresApi;
import androidx.core.content.FileProvider;
import androidx.lifecycle.Lifecycle;
import com.android.apksig.ApkVerifier;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONObject;

@CapacitorPlugin(name = "DeviceRuntime")
public final class DeviceRuntimePlugin extends Plugin {
    private static final String PKG = "app.freeseek.runtime", AUTH = PKG + ".jobs";
    private static final Uri BASE = Uri.parse("content://" + AUTH);
    private static final String PACKAGE_URL =
        "https://wikg1018.github.io/FreeSeekApp/downloads/android-runtime/v1/freeseek-agent-runtime.apk";
    private static final String DOWNLOAD_FILENAME = "agent-runtime.apk";
    private static final long LIMIT = 512L << 20, INPUT = 72L << 20;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ConcurrentHashMap<String, ContentProviderClient> leases = new ConcurrentHashMap<>();
    private String lastDownloadObservation;

    private interface Work {
        JSObject run() throws Exception;
    }
    private void work(PluginCall call, Work action) {
        io.execute(() -> {
            try {
                call.resolve(action.run());
            } catch (Exception error) {
                rejectFailure(call, error);
            }
        });
    }
    private void rejectFailure(PluginCall call, Exception error) {
        String code = error instanceof RuntimeFailure ? error.getMessage() : "runtime-io";
        JSObject details = new JSObject().put("operation", call.getMethodName()).put("reason", code)
            .put("errorName", error.getCause() == null ? error.getClass().getSimpleName()
                                                       : error.getCause().getClass().getSimpleName());
        if (error instanceof RuntimeFailure && ((RuntimeFailure) error).stage != null) {
            details.put("stage", ((RuntimeFailure) error).stage);
            PackageManager pm = getContext().getPackageManager();
            details.put("permissionGranted", pm.checkPermission(PKG + ".permission.EXECUTE",
                getContext().getPackageName()) == PackageManager.PERMISSION_GRANTED);
            try {
                android.content.pm.ApplicationInfo info = pm.getApplicationInfo(PKG, 0);
                details.put("packageEnabled", info.enabled);
                details.put("packageStopped", (info.flags & android.content.pm.ApplicationInfo.FLAG_STOPPED) != 0);
            } catch (PackageManager.NameNotFoundException ignored) { details.put("packagePresent", false); }
        }
        DiagnosticsLog.warn(getContext(), "chat", "agent.runtime.failure", details);
        call.reject(code, code);
    }
    private static class RuntimeFailure extends IOException {
        final String stage;
        RuntimeFailure(String reason) {
            this(reason, null, null);
        }
        RuntimeFailure(String reason, String stage, Exception cause) {
            super(reason, cause);
            this.stage = stage;
        }
    }
    @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.Q)
    private boolean compatible() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q)
            return false;
        for (String abi : Build.SUPPORTED_64_BIT_ABIS) {
            if ("arm64-v8a".equals(abi) || "x86_64".equals(abi))
                return true;
        }
        return false;
    }
    @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.Q)
    private boolean installed() {
        if (!compatible())
            return false;
        try {
            PackageManager pm = getContext().getPackageManager();
            return pm.getPackageInfo(PKG, 0).getLongVersionCode() >= 1
                && pm.checkSignatures(getContext().getPackageName(), PKG) == PackageManager.SIGNATURE_MATCH
                && pm.resolveContentProvider(AUTH, 0) != null
                && PKG.equals(pm.resolveContentProvider(AUTH, 0).packageName);
        } catch (PackageManager.NameNotFoundException e) {
            return false;
        }
    }
    private File hostDir() throws IOException {
        File dir = new File(getContext().getCacheDir(), "agent-runtime");
        if (!dir.isDirectory() && !dir.mkdir())
            throw new RuntimeFailure("runtime-space");
        return dir;
    }
    private String jobId(PluginCall call) throws IOException {
        String id = call.getString("id", "");
        if (!id.matches("[a-zA-Z0-9_-]{1,110}"))
            throw new RuntimeFailure("runtime-job-id");
        return id;
    }
    private void requireRuntime() throws IOException {
        if (!installed())
            throw new RuntimeFailure("runtime-not-installed");
    }
    private Bundle invoke(String method, String id) throws Exception {
        requireRuntime();
        // Reconnect once for a read. A submit with an unknown outcome must never be replayed here.
        for (int attempt = 0; ; attempt++) {
            String stage = "connect-" + method;
            try (ContentProviderClient client =
                     getContext().getContentResolver().acquireUnstableContentProviderClient(BASE)) {
                if (client == null)
                    throw new RuntimeFailure("runtime-provider-unavailable", stage, null);
                stage = "call-" + method;
                Bundle result = client.call(method, id, null);
                if (result != null) return result;
                throw new RuntimeFailure("runtime-interrupted", stage, null);
            } catch (SecurityException error) {
                throw new RuntimeFailure("runtime-provider-denied", stage, error);
            } catch (IllegalArgumentException error) {
                if (stage.startsWith("call-"))
                    throw new RuntimeFailure("runtime-invalid-request", stage, error);
                if (attempt != 0 || !"status".equals(method))
                    throw new RuntimeFailure("runtime-provider-unavailable", stage, error);
            } catch (android.os.RemoteException | RuntimeFailure error) {
                if (attempt != 0 || !"status".equals(method)) {
                    if (error instanceof RuntimeFailure) throw error;
                    throw new RuntimeFailure("runtime-interrupted", stage, error);
                }
            }
            android.os.SystemClock.sleep(250);
        }
    }
    private static long copy(InputStream in, OutputStream out, long limit) throws IOException {
        long total = 0;
        if (in == null || out == null)
            throw new IOException("missing stream");
        byte[] buffer = new byte[65536];
        for (int n; (n = in.read(buffer)) != -1;) {
            total += n;
            if (total > limit)
                throw new RuntimeFailure("runtime-size");
            out.write(buffer, 0, n);
        }
        return total;
    }
    private JSONObject manifest() {
        try (InputStream in = getContext().getAssets().open("agent-runtime-release.json");
             ByteArrayOutputStream b = new ByteArrayOutputStream()) {
            copy(in, b, 4096);
            JSONObject m = new JSONObject(b.toString("UTF-8"));
            if (m.optInt("protocol") == 1 && m.optLong("bytes") > 0 && m.optLong("bytes") <= LIMIT
                && m.optLong("installedBytes") >= m.optLong("bytes")
                && m.optString("sha256").matches("[a-f0-9]{64}")
                && m.optString("signerSha256").matches("[a-f0-9]{64}"))
                return m;
        } catch (Exception ignored) {
        }
        return null;
    }

    @RequiresApi(Build.VERSION_CODES.P)
    private Signature[] hostSigners() throws PackageManager.NameNotFoundException {
        return getContext().getPackageManager()
            .getPackageInfo(getContext().getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES)
            .signingInfo.getApkContentsSigners();
    }
    @ChecksSdkIntAtLeast(api = Build.VERSION_CODES.Q)
    private boolean canDownload(JSONObject m) throws Exception {
        if (m == null || !compatible())
            return false;
        Signature[] signers = hostSigners();
        if (signers.length != 1)
            return false;
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(signers[0].toByteArray());
        return m.optString("signerSha256").equals(String.format("%064x", new BigInteger(1, digest)));
    }

    private android.content.SharedPreferences prefs() {
        return getContext().getSharedPreferences("agent-runtime-download", Context.MODE_PRIVATE);
    }
    private DownloadManager downloader() {
        return (DownloadManager) getContext().getSystemService(Context.DOWNLOAD_SERVICE);
    }
    private File downloadDestination() {
        File directory = getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        return directory == null ? null : new File(directory, DOWNLOAD_FILENAME);
    }
    private void clearDownload(long id) {
        if (id >= 0) {
            downloader().remove(id);
            prefs().edit().remove("download").apply();
        }
    }
    private static String downloadFailure(int reason) {
        return switch (reason) {
            case DownloadManager.ERROR_INSUFFICIENT_SPACE -> "runtime-space";
            case DownloadManager.ERROR_FILE_ERROR, DownloadManager.ERROR_DEVICE_NOT_FOUND,
                 DownloadManager.ERROR_FILE_ALREADY_EXISTS -> "runtime-storage";
            case DownloadManager.ERROR_CANNOT_RESUME, 412 -> "runtime-download-restart";
            case 403, 404, 429, 500, 502, 503, 504 -> "runtime-download-server";
            default -> "runtime-download-failed";
        };
    }
    private void recordDownloadState(long id, String state, int systemReason, String failure,
        long downloaded, long expectedBytes) {
        String observation = id + ":" + state + ":" + systemReason + ":" + failure;
        if (observation.equals(lastDownloadObservation))
            return;
        lastDownloadObservation = observation;
        JSObject details = new JSObject().put("state", state).put("systemReason", systemReason)
            .put("downloadedBytes", downloaded).put("expectedBytes", expectedBytes);
        if (failure != null) {
            DiagnosticsLog.warn(getContext(), "chat", "agent.runtime.download.failed", details.put("reason", failure));
        } else {
            DiagnosticsLog.record(getContext(), "chat", "agent.runtime.download.state", details);
        }
    }
    private void readDownloadState(JSObject value, long id, long expectedBytes) throws Exception {
        String state = "failed";
        String failure = "runtime-download-missing";
        int reason = 0;
        long downloaded = 0;
        try (Cursor cursor = downloader().query(new DownloadManager.Query().setFilterById(id))) {
            if (cursor != null && cursor.moveToFirst()) {
                downloaded = Math.max(0,
                    cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR)));
                int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                failure = null;
                state = switch (status) {
                    case DownloadManager.STATUS_SUCCESSFUL -> "ready";
                    case DownloadManager.STATUS_FAILED -> "failed";
                    case DownloadManager.STATUS_PAUSED -> "paused";
                    case DownloadManager.STATUS_PENDING -> "queued";
                    default -> "downloading";
                };
                if (status == DownloadManager.STATUS_SUCCESSFUL) {
                    File file = downloadDestination();
                    if (file == null || !file.isFile()) {
                        state = "failed";
                        failure = file == null ? "runtime-storage" : "runtime-download-missing";
                    }
                } else if (status == DownloadManager.STATUS_FAILED) {
                    failure = downloadFailure(reason);
                } else if (status == DownloadManager.STATUS_PAUSED) {
                    switch (reason) {
                        case DownloadManager.PAUSED_WAITING_FOR_NETWORK: value.put("downloadWait", "network"); break;
                        case DownloadManager.PAUSED_QUEUED_FOR_WIFI: value.put("downloadWait", "wifi"); break;
                        case DownloadManager.PAUSED_WAITING_TO_RETRY: value.put("downloadWait", "retry"); break;
                    }
                }
            }
        }
        value.put("downloadId", id).put("downloaded", downloaded).put("downloadState", state);
        if (failure != null)
            value.put("downloadFailure", failure);
        recordDownloadState(id, state, reason, failure, downloaded, expectedBytes);
    }
    private JSObject inspect() throws Exception {
        JSONObject m = manifest();
        boolean present = installed();
        JSObject value = new JSObject()
                             .put("compatible", compatible())
                             .put("installed", present)
                             .put("availableBytes", getContext().getFilesDir().getUsableSpace())
                             .put("downloadAvailable", canDownload(m));
        if (m != null)
            value.put("downloadBytes", m.getLong("bytes")).put("installedBytes", m.getLong("installedBytes"));
        long id = prefs().getLong("download", -1);
        if (present) {
            File dir = hostDir();
            File installer = new File(dir, "verified.apk");
            if (id >= 0 || installer.isFile()) {
                DiagnosticsLog.record(getContext(), "chat", "agent.runtime.install.detected", new JSObject());
            }
            clearDownload(id);
            installer.delete();
            new File(dir, "staged.apk").delete();
            new File(dir, "verified.apk.part").delete();
            return value;
        }
        if (m == null)
            return value;
        if (new File(hostDir(), "verified.apk").isFile()) {
            value.put("downloadState", "ready");
        } else if (id >= 0)
            readDownloadState(value, id, m.getLong("bytes"));
        return value;
    }
    @PluginMethod
    public void status(PluginCall call) {
        work(call, this::inspect);
    }
    @PluginMethod
    public void dependency(PluginCall call) {
        work(call, () -> {
            if (!installed())
                throw new RuntimeFailure("runtime-not-installed");
            try {
                return RuntimePackages.obtain(getContext(), call.getString("manager", ""),
                    call.getString("name", ""), call.getString("version", ""), call.getString("integrity", ""),
                    Boolean.TRUE.equals(call.getBoolean("network", false)));
            } catch (IOException e) {
                String reason = e.getMessage();
                throw new RuntimeFailure(
                    reason != null && reason.matches("registry-[a-z-]+") ? reason : "registry-unavailable");
            }
        });
    }
    @PluginMethod
    public void download(PluginCall call) {
        work(call, () -> {
            JSONObject m = manifest();
            if (!canDownload(m))
                throw new RuntimeFailure("runtime-package-unavailable");
            JSObject state = inspect();
            String phase = state.optString("downloadState");
            if (state.optBoolean("installed") || "downloading".equals(phase)
                || "queued".equals(phase) || "paused".equals(phase) || "ready".equals(phase))
                return state;
            if (getContext().getFilesDir().getUsableSpace()
                < 2 * m.getLong("bytes") + m.getLong("installedBytes")) {
                throw new RuntimeFailure("runtime-space");
            }
            clearDownload(prefs().getLong("download", -1));
            File destination = downloadDestination();
            if (destination == null || (destination.exists() && !destination.delete()))
                throw new RuntimeFailure("runtime-storage");
            DownloadManager.Request request =
                new DownloadManager.Request(Uri.parse(PACKAGE_URL))
                    .setTitle("FreeSeek · Python / Node.js")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                    .setDestinationInExternalFilesDir(
                        getContext(), Environment.DIRECTORY_DOWNLOADS, DOWNLOAD_FILENAME);
            long id = downloader().enqueue(request);
            if (!prefs().edit().putLong("download", id).commit()) {
                downloader().remove(id);
                throw new RuntimeFailure("runtime-storage");
            }
            DiagnosticsLog.record(
                getContext(), "chat", "agent.runtime.download.started", new JSObject().put("bytes", m.getLong("bytes")));
            return inspect();
        });
    }
    @RequiresApi(Build.VERSION_CODES.P)
    private void verifyInstaller(File apk, JSONObject m) throws Exception {
        if (!apk.isFile() || apk.length() <= 0 || apk.length() > LIMIT)
            throw new RuntimeFailure("runtime-size");
        try {
            UpdatePlugin.verifyPackageBytes(apk, m.getLong("bytes"), m.getString("sha256"));
        } catch (Exception error) {
            throw new RuntimeFailure("runtime-package-checksum");
        }
        PackageManager pm = getContext().getPackageManager();
        PackageInfo candidate = pm.getPackageArchiveInfo(apk.getAbsolutePath(), 0);
        ApkVerifier.Result sig =
            new ApkVerifier.Builder(apk).setMinCheckedPlatformVersion(Build.VERSION.SDK_INT).build().verify();
        Signature[] current = hostSigners();
        if (candidate == null || !PKG.equals(candidate.packageName) || candidate.getLongVersionCode() != 1
            || !sig.isVerified() || sig.getSignerCertificates().size() != current.length)
            throw new RuntimeFailure("runtime-package-identity");
        for (var cert : sig.getSignerCertificates()) {
            boolean found = false;
            for (Signature s : current)
                if (Arrays.equals(s.toByteArray(), cert.getEncoded()))
                    found = true;
            if (!found)
                throw new RuntimeFailure("runtime-package-signature");
        }
    }

    private InputStream openDownloadedArchive(Uri uri) throws IOException {
        try {
            InputStream data = getContext().getContentResolver().openInputStream(uri);
            if (data != null)
                return data;
        } catch (FileNotFoundException missing) {
            throw new RuntimeFailure("runtime-download-missing");
        }
        throw new RuntimeFailure("runtime-download-missing");
    }

    @RequiresApi(Build.VERSION_CODES.P)
    private File prepareInstaller(JSONObject m) throws Exception {
        File dir = hostDir();
        File apk = new File(dir, "verified.apk");
        File staging = new File(dir, "staged.apk");
        long id = prefs().getLong("download", -1);
        try {
            new File(dir, "verified.apk.part").delete();
            if (!apk.isFile()) {
                if (id < 0)
                    throw new RuntimeFailure("runtime-download-missing");
                Uri uri = downloader().getUriForDownloadedFile(id);
                if (uri == null)
                    throw new RuntimeFailure("runtime-download-not-ready");
                if (dir.getUsableSpace() < m.getLong("bytes") + m.getLong("installedBytes"))
                    throw new RuntimeFailure("runtime-space");
                try (InputStream in = openDownloadedArchive(uri);
                     OutputStream out = new FileOutputStream(staging)) {
                    copy(in, out, m.getLong("bytes"));
                }
                verifyInstaller(staging, m);
                if (!staging.renameTo(apk))
                    throw new RuntimeFailure("runtime-storage");
                clearDownload(id);
                DiagnosticsLog.record(
                    getContext(), "chat", "agent.runtime.download.verified", new JSObject().put("bytes", apk.length()));
            } else {
                verifyInstaller(apk, m);
            }
            return apk;
        } catch (RuntimeFailure error) {
            String reason = error.getMessage();
            if (reason.startsWith("runtime-package-") || "runtime-size".equals(reason)
                || "runtime-download-missing".equals(reason)) {
                apk.delete();
                clearDownload(id);
            }
            throw error;
        } finally {
            staging.delete();
        }
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private void confirmInstall(PluginCall call, File apk) {
        getActivity().runOnUiThread(() -> {
            try {
                if (!getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED))
                    throw new RuntimeFailure("runtime-install-background");
                if (!getContext().getPackageManager().canRequestPackageInstalls()) {
                    Intent permission = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
                    startActivityForResult(call, permission, "installPermission");
                    DiagnosticsLog.record(getContext(), "chat",
                        "agent.runtime.install.permission-requested", new JSObject());
                    return;
                }
                Uri uri =
                    FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
                Intent intent = new Intent(Intent.ACTION_VIEW)
                                    .setDataAndType(uri, "application/vnd.android.package-archive")
                                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                getActivity().startActivity(intent);
                DiagnosticsLog.record(getContext(), "chat",
                    "agent.runtime.install.confirmation-opened", new JSObject());
                call.resolve();
            } catch (Exception error) {
                rejectFailure(call, error);
            }
        });
    }

    @PluginMethod
    public void install(PluginCall call) {
        io.execute(() -> {
            try {
                if (installed()) {
                    call.resolve();
                    return;
                }
                JSONObject m = manifest();
                if (!canDownload(m))
                    throw new RuntimeFailure("runtime-package-unavailable");
                confirmInstall(call, prepareInstaller(m));
            } catch (Exception error) {
                rejectFailure(call, error);
            }
        });
    }

    @ActivityCallback
    private void installPermission(PluginCall call, ActivityResult ignored) {
        if (call == null)
            return;
        if (!compatible()) {
            rejectFailure(call, new RuntimeFailure("runtime-package-unavailable"));
            return;
        }
        if (!getContext().getPackageManager().canRequestPackageInstalls()) {
            rejectFailure(call, new RuntimeFailure("runtime-install-permission"));
            return;
        }
        install(call);
    }
    @PluginMethod
    public void chunk(PluginCall call) {
        work(call, () -> {
            requireRuntime();
            String id = jobId(call);
            long offset = call.getData().optLong("offset", -1);
            String data = call.getString("data", "");
            if (offset < 0 || data.length() > 349528)
                throw new RuntimeFailure("runtime-size");
            File f = new File(hostDir(), id + ".zip");
            try (RandomAccessFile out = new RandomAccessFile(f, "rw")) {
                if (offset == 0)
                    out.setLength(0);
                byte[] b = Base64.decode(data, Base64.NO_WRAP);
                if (offset != out.length() || offset + b.length > INPUT)
                    throw new RuntimeFailure("runtime-size");
                out.seek(offset);
                out.write(b);
            }
            return new JSObject();
        });
    }
    @PluginMethod
    public void submit(PluginCall call) {
        work(call, () -> {
            String id = jobId(call);
            String previous = invoke("status", id).getString("state", "");
            if (!previous.equals("new"))
                return new JSObject().put("state", previous);
            File staged = new File(hostDir(), id + ".zip");
            if (!staged.isFile())
                throw new RuntimeFailure("runtime-input-missing");
            Uri target = BASE.buildUpon().appendPath(id).appendPath("input").build();
            try (InputStream in = new FileInputStream(staged);
                 OutputStream out = getContext().getContentResolver().openOutputStream(target, "w")) {
                copy(in, out, INPUT);
            }
            // The main chat process must survive a killed or replaced optional component.
            ContentProviderClient lease =
                getContext().getContentResolver().acquireUnstableContentProviderClient(AUTH);
            if (lease == null)
                throw new RuntimeFailure("runtime-interrupted");
            ContentProviderClient old = leases.put(id, lease);
            if (old != null)
                old.close();
            String result = invoke("submit", id).getString("state", "");
            if ("busy".equals(result)) {
                // The companion rejected this job before it started.
                releaseJob(id, false);
            } else {
                staged.delete();
            }
            return new JSObject().put("state", result);
        });
    }
    @PluginMethod
    public void job(PluginCall call) {
        work(call, () -> {
            String id = jobId(call);
            Bundle snapshot = invoke("status", id);
            String state = snapshot.getString("state", "");
            JSObject out = new JSObject()
                               .put("state", state)
                               .put("stage", snapshot.getString("stage", ""))
                               .put("output", snapshot.getString("output", ""));
            if ("done".equals(state)) {
                File result = new File(hostDir(), id + ".result");
                if (!result.isFile()) {
                    File temp = new File(hostDir(), id + ".part");
                    Uri uri = BASE.buildUpon().appendPath(id).appendPath("output").build();
                    try (InputStream in = getContext().getContentResolver().openInputStream(uri);
                         OutputStream stream = new FileOutputStream(temp)) {
                        copy(in, stream, 40L << 20);
                    }
                    if (!temp.renameTo(result))
                        throw new RuntimeFailure("runtime-storage");
                }
                out.put("path", result.getAbsolutePath());
            }
            return out;
        });
    }
    @PluginMethod
    public void release(PluginCall call) {
        work(call, () -> {
            String id = jobId(call);
            releaseJob(id, Boolean.TRUE.equals(call.getBoolean("cancel")));
            return new JSObject();
        });
    }

    private void releaseJob(String id, boolean cancel) throws Exception {
        try {
            if (cancel)
                invoke("cancel", id);
            invoke("ack", id);
        } finally {
            ContentProviderClient lease = leases.remove(id);
            if (lease != null)
                lease.close();
            File dir = hostDir();
            for (String ext : new String[] {".zip", ".result", ".part"})
                new File(dir, id + ext).delete();
        }
    }
}

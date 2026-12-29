package app.freeseek.chat;

import android.app.DownloadManager;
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
import android.os.ParcelFileDescriptor;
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
import java.util.HashMap;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

@CapacitorPlugin(name = "DeviceRuntime")
public final class DeviceRuntimePlugin extends Plugin {
    private static final String PKG = "app.freeseek.runtime", AUTH = PKG + ".jobs";
    private static final Uri BASE = Uri.parse("content://" + AUTH);
    private static final String PACKAGE_URL =
        "https://wikg1018.github.io/FreeSeekApp/downloads/android-runtime/v1/freeseek-agent-runtime.apk";
    private static final String DOWNLOAD_FILENAME = "agent-runtime.apk";
    private static final long LIMIT = 512L << 20, INPUT = 72L << 20;
    private final ScheduledThreadPoolExecutor io = new ScheduledThreadPoolExecutor(1);
    private final HashMap<String, Lease> leases = new HashMap<>();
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
        String code = error instanceof RuntimeFailure || error instanceof RuntimeLink.Failure ? error.getMessage() : "runtime-io";
        JSObject details = new JSObject().put("operation", call.getMethodName()).put("reason", code)
            .put("errorName", error.getCause() == null ? error.getClass().getSimpleName()
                                                       : error.getCause().getClass().getSimpleName());
        String stage = error instanceof RuntimeLink.Failure f ? f.stage :
            error instanceof RuntimeFailure failure ? failure.stage : null;
        if (stage != null) {
            details.put("stage", stage);
            PackageManager pm = getContext().getPackageManager();
            details.put("permissionGranted", pm.checkPermission(PKG + ".permission.EXECUTE",
                getContext().getPackageName()) == PackageManager.PERMISSION_GRANTED);
            try {
                android.content.pm.ApplicationInfo info = pm.getApplicationInfo(PKG, 0);
                details.put("packageEnabled", info.enabled);
                details.put("packageStopped", (info.flags & android.content.pm.ApplicationInfo.FLAG_STOPPED) != 0);
                details.put("packageSuspended", (info.flags & android.content.pm.ApplicationInfo.FLAG_SUSPENDED) != 0);
                details.put("runtimeVersion", androidx.core.content.pm.PackageInfoCompat.getLongVersionCode(pm.getPackageInfo(PKG, 0)));
                var provider = pm.resolveContentProvider(AUTH, 0);
                details.put("providerResolved", provider != null && PKG.equals(provider.packageName) && provider.enabled);
                details.put("appVisible", TaskNotifications.appVisible);
            } catch (PackageManager.NameNotFoundException ignored) { details.put("packagePresent", false); }
            catch (RuntimeException ignored) { /* Diagnostics must never swallow the original failure. */ }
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
            var provider = pm.resolveContentProvider(AUTH, 0);
            return pm.getPackageInfo(PKG, 0).getLongVersionCode() >= 1
                && pm.checkSignatures(getContext().getPackageName(), PKG) == PackageManager.SIGNATURE_MATCH
                && provider != null && provider.enabled && PKG.equals(provider.packageName);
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
    private File installerDir() throws IOException {
        File root = hostDir();
        File folder = new File(root, "installer");
        if (!folder.isDirectory() && !folder.mkdir() && !folder.isDirectory()) {
            throw new RuntimeFailure("runtime-space");
        }
        // Preserve a staged installation across an upgrade. prepareInstaller rechecks the APK.
        for (String name : new String[]{"verified.apk", "staged.apk"}) {
            File old = new File(root, name);
            File dest = new File(folder, name);
            if (old.isFile() && !dest.exists() && !old.renameTo(dest) && !dest.isFile()) {
                throw new RuntimeFailure("runtime-space");
            }
        }
        return folder;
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
    private RuntimeLink openLink() {
        return new RuntimeLink(() -> getContext().getContentResolver().acquireUnstableContentProviderClient(BASE),
            (stage, result, attempts, elapsed) -> DiagnosticsLog.record(getContext(), "chat", "agent.runtime.connection",
                new JSObject().put("stage", stage).put("result", result).put("attempts", attempts)
                    .put("elapsedMs", elapsed).put("appVisible", TaskNotifications.appVisible)));
    }

    // Keep the very same connection from the first status check through the
    // upload, dispatch and result. Expire abandoned jobs even if JS never releases them.
    private final class Lease implements AutoCloseable {
        final RuntimeLink link = openLink();
        ScheduledFuture<?> expiry;
        @Override public void close() {
            if (expiry != null) expiry.cancel(false);
            link.close();
        }
    }

    private RuntimeLink connection(String id) throws IOException {
        requireRuntime();
        Lease lease = leases.computeIfAbsent(id, key -> new Lease());
        if (lease.expiry != null) lease.expiry.cancel(false);
        lease.expiry = io.schedule(() -> {
            if (leases.remove(id, lease)) lease.close();
        }, 6, TimeUnit.MINUTES);
        return lease.link;
    }

    @Override public void load() {
        io.setRemoveOnCancelPolicy(true);
        io.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
    }

    @Override protected void handleOnDestroy() {
        io.execute(() -> {
            for (Lease lease : leases.values()) lease.close();
            leases.clear();
        });
        io.shutdown();
    }

    @PluginMethod public void checkConnection(PluginCall call) {
        work(call, () -> {
            requireRuntime();
            try (RuntimeLink link = openLink()) {
                if (link.invoke("info", null).getInt("protocol") != 1)
                    throw new RuntimeFailure("runtime-invalid-request", "protocol", null);
            }
            return new JSObject().put("connected", true);
        });
    }

    @PluginMethod public void openRuntimeSettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try {
                if (!getActivity().getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED) || !installed()) {
                    call.reject("runtime-settings-unavailable");
                    return;
                }
                getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + PKG)));
                call.resolve();
            } catch (RuntimeException unavailable) {
                call.reject("runtime-settings-unavailable");
            }
        });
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
            File dir = installerDir();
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
        if (new File(installerDir(), "verified.apk").isFile()) {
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
        File dir = installerDir();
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
            RuntimeLink link = connection(id);
            String previous = link.invoke("status", id).getString("state", "");
            if (!previous.equals("new"))
                return new JSObject().put("state", previous);
            File staged = new File(hostDir(), id + ".zip");
            if (!staged.isFile())
                throw new RuntimeFailure("runtime-input-missing");
            Uri target = BASE.buildUpon().appendPath(id).appendPath("input").build();
            try (InputStream in = new FileInputStream(staged);
                 OutputStream out = new ParcelFileDescriptor.AutoCloseOutputStream(link.connected().openFile(target, "w"))) {
                copy(in, out, INPUT);
            }
            String result = link.invoke("submit", id).getString("state", "");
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
            RuntimeLink link = connection(id);
            Bundle snapshot = link.invoke("status", id);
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
                    try (InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(link.connected().openFile(uri, "r"));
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
            RuntimeLink link = connection(id);
            if (cancel) link.invoke("cancel", id);
            link.invoke("ack", id);
        } finally {
            Lease lease = leases.remove(id);
            if (lease != null)
                lease.close();
            File dir = hostDir();
            for (String ext : new String[] {".zip", ".result", ".part"})
                new File(dir, id + ext).delete();
        }
    }
}

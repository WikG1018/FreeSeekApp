package app.freeseek.chat;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Process;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.JSObject;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** ZIP imports use a native picker and pass the selected URI back to the existing WebView import. */
final class BackupFilePicker extends BridgeWebChromeClient {
    private static final String ZIP = "application/zip";
    private static final String ZIP_ALTERNATE = "application/x-zip-compressed";
    private static final String RESUME = "application/x-freeseek-resume-";

    private final Activity activity;
    private final Bridge bridge;
    private final ExecutorService reader = Executors.newSingleThreadExecutor();
    private final ActivityResultLauncher<Intent> launcher;
    private ValueCallback<Uri[]> pending;
    private Uri interrupted;
    private String interruptedId;
    private boolean documentsFallback;
    private BackupImportSource source;
    private boolean preparing;

    BackupFilePicker(Bridge bridge) {
        super(bridge);
        this.bridge = bridge;
        activity = bridge.getActivity();
        reader.execute(() -> BackupImportSource.sweepPreviousProcess(activity));
        launcher = bridge.registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(), this::picked);
    }

    static boolean isBackupInput(int mode, boolean capture, String[] types) {
        if (mode != FileChooserParams.MODE_OPEN || capture || types == null || types.length == 0) return false;
        for (String type : types) {
            String filter = type.trim().toLowerCase(Locale.ROOT);
            if (!filter.equals(".zip") && !filter.equals(ZIP) && !filter.equals(ZIP_ALTERNATE)) return false;
        }
        return true;
    }

    private static Intent backupRequest(String action) {
        // Some file managers and document providers report ZIPs as generic binary files.
        return new Intent(action).addCategory(Intent.CATEGORY_OPENABLE).setType("application/*")
            .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{ ZIP, ZIP_ALTERNATE, "application/octet-stream" })
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    private Intent preferredManager(Intent request) {
        PackageManager packages = activity.getPackageManager();
        ResolveInfo documents = packages.resolveActivity(
            backupRequest(Intent.ACTION_OPEN_DOCUMENT), PackageManager.MATCH_DEFAULT_ONLY);
        String documentsPackage = documents == null || documents.activityInfo == null
            ? "" : documents.activityInfo.packageName;

        Intent files = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_APP_FILES);
        for (ResolveInfo manager : packages.queryIntentActivities(files, PackageManager.MATCH_SYSTEM_ONLY)) {
            if (manager.activityInfo == null) continue;
            String name = manager.activityInfo.packageName;
            if (name.equals(documentsPackage) || name.equals(activity.getPackageName())) continue;
            Intent picker = new Intent(request).setType("*/*").setPackage(name);
            if (picker.resolveActivity(packages) != null) return picker;
        }
        return null;
    }

    @Override public boolean onShowFileChooser(WebView webView, ValueCallback<Uri[]> callback, FileChooserParams params) {
        String[] types = params.getAcceptTypes();
        boolean resume = params.getMode() == FileChooserParams.MODE_OPEN && !params.isCaptureEnabled()
            && types != null && types.length == 1 && types[0].startsWith(RESUME);
        if (!resume && !isBackupInput(params.getMode(), params.isCaptureEnabled(), types)) {
            return super.onShowFileChooser(webView, callback, params);
        }
        if (pending != null) {
            callback.onReceiveValue(null);
            return true;
        }
        pending = callback;
        documentsFallback = false;
        Uri previous = resume && interruptedId != null && types[0].equals(RESUME + interruptedId)
            ? interrupted : null;
        interrupted = null;
        interruptedId = null;
        if (readGrant(previous)) {
            DiagnosticsLog.record(activity, "backup", "import.picker-resumed", new JSObject());
            prepare(previous);
            return true;
        }
        Intent request = backupRequest(Intent.ACTION_GET_CONTENT);
        Intent preferred = preferredManager(request);
        if (preferred != null && launch(preferred, "device-manager")) return true;
        List<ResolveInfo> choices = activity.getPackageManager()
            .queryIntentActivities(request, PackageManager.MATCH_DEFAULT_ONLY);
        if (choices.size() == 1 && launch(request, "default-picker")) return true;
        if (choices.size() > 1 && launch(Intent.createChooser(request, null), "app-chooser")) {
            return true;
        }
        openDocumentsFallback();
        return true;
    }

    private boolean launch(Intent intent, String source) {
        JSObject details = new JSObject().put("source", source);
        try {
            launcher.launch(intent);
            DiagnosticsLog.record(activity, "backup", "import.picker-opened", details);
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            DiagnosticsLog.warn(activity, "backup", "import.picker-unavailable",
                details.put("errorName", unavailable.getClass().getSimpleName()));
            return false;
        }
    }

    private void picked(ActivityResult result) {
        if (result.getResultCode() != Activity.RESULT_OK) {
            DiagnosticsLog.record(activity, "backup", "import.picker-cancelled", new JSObject());
            finish(null);
            return;
        }
        Intent data = result.getData();
        Uri uri = data == null ? null : data.getData();
        if (uri == null && data != null && data.getClipData() != null && data.getClipData().getItemCount() == 1) {
            uri = data.getClipData().getItemAt(0).getUri();
        }
        if (pending == null) {
            // Android can restore the chooser result after reclaiming the WebView. Only a
            // fresh, user-initiated file input can supply the new WebView callback.
            if (activity.isFinishing() || activity.isDestroyed()) return;
            interrupted = readGrant(uri) ? uri : null;
            interruptedId = UUID.randomUUID().toString();
            DiagnosticsLog.record(activity, "backup", "import.picker-restored",
                new JSObject().put("readable", interrupted != null));
            var plugin = bridge.getPlugin("Backup");
            if (plugin != null && plugin.getInstance() instanceof BackupPlugin backup) {
                backup.offerSelection(interruptedId, interrupted != null);
            }
            return;
        }
        if (readGrant(uri)) {
            prepare(uri);
        } else {
            DiagnosticsLog.warn(activity, "backup", "import.picker-unreadable",
                new JSObject().put("fallback", documentsFallback));
            openDocumentsFallback();
        }
    }

    private void prepare(Uri uri) {
        if (source != null) releaseSource(source.id);
        BackupImportSource selected = new BackupImportSource(activity);
        source = selected;
        preparing = true;
        sourceEvent(selected, "opening", 0, -1);
        reader.execute(() -> {
            try {
                Uri readable = selected.prepare(uri, (bytes, total) ->
                    sourceEvent(selected, "copying", bytes, total));
                activity.runOnUiThread(() -> {
                    if (selected != source) { selected.discard(); return; }
                    boolean copied = !uri.equals(readable);
                    // A resumed WebView may process file input before queued JS events. Deliver the
                    // File only after its final preparation event, so cancel/success owns the right copy.
                    sourceEvent(selected, copied ? "ready" : "direct", 0, 0, () -> {
                        if (selected != source) return;
                        preparing = false;
                        if (!copied) source = null;
                        DiagnosticsLog.record(activity, "backup", "import.source-ready",
                            new JSObject().put("sourceMode", copied ? "stream-copy" : "direct")
                                .put("expectedBytes", selected.expectedBytes).put("copiedBytes", selected.copiedBytes));
                        finish(readable);
                    });
                });
            } catch (Exception error) {
                selected.discard();
                activity.runOnUiThread(() -> {
                    if (selected != source) return;
                    preparing = false;
                    source = null;
                    String reason = error instanceof BackupImportSource.NoSpace ? "no-space"
                        : error instanceof BackupImportSource.CacheWriteError ? "cache-write" : "unreadable";
                    DiagnosticsLog.warn(activity, "backup", "import.source-failed",
                        new JSObject().put("reason", reason).put("errorName", error.getClass().getSimpleName())
                            .put("phase", selected.needsCopy ? "stream-copy" : "open-source")
                            .put("expectedBytes", selected.expectedBytes).put("copiedBytes", selected.copiedBytes));
                    sourceEvent(selected, reason, 0, 0);
                    finish(null);
                });
            }
        });
    }

    private void sourceEvent(BackupImportSource selected, String state, long bytes, long total) {
        sourceEvent(selected, state, bytes, total, null);
    }

    private void sourceEvent(BackupImportSource selected, String state, long bytes, long total, Runnable delivered) {
        JSObject data = new JSObject().put("selection", selected.id).put("state", state)
            .put("bytes", bytes).put("total", total);
        bridge.eval("window.Capacitor.triggerEvent('freeseekBackupSource','window'," + data + ")",
            delivered == null ? null : ignored -> delivered.run());
    }

    // Called on the UI thread. A late release must never delete a newer selection.
    void releaseSource(String id) {
        if (id.equals(interruptedId)) {
            interrupted = null;
            interruptedId = null;
        }
        if (source == null || !source.id.equals(id)) return;
        BackupImportSource previous = source;
        source = null;
        bridge.execute(previous::discard);
        if (preparing) {
            preparing = false;
            finish(null);
        }
    }

    void dispose() {
        interrupted = null;
        interruptedId = null;
        if (source != null) releaseSource(source.id);
        if (pending != null) finish(null);
        reader.shutdownNow();
    }

    private boolean readGrant(Uri uri) {
        if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority() == null) return false;
        String packageName = activity.getPackageName();
        String authority = uri.getAuthority();
        return !authority.equals(packageName) && !authority.startsWith(packageName + ".") &&
            activity.checkUriPermission(uri, Process.myPid(), Process.myUid(),
                Intent.FLAG_GRANT_READ_URI_PERMISSION) == PackageManager.PERMISSION_GRANTED;
    }

    private void openDocumentsFallback() {
        if (!documentsFallback) {
            documentsFallback = true;
            if (launch(backupRequest(Intent.ACTION_OPEN_DOCUMENT), "documents")) return;
        }
        finish(null);
    }

    private void finish(Uri uri) {
        ValueCallback<Uri[]> callback = pending;
        pending = null;
        if (callback != null) callback.onReceiveValue(uri == null ? null : new Uri[]{ uri });
    }
}

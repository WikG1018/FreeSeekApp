package app.freeseek.chat;

import android.os.Build;
import android.util.Base64;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.*;
import java.util.*;
import java.util.concurrent.*;

/** 分片写入分享文件，并交给系统分享面板或相册。 */
@CapacitorPlugin(name = "DiagnosticShare")
public class DiagnosticSharePlugin extends Plugin {
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private static final int MAX_SHARE_IMAGES = 12;
    private static final int MAX_SHARE_TEXT_CHARS = 100_000;
    private final Map<String, Save> saves = new HashMap<>();
    private final Map<String, File> stagedImages = new HashMap<>();
    @Override protected void handleOnResume() {
        io.execute(() -> ShareFiles.pruneExpiredArtifacts(getContext()));
    }

    private static class Save {
        final File file; final OutputStream stream; final long expected; final boolean artifact; final boolean open; long written;
        Save(File file, OutputStream stream, long expected, boolean artifact, boolean open) {
            this.file = file; this.stream = stream; this.expected = expected; this.artifact = artifact; this.open = open;
        }
    }
    @PluginMethod public void create(PluginCall call) {
        io.execute(() -> {
            File file = null;
            try {
                double size = call.getDouble("size", -1.0);
                boolean artifact = Boolean.TRUE.equals(call.getBoolean("artifact", false));
                boolean open = artifact && Boolean.TRUE.equals(call.getBoolean("open", false));
                int limit = (artifact ? 128 : 16) * 1024 * 1024;
                if (!Double.isFinite(size) || size <= 0 || size > limit || size != Math.floor(size) || saves.size() >= 4) throw new IOException("Invalid size");
                file = ShareFiles.create(getContext(), call.getString("fileName", ""), artifact);
                String id = UUID.randomUUID().toString();
                saves.put(id, new Save(file, new FileOutputStream(file), (long) size, artifact, open));
                JSObject result = new JSObject(); result.put("id", id); call.resolve(result);
            } catch (Exception error) { ShareFiles.discard(file); call.reject("Cannot prepare diagnostic share"); }
        });
    }
    @PluginMethod public void write(PluginCall call) {
        io.execute(() -> {
            String id = call.getString("id", "");
            try {
                Save save = saves.get(id); String data = call.getString("data", "");
                if (save == null || data.length() > 400000) throw new IOException("Invalid share chunk");
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                if (save.written + bytes.length > save.expected) throw new IOException("Share size mismatch");
                save.stream.write(bytes); save.written += bytes.length; call.resolve();
            } catch (Exception error) { discard(id); call.reject("Cannot write diagnostic share"); }
        });
    }
    @PluginMethod public void finish(PluginCall call) {
        io.execute(() -> {
            String id = call.getString("id", "");
            try {
                Save save = saves.get(id);
                if (save == null || save.written != save.expected) throw new IOException("Incomplete share file");
                save.stream.close(); saves.remove(id);
                getActivity().runOnUiThread(() -> {
                    try {
                        if (save.open) ShareFiles.openDocument(getActivity(), save.file);
                        else ShareFiles.open(getActivity(), save.file);
                        JSObject meta = new JSObject(); meta.put("bytes", save.written);
                        DiagnosticsLog.record(getContext(), save.artifact ? "chat" : "diagnostics", "share.opened", meta);
                        JSObject result = new JSObject(); result.put("launched", true); call.resolve(result);
                    } catch (Exception error) { ShareFiles.discard(save.file); call.reject("Cannot open share sheet"); }
                });
            } catch (Exception error) { discard(id); call.reject("Cannot finish diagnostic share"); }
        });
    }
    @PluginMethod public void stageImage(PluginCall call) {
        io.execute(() -> {
            String id = call.getString("id", "");
            try {
                Save save = saves.get(id);
                if (save == null || !save.artifact || save.open || save.written != save.expected ||
                    !ShareFiles.typeOf(save.file.getName()).startsWith("image/") || stagedImages.size() >= MAX_SHARE_IMAGES) {
                    throw new IOException("Invalid share image");
                }
                save.stream.close();
                saves.remove(id);
                stagedImages.put(id, save.file);
                call.resolve();
            } catch (Exception error) {
                discard(id);
                call.reject("Cannot prepare image share");
            }
        });
    }

    @PluginMethod public void shareImages(PluginCall call) {
        io.execute(() -> {
            try {
                if (getActivity() == null) throw new IOException("Share activity unavailable");
                List<File> files = takeImages(call);
                getActivity().runOnUiThread(() -> {
                    try {
                        ShareFiles.openImages(getActivity(), files);
                        resolveLaunch(call);
                    } catch (Exception error) {
                        for (File file : files) ShareFiles.discard(file);
                        call.reject("Cannot open image share sheet");
                    }
                });
            } catch (Exception error) {
                call.reject("Cannot prepare image share");
            }
        });
    }

    @PluginMethod public void galleryAvailable(PluginCall call) {
        call.resolve(new JSObject().put("available", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q));
    }

    @PluginMethod public void saveImagesToGallery(PluginCall call) {
        io.execute(() -> {
            List<File> files = Collections.emptyList();
            try {
                files = takeImages(call);
                ShareFiles.saveImagesToGallery(getContext(), files);
            } catch (Exception error) {
                DiagnosticsLog.error(getContext(), "chat", "conversation.gallery-save-failed", error);
                call.reject("Cannot save conversation images to gallery");
                return;
            } finally {
                for (File file : files) ShareFiles.discard(file);
            }
            call.resolve(new JSObject().put("saved", true));
        });
    }

    private List<File> takeImages(PluginCall call) throws Exception {
        JSArray ids = call.getArray("ids");
        if (ids == null || ids.length() < 1 || ids.length() > MAX_SHARE_IMAGES) {
            throw new IOException("Invalid image count");
        }
        Map<String, File> selected = new LinkedHashMap<>();
        for (int index = 0; index < ids.length(); index++) {
            String id = ids.getString(index);
            File file = stagedImages.get(id);
            if (file == null || !file.isFile() || selected.put(id, file) != null) {
                throw new IOException("Unknown share image");
            }
        }
        selected.keySet().forEach(stagedImages::remove);
        return new ArrayList<>(selected.values());
    }

    @PluginMethod public void shareInstalledApk(PluginCall call) {
        android.app.Activity activity = getActivity();
        if (activity == null) {
            call.reject("Share activity unavailable");
            return;
        }
        if (!InstalledApkProvider.isStandalone(activity)) {
            call.reject("A split installation requires multiple APKs", "SPLIT_INSTALL");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                ShareFiles.launchChooser(activity,
                    ShareFiles.intent(InstalledApkProvider.uri(activity), InstalledApkProvider.MIME));
                resolveLaunch(call);
            } catch (RuntimeException error) {
                call.reject("Cannot open installer share sheet", error);
            }
        });
    }

    @PluginMethod public void shareText(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.isEmpty() || text.length() > MAX_SHARE_TEXT_CHARS) {
            call.reject("Invalid share text");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                ShareFiles.openText(getActivity(), text);
                resolveLaunch(call);
            } catch (Exception error) {
                call.reject("Cannot open text share sheet");
            }
        });
    }

    private void resolveLaunch(PluginCall call) {
        JSObject result = new JSObject();
        result.put("launched", true);
        call.resolve(result);
    }

    @PluginMethod public void cancel(PluginCall call) { io.execute(() -> { discard(call.getString("id", "")); call.resolve(); }); }
    private void discard(String id) {
        Save save = saves.remove(id);
        if (save != null) { try { save.stream.close(); } catch (Exception ignored) {} ShareFiles.discard(save.file); }
        ShareFiles.discard(stagedImages.remove(id));
    }
    @Override protected void handleOnDestroy() {
        io.execute(() -> {
            for (String id : saves.keySet().toArray(new String[0])) discard(id);
            for (String id : stagedImages.keySet().toArray(new String[0])) discard(id);
        });
        io.shutdown();
    }
}

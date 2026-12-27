package app.freeseek.chat;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;

final class ShareFiles {
    private static final String ARTIFACT_CACHE = "task-shares";
    private static final long RETENTION_MS = 24 * 60 * 60 * 1000L;

    private ShareFiles() {}
    static File create(Context context, String name) throws IOException {
        return create(context, name, false);
    }
    static File create(Context context, String name, boolean artifact) throws IOException {
        if (artifact ? !isDocumentName(name) : name == null || !name.matches("freeseek-[A-Za-z0-9_.-]{1,150}\\.zip")) {
            throw new IOException("Invalid share filename");
        }
        File root = new File(context.getCacheDir(), artifact ? ARTIFACT_CACHE : "diagnostic-shares");
        if (!root.isDirectory() && !root.mkdirs() && !root.isDirectory()) {
            throw new IOException("Cannot create share cache");
        }
        prune(root, true);
        File folder = new File(root, UUID.randomUUID().toString());
        if (!folder.mkdir()) throw new IOException("Cannot create share folder");
        return new File(folder, boundedName(name));
    }

    static void pruneExpiredArtifacts(Context context) {
        prune(new File(context.getCacheDir(), ARTIFACT_CACHE), false);
    }

    private static void prune(File root, boolean trim) {
        File[] folders = root.listFiles();
        if (folders != null) {
            Arrays.sort(folders, Comparator.comparingLong(File::lastModified).reversed());
            long cutoff = System.currentTimeMillis() - RETENTION_MS;
            for (int i = 0; i < folders.length; i++) {
                File folder = folders[i];
                if (!folder.getName().matches("[0-9a-f-]{36}")
                    || (folder.lastModified() > cutoff && (!trim || i < 20))) continue;
                File[] files = folder.listFiles();
                if (files != null) for (File file : files) if (file.isFile()) file.delete();
                folder.delete();
            }
        }
    }
    static void discard(File file) {
        if (file == null) return;
        file.delete();
        file.getParentFile().delete();
    }
    static Intent intent(Context context, File file) {
        Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
        return intent(uri, typeOf(file.getName()));
    }
    static Intent intent(Uri uri, String type) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType(type);
        send.putExtra(Intent.EXTRA_STREAM, uri);
        send.setClipData(ClipData.newRawUri("FreeSeek", uri));
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return send;
    }
    // Opening an original sends a URI to another app. Saving only writes to the
    // document the user chose. Keep those permissions separate.
    private static boolean validLeaf(String name) {
        return name != null && name.length() <= 4096 && name.lastIndexOf('.') > 0
            && name.matches("[^\\p{Cc}/\\\\<>:\"|?*\\u202a-\\u202e\\u2066-\\u2069]+");
    }
    static boolean isDocumentName(String name) {
        return validLeaf(name) && name.substring(name.lastIndexOf('.') + 1)
            .matches("(?i)xlsx?|docx?|pptx?|pdf|md|csv|tsv|json|txt|html|zip|glb|stl|webm|wav|patch|png|jpe?g|webp|gif");
    }
    static boolean canSave(String name, boolean original) {
        if (!validLeaf(name)) return false;
        if (isDocumentName(name) || name.toLowerCase(java.util.Locale.ROOT).endsWith(".jsonl")) return true;
        if (!original) return false;
        String ext = name.substring(name.lastIndexOf('.') + 1);
        return ext.matches("[a-zA-Z0-9_+~-]{1,40}")
            && !ext.matches("(?i)apk|apks|xapk|apkm|aab|dex|jar|exe|msi|lnk|scr|bat|cmd|com|vbs|ps1");
    }

    // Android document providers often use a 255-byte leaf. Retain the extension
    // and never split a Unicode code point or rename the chat's original.
    static String boundedName(String name) {
        if (name.getBytes(StandardCharsets.UTF_8).length <= 255) return name;
        String suffix = name.substring(name.lastIndexOf('.'));
        int left = 255 - suffix.getBytes(StandardCharsets.UTF_8).length;
        int end = 0;
        while (end < name.length() - suffix.length()) {
            int cp = name.codePointAt(end);
            left -= cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
            if (left < 0) break;
            end += Character.charCount(cp);
        }
        return name.substring(0, end) + suffix;
    }
    static String typeOf(String filename) {
        String name = filename.toLowerCase(java.util.Locale.ROOT);
        if (name.endsWith(".xls")) return "application/vnd.ms-excel";
        if (name.endsWith(".doc")) return "application/msword";
        if (name.endsWith(".ppt")) return "application/vnd.ms-powerpoint";
        if (name.endsWith(".wav")) return "audio/wav";
        if (name.endsWith(".tsv")) return "text/tab-separated-values";
        if (name.endsWith(".jsonl")) return "application/x-ndjson";
        if (name.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
        if (name.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
        if (name.endsWith(".pptx")) return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
        if (name.endsWith(".pdf")) return "application/pdf";
        if (name.endsWith(".md")) return "text/markdown";
        if (name.endsWith(".csv")) return "text/csv";
        if (name.endsWith(".json")) return "application/json";
        if (name.endsWith(".txt")) return "text/plain";
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".glb")) return "model/gltf-binary";
        if (name.endsWith(".webm")) return "video/webm";
        if (name.endsWith(".stl")) return "model/stl";
        if (name.endsWith(".patch")) return "text/x-diff";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".jpg") || name.endsWith(".jpeg")) return "image/jpeg";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".gif")) return "image/gif";
        if (name.endsWith(".zip")) return "application/zip";
        return "application/octet-stream";
    }
    static void openDocument(Activity activity, File file) {
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file);
        Intent view = new Intent(Intent.ACTION_VIEW);
        view.setDataAndType(uri, typeOf(file.getName()));
        view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(view);
    }
    static void open(Activity activity, File file) {
        launchChooser(activity, intent(activity, file));
    }

    static void openImages(Activity activity, List<File> files) {
        if (files.size() == 1) {
            open(activity, files.get(0));
            return;
        }
        ArrayList<Uri> uris = new ArrayList<>(files.size());
        for (File file : files) {
            uris.add(FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file));
        }
        Intent send = new Intent(Intent.ACTION_SEND_MULTIPLE);
        String mime = typeOf(files.get(0).getName());
        for (File file : files) {
            if (!mime.equals(typeOf(file.getName()))) {
                mime = "image/*";
                break;
            }
        }
        send.setType(mime);
        send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
        ClipData clip = ClipData.newRawUri("FreeSeek", uris.get(0));
        for (int index = 1; index < uris.size(); index++) {
            clip.addItem(new ClipData.Item(uris.get(index)));
        }
        send.setClipData(clip);
        send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        launchChooser(activity, send);
    }

    /** Preserve original image bytes, including animation, and roll back incomplete entries. */
    static void saveImagesToGallery(Context context, List<File> files) throws IOException {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            throw new IOException("Gallery storage is unavailable");
        }
        ContentResolver resolver = context.getContentResolver();
        Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        List<Uri> pending = new ArrayList<>(files.size());
        boolean saved = false;
        try {
            for (File file : files) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, file.getName());
                String mime = typeOf(file.getName());
                if (!mime.startsWith("image/")) throw new IOException("Unsupported gallery file");
                values.put(MediaStore.Images.Media.MIME_TYPE, mime);
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/FreeSeek");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);
                Uri uri = resolver.insert(collection, values);
                if (uri == null) throw new IOException("Gallery destination unavailable");
                pending.add(uri);
                try (OutputStream stream = resolver.openOutputStream(uri, "w")) {
                    if (stream == null) throw new IOException("Cannot write gallery image");
                    if (Files.copy(file.toPath(), stream) != file.length()) {
                        throw new IOException("Incomplete gallery image");
                    }
                }
            }
            ContentValues publication = new ContentValues();
            publication.put(MediaStore.Images.Media.IS_PENDING, 0);
            for (Uri uri : pending) {
                if (resolver.update(uri, publication, null, null) != 1) {
                    throw new IOException("Cannot publish gallery image");
                }
            }
            saved = true;
        } finally {
            if (!saved) {
                for (Uri uri : pending) {
                    try {
                        resolver.delete(uri, null, null);
                    } catch (RuntimeException ignored) {
                        // The original write error is returned to the caller.
                    }
                }
            }
        }
    }

    static void openText(Activity activity, String text) {
        Intent send = new Intent(Intent.ACTION_SEND);
        send.setType("text/plain");
        send.putExtra(Intent.EXTRA_TEXT, text);
        launchChooser(activity, send);
    }

    static void launchChooser(Activity activity, Intent send) {
        Intent chooser = Intent.createChooser(send, null);
        chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(chooser);
    }
}

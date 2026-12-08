package app.freeseek.chat;

import android.content.ContentResolver;
import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.database.Cursor;
import android.net.Uri;
import android.os.CancellationSignal;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import androidx.core.content.FileProvider;
import java.io.Closeable;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.UUID;

/** Give WebView a seekable ZIP when a document provider only supplies a stream. */
final class BackupImportSource {
    interface Progress { void update(long bytes, long total); }
    static final class NoSpace extends IOException {}
    static final class CacheWriteError extends IOException {
        CacheWriteError(IOException cause) { super(cause); }
    }

    private static final String DIRECTORY = "history-import-sources";
    private static boolean swept;
    final String id = UUID.randomUUID().toString();
    private final Context context;
    private final File copy;
    private final CancellationSignal stop = new CancellationSignal();
    long expectedBytes = -1;
    long copiedBytes;
    boolean needsCopy;

    BackupImportSource(Context context) {
        this.context = context.getApplicationContext();
        copy = new File(new File(context.getCacheDir(), DIRECTORY), id + ".zip");
    }

    // A process killed during import cannot release its lease. Only this feature writes here.
    static synchronized void sweepPreviousProcess(Context context) {
        if (swept) return;
        swept = true;
        File[] files = new File(context.getCacheDir(), DIRECTORY).listFiles();
        if (files != null) for (File file : files) {
            if (file.isFile() && file.getName().matches("[0-9a-f-]{36}\\.zip")) file.delete();
        }
    }

    Uri prepare(Uri uri, Progress progress) throws IOException {
        ContentResolver resolver = context.getContentResolver();
        long reported = -1;
        String name = "backup.zip";
        try (Cursor row = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE},
                null, null, null, stop)) {
            if (row != null && row.moveToFirst()) {
                int size = row.getColumnIndex(OpenableColumns.SIZE);
                int title = row.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (size >= 0 && !row.isNull(size)) reported = row.getLong(size);
                if (title >= 0 && !row.isNull(title)) name = row.getString(title);
            }
        } catch (RuntimeException unavailableMetadata) {
            stop.throwIfCanceled(); // Metadata is optional. The stream can still be readable.
        }
        try (AssetFileDescriptor asset = resolver.openAssetFileDescriptor(uri, "r", stop)) {
            if (asset == null) throw new IOException("No document stream");
            return prepare(uri, asset, reported, name, progress);
        }
    }

    Uri prepare(Uri uri, AssetFileDescriptor asset, long reported, String name, Progress progress) throws IOException {
        long stat = asset.getParcelFileDescriptor().getStatSize();
        expectedBytes = asset.getDeclaredLength() >= 0 ? asset.getDeclaredLength() : reported;
        if (asset.getStartOffset() == 0 && stat >= 0 && stat == reported &&
                (asset.getDeclaredLength() < 0 || asset.getDeclaredLength() == stat)) {
            // A regular file with reliable size is read in place, including multi-GiB local backups.
            try {
                if (Os.lseek(asset.getFileDescriptor(), 0, OsConstants.SEEK_CUR) == 0) return uri;
            } catch (ErrnoException notSeekable) { /* Read it once below. */ }
        }
        needsCopy = true;
        File directory = copy.getParentFile();
        if (!directory.isDirectory() && !directory.mkdirs()) {
            throw new CacheWriteError(new IOException("Cannot open import cache"));
        }
        if (expectedBytes > 0 && expectedBytes > directory.getUsableSpace()) throw new NoSpace();
        progress.update(0, expectedBytes);
        stop.setOnCancelListener(() -> closeQuietly(asset));
        boolean ready = false;
        try {
            long last = SystemClock.elapsedRealtime();
            byte[] buffer = new byte[128 * 1024];
            try (InputStream in = asset.createInputStream(); FileOutputStream out = openCopy()) {
                for (int n; (n = in.read(buffer)) != -1;) {
                    stop.throwIfCanceled();
                    if (expectedBytes > 0 && n > expectedBytes - copiedBytes) throw new IOException("Provider size changed");
                    try { out.write(buffer, 0, n); }
                    catch (IOException error) { throw cacheFailure(error); }
                    copiedBytes += n;
                    long now = SystemClock.elapsedRealtime();
                    if (now - last >= 250) { progress.update(copiedBytes, expectedBytes); last = now; }
                }
            }
            stop.throwIfCanceled();
            if (expectedBytes > 0 && copiedBytes != expectedBytes) throw new IOException("Incomplete provider stream");
            Uri result = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", copy, name);
            ready = true;
            return result;
        } finally {
            stop.setOnCancelListener(null);
            if (!ready) copy.delete();
        }
    }

    private FileOutputStream openCopy() throws IOException {
        try { return new FileOutputStream(copy); }
        catch (IOException error) { throw cacheFailure(error); }
    }

    private static IOException cacheFailure(IOException error) {
        for (Throwable cause = error; cause != null; cause = cause.getCause()) {
            if (cause instanceof ErrnoException) {
                int errno = ((ErrnoException) cause).errno;
                if (errno == OsConstants.ENOSPC || errno == OsConstants.EDQUOT) return new NoSpace();
            }
            if (String.valueOf(cause.getMessage()).contains("ENOSPC")) return new NoSpace();
        }
        return new CacheWriteError(error);
    }

    void discard() {
        stop.cancel();
        copy.delete();
    }

    private static void closeQuietly(Closeable source) {
        try { source.close(); } catch (IOException ignored) {}
    }
}

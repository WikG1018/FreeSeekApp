package app.freeseek.chat;

import android.content.ContentProvider;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.File;
import java.io.FileNotFoundException;

/** Exposes exactly the installed standalone APK, under a temporary read grant from the chooser. */
public final class InstalledApkProvider extends ContentProvider {
    static final String MIME = "application/vnd.android.package-archive";
    private static final String[] COLUMNS = { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE };

    static Uri uri(Context context) {
        try {
            PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            return new Uri.Builder().scheme(ContentResolver.SCHEME_CONTENT)
                .authority(context.getPackageName() + ".installer")
                .appendPath(Long.toString(info.lastUpdateTime))
                .appendPath("FreeSeek-v" + info.versionName + ".apk").build();
        } catch (PackageManager.NameNotFoundException error) {
            throw new IllegalStateException("Installed package unavailable", error);
        }
    }

    static boolean isStandalone(Context context) {
        String[] splits = context.getApplicationInfo().splitSourceDirs;
        return splits == null || splits.length == 0;
    }

    @Override public boolean onCreate() { return true; }

    private boolean isCurrent(Uri requested) {
        Context context = getContext();
        return context != null && isStandalone(context) && uri(context).equals(requested);
    }

    @Override public String getType(Uri requested) {
        return isCurrent(requested) ? MIME : null;
    }

    @Override public Cursor query(Uri requested, String[] projection, String selection,
                                  String[] selectionArgs, String sortOrder) {
        String[] columns = projection == null ? COLUMNS : projection;
        MatrixCursor cursor = new MatrixCursor(columns, 1);
        if (isCurrent(requested)) {
            MatrixCursor.RowBuilder row = cursor.newRow();
            for (String column : columns) {
                if (OpenableColumns.DISPLAY_NAME.equals(column)) row.add(requested.getLastPathSegment());
                else if (OpenableColumns.SIZE.equals(column)) row.add(installedFile().length());
                else row.add(null);
            }
        }
        return cursor;
    }

    private File installedFile() {
        return new File(getContext().getApplicationInfo().sourceDir);
    }

    @Override public ParcelFileDescriptor openFile(Uri requested, String mode) throws FileNotFoundException {
        if (!"r".equals(mode) || !isCurrent(requested)) {
            throw new FileNotFoundException("Installed package unavailable in this mode");
        }
        return ParcelFileDescriptor.open(installedFile(), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String where, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String where, String[] args) { throw new UnsupportedOperationException(); }
}

package app.freeseek.chat;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteDatabaseCorruptException;
import com.getcapacitor.JSObject;
import java.io.File;

/** Serial access only. Never treat an unreadable library as a fresh install. */
final class AssistantSqlStore implements AutoCloseable {
    private final Context context;
    private final File path;
    private SQLiteDatabase db;

    AssistantSqlStore(Context context) {
        this.context = context;
        path = new File(context.getNoBackupFilesDir(), "assistants.sqlite");
    }

    private SQLiteDatabase open() {
        if (db != null && db.isOpen()) return db;
        if ((!path.exists() && (new File(path + "-wal").exists() || new File(path + "-journal").exists()))
                || (path.exists() && path.length() == 0)) {
            throw new SQLiteDatabaseCorruptException("Incomplete assistant database");
        }
        SQLiteDatabase conn = SQLiteDatabase.openDatabase(path.getAbsolutePath(), null,
            SQLiteDatabase.CREATE_IF_NECESSARY | SQLiteDatabase.NO_LOCALIZED_COLLATORS,
            damaged -> {
                DiagnosticsLog.warn(context, "storage", "assistant.sqlite-corrupt", new JSObject());
                // Stop the framework's second open attempt. Preserve the database and journals.
                throw new SQLiteDatabaseCorruptException("Assistant database unavailable");
            });
        try {
            try (Cursor setting = conn.rawQuery("PRAGMA secure_delete=ON", null)) {
                if (!setting.moveToFirst() || setting.getInt(0) != 1) throw new IllegalStateException();
            }
            conn.enableWriteAheadLogging();
            conn.execSQL("PRAGMA synchronous=FULL");
            conn.execSQL("CREATE TABLE IF NOT EXISTS library_v1(part INTEGER PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL)");
            db = conn;
            return conn;
        } catch (RuntimeException error) {
            conn.close();
            throw error;
        }
    }

    JSObject snapshot(int expected, String value) {
        try {
            SQLiteDatabase current = open();
            current.beginTransaction();
            try {
                JSObject result = new JSObject();
                int revision = 0, count = 0;
                StringBuilder body = new StringBuilder();
                try (Cursor rows = current.rawQuery("SELECT part, rev, body FROM library_v1 ORDER BY part", null)) {
                    while (rows.moveToNext()) {
                        int next = rows.getInt(1);
                        if (rows.getInt(0) != count || next <= 0 || (count > 0 && next != revision)
                                || rows.isNull(2)) {
                            throw new SQLiteDatabaseCorruptException("Inconsistent assistant snapshot");
                        }
                        revision = next;
                        count++;
                        if (value == null) body.append(rows.getString(2));
                    }
                }
                if (value != null) {
                    if (revision != expected || value.isEmpty() || revision == Integer.MAX_VALUE) {
                        throw new IllegalStateException("Invalid assistant revision");
                    }
                    current.execSQL("DELETE FROM library_v1");
                    revision++;
                    int part = 0;
                    for (int start = 0; start < value.length();) {
                        int end = Math.min(value.length(), start + 65536);
                        if (end < value.length() && Character.isHighSurrogate(value.charAt(end - 1))) end--;
                        current.execSQL("INSERT INTO library_v1 VALUES(?,?,?)",
                            new Object[]{part++, revision, value.substring(start, end)});
                        start = end;
                    }
                } else if (revision != 0) {
                    result.put("value", body.toString());
                }
                result.put("revision", revision);
                current.setTransactionSuccessful();
                return result;
            } finally {
                current.endTransaction();
            }
        } catch (RuntimeException failure) {
            close();
            throw failure;
        }
    }

    @Override public void close() {
        if (db != null) {
            db.close();
            db = null;
        }
    }
}

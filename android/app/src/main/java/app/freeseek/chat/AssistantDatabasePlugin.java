package app.freeseek.chat;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Independent, bounded library snapshots. Chunk rows stay below CursorWindow limits. */
@CapacitorPlugin(name = "AssistantDatabase")
public final class AssistantDatabasePlugin extends Plugin {
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private SQLiteDatabase db;
    private boolean closed;

    @Override protected void handleOnDestroy() {
        IO.execute(() -> {
            closed = true;
            if (db != null) db.close();
        });
    }

    @PluginMethod public void snapshot(PluginCall call) {
        IO.execute(() -> {
            try {
                if (closed) throw new IllegalStateException();
                if (db == null) {
                    db = SQLiteDatabase.openOrCreateDatabase(
                        new java.io.File(getContext().getNoBackupFilesDir(), "assistants.sqlite"), null);
                    try (Cursor setting = db.rawQuery("PRAGMA secure_delete=ON", null)) {
                        setting.moveToFirst();
                    }
                }
                db.execSQL("CREATE TABLE IF NOT EXISTS library_v1(part INTEGER PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL)");
                JSObject result = new JSObject();
                db.beginTransaction();
                try {
                    StringBuilder body = new StringBuilder();
                    int rev = 0;
                    try (Cursor rows = db.rawQuery("SELECT rev, body FROM library_v1 ORDER BY part", null)) {
                        while (rows.moveToNext()) {
                            rev = rows.getInt(0);
                            body.append(rows.getString(1));
                        }
                    }
                    String value = call.getString("value");
                    if (value != null) {
                        if (rev != call.getInt("revision", -1)) throw new IllegalStateException();
                        db.execSQL("DELETE FROM library_v1");
                        int part = 0;
                        for (int i = 0; i < value.length();) {
                            int end = Math.min(value.length(), i + 65536);
                            if (end < value.length() && Character.isHighSurrogate(value.charAt(end - 1))) end--;
                            db.execSQL("INSERT INTO library_v1 VALUES(?,?,?)", new Object[]{part++,rev+1,value.substring(i,end)});
                            i = end;
                        }
                        rev++;
                    } else if (rev != 0) result.put("value", body.toString());
                    result.put("revision", rev);
                    db.setTransactionSuccessful();
                } finally { db.endTransaction(); }
                call.resolve(result);
            } catch (Exception e) { call.reject("Assistant storage unavailable", "DATABASE"); }
        });
    }
}

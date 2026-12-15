package app.freeseek.chat;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.DatabaseUtils;
import android.database.sqlite.SQLiteDatabase;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import org.json.JSONArray;

/** Private SQLite store. Dispatch and close must run on the same worker thread. */
final class ChatSqlStore implements AutoCloseable {
    private static final Set<String> STORES = new HashSet<>(Arrays.asList("sessions", "sessionsStaging",
        "sessionSummaries", "files", "filesStaging", "historyState"));
    private final Context context;
    private final ScheduledExecutorService worker;
    private final LongSupplier freeBytes;

    ChatSqlStore(Context context, ScheduledExecutorService worker) {
        this(context, worker, () -> WebStorageHeadroom.read(context.getNoBackupFilesDir()).available);
    }

    ChatSqlStore(Context context, ScheduledExecutorService worker, LongSupplier freeBytes) {
        this.context = context;
        this.worker = worker;
        this.freeBytes = freeBytes;
    }
    private static final int CHUNK = 192 * 1024;
    private static final int SCHEMA = 1;
    private static final long DISK_RESERVE = 4L * 1024 * 1024;
    private SQLiteDatabase db;
    private String transaction;
    private boolean writing, migrating, stopped;
    private ScheduledFuture<?> expiry;
    private String pendingStore, pendingKey;
    private long remaining;
    private int nextPart;

    static final class Busy extends IllegalStateException {}

    private void open() {
        if (db != null && db.isOpen()) return;
        File dir = context.getNoBackupFilesDir();
        File path = new File(dir, "freeseek-history.sqlite");
        boolean missingAfterActivation = !path.exists() && context.getSharedPreferences("chat-database",
            Context.MODE_PRIVATE).getBoolean("activated", false);
        if (missingAfterActivation && (new File(path.getPath() + "-wal").exists() ||
                new File(path.getPath() + "-journal").exists())) {
            throw new IllegalStateException("Unresolved database journal");
        }
        // Never let Android's default corruption handler delete a user's chat database.
        SQLiteDatabase connection = SQLiteDatabase.openDatabase(path.getAbsolutePath(), null,
            SQLiteDatabase.CREATE_IF_NECESSARY | SQLiteDatabase.NO_LOCALIZED_COLLATORS,
            damaged -> DiagnosticsLog.warn(context, "storage", "history.sqlite-corrupt", new JSObject()));
        try {
            connection.setForeignKeyConstraintsEnabled(true);
            connection.enableWriteAheadLogging();
            connection.execSQL("PRAGMA synchronous=FULL");
            if (connection.getVersion() == 0) {
                connection.beginTransaction();
                try {
                    connection.execSQL("CREATE TABLE control (id INTEGER PRIMARY KEY CHECK(id=1), ready INTEGER NOT NULL)");
                    // A missing native file must go through the existing independent
                    // vault checks, never through a second import of stale WebView data.
                    connection.execSQL("INSERT INTO control VALUES(1,?)", new Object[]{missingAfterActivation ? 1 : 0});
                    connection.execSQL("CREATE TABLE records (s TEXT NOT NULL,k TEXT NOT NULL,doc TEXT NOT NULL,"
                        + "json_bytes INTEGER NOT NULL,field TEXT NOT NULL,mime TEXT NOT NULL,bytes INTEGER NOT NULL,"
                        + "PRIMARY KEY(s,k)) WITHOUT ROWID");
                    connection.execSQL("CREATE TABLE pieces (s TEXT NOT NULL,k TEXT NOT NULL,n INTEGER NOT NULL,b BLOB NOT NULL,"
                        + "PRIMARY KEY(s,k,n),FOREIGN KEY(s,k) REFERENCES records(s,k) ON DELETE CASCADE) WITHOUT ROWID");
                    connection.execSQL("CREATE TABLE refs (file TEXT NOT NULL,s TEXT NOT NULL,k TEXT NOT NULL,"
                        + "PRIMARY KEY(file,s,k),FOREIGN KEY(s,k) REFERENCES records(s,k) ON DELETE CASCADE) WITHOUT ROWID");
                    connection.execSQL("CREATE INDEX ref_chat ON refs(s,k)");
                    connection.setVersion(SCHEMA);
                    connection.setTransactionSuccessful();
                } finally { connection.endTransaction(); }
            }
            if (connection.getVersion() != SCHEMA) throw new IllegalStateException("Unsupported chat store");
            db = connection;
            if (missingAfterActivation) {
                DiagnosticsLog.warn(context, "storage", "history.sqlite-missing", new JSObject());
            }
        } catch (RuntimeException error) {
            connection.close();
            throw error;
        }
    }

    private boolean ready() {
        return DatabaseUtils.longForQuery(db, "SELECT ready FROM control WHERE id=1", null) == 1;
    }

    // A checkpoint saves only verified copies. Normal reads remain locked out
    // until a separate final commit publishes the complete, rechecked key set.
    private void checkpoint() {
        if (!migrating || remaining != 0) throw new IllegalStateException("Invalid migration checkpoint");
        try {
            db.setTransactionSuccessful();
            db.endTransaction();
            db.beginTransactionNonExclusive();
            if (ready()) throw new IllegalStateException("Migration already finished");
            expireLater();
        } catch (RuntimeException error) {
            if (!db.inTransaction()) transaction = null;
            throw error;
        }
    }

    private void verifyInventory(JSObject expected) {
        if (expected == null) throw new IllegalStateException("Missing source counts");
        for (String name : STORES) {
            if (expected.optLong(name, -1) != DatabaseUtils.longForQuery(db,
                    "SELECT count(*) FROM records WHERE s=?", new String[]{name})) {
                throw new IllegalStateException("Incomplete chat migration");
            }
        }
    }

    private void expireLater() {
        if (expiry != null) expiry.cancel(false);
        expiry = worker.schedule(() -> finish(false), 90, TimeUnit.SECONDS);
    }

    private void finish(boolean commit) {
        if (expiry != null) expiry.cancel(false);
        expiry = null;
        if (transaction == null) return;
        transaction = null;
        try {
            if (commit) {
                if (remaining != 0) throw new IllegalStateException("Incomplete chat data");
                if (migrating) db.execSQL("UPDATE control SET ready=1 WHERE id=1");
                db.setTransactionSuccessful();
            }
        } finally {
            remaining = 0;
            pendingStore = pendingKey = null;
            db.endTransaction();
        }
    }

    @Override public void close() {
        stopped = true;
        try { finish(false); } finally { if (db != null) db.close(); }
    }

    JSObject dispatch(String token, JSObject input) throws Exception {
        if (stopped) throw new IllegalStateException("Closed chat store");
        try {
            return execute(token, input);
        } catch (Busy busy) {
            throw busy;
        } catch (Exception error) {
            if (token.equals(transaction)) {
                try { finish(false); } catch (RuntimeException ignored) { /* original failure wins */ }
            }
            throw error;
        }
    }

    private void confirmActivation() {
        if (!ready() || !"ok".equals(DatabaseUtils.stringForQuery(db, "PRAGMA quick_check(1)", null))) {
            throw new IllegalStateException("Migration readback failed");
        }
        if (!context.getSharedPreferences("chat-database", Context.MODE_PRIVATE)
                .edit().putBoolean("activated", true).commit()) {
            throw new IllegalStateException("Activation marker unavailable");
        }
    }

    private JSObject execute(String token, JSObject input) throws Exception {
        String op = input.getString("op", "");
        if ("open".equals(op)) {
            // A page reload can leave the old JS client holding an uncommitted transaction.
            finish(false);
            File dir = context.getNoBackupFilesDir();
            var marker = context.getSharedPreferences("chat-database", Context.MODE_PRIVATE);
            if (db == null && !marker.getBoolean("activated", false) &&
                    !new File(dir, "freeseek-history.sqlite").exists() &&
                    !new File(dir, "freeseek-history.sqlite-wal").exists() &&
                    !new File(dir, "freeseek-history.sqlite-journal").exists() &&
                    freeBytes.getAsLong() < DISK_RESERVE) {
                return new JSObject().put("ready", false).put("lowSpace", true);
            }
            open();
            boolean active = ready();
            if (!active && marker.getBoolean("activated", false)) throw new IllegalStateException("Missing native store");
            if (active && !marker.getBoolean("activated", false)) confirmActivation();
            return new JSObject().put("ready", active).put("lowSpace", !active && freeBytes.getAsLong() < DISK_RESERVE);
        }
        if (token.isEmpty() || db == null) throw new IllegalStateException("Invalid chat transaction");
        if ("begin".equals(op)) {
            if (transaction != null) throw new Busy();
            db.beginTransactionNonExclusive();
            transaction = token;
            migrating = input.optBoolean("migrate");
            writing = migrating || input.optBoolean("write");
            if (migrating == ready()) throw new IllegalStateException("Chat store changed");
            long copied = migrating ? DatabaseUtils.longForQuery(db, "SELECT COUNT(*) FROM records", null) : 0;
            expireLater();
            return new JSObject().put("copied", copied);
        }
        if (!token.equals(transaction)) throw new IllegalStateException("Expired chat transaction");
        if ("checkpoint".equals(op)) {
            checkpoint();
            return new JSObject();
        }
        if ("commit".equals(op) || "rollback".equals(op)) {
            boolean commit = "commit".equals(op);
            if (commit && migrating) {
                verifyInventory(input.getJSObject("counts"));
            }
            finish(commit);
            if (commit && migrating) {
                // Verify the on-disk commit on a fresh handle before the source can be retired.
                db.close();
                open();
                confirmActivation();
            }
            return new JSObject();
        }
        expireLater();
        String store = input.getString("store", "");
        if (!STORES.contains(store)) throw new IllegalArgumentException("Unknown store");
        if (remaining != 0 && !"append".equals(op)) throw new IllegalStateException("Missing chat bytes");
        if ("usagePage".equals(op)) return ChatUsageReader.page(db, store, input.getJSONArray("ids"));
        if ("scan".equals(op) || "count".equals(op)) return query(store, input, op);
        if ("piece".equals(op)) {
            try (Cursor c = db.rawQuery("SELECT b FROM pieces WHERE s=? AND k=? AND n=?",
                    new String[]{store, input.getString("key"), Integer.toString(input.getInt("part"))})) {
                if (!c.moveToFirst()) throw new IllegalStateException("Missing chat chunk");
                return new JSObject().put("data", Base64.encodeToString(c.getBlob(0), Base64.NO_WRAP));
            }
        }
        if (!writing) throw new IllegalStateException("Read-only chat transaction");
        switch (op) {
            case "remove": return query(store, input, op);
            case "put": return put(store, input);
            case "append": return append(store, input);
            default: throw new IllegalArgumentException("Unknown history operation");
        }
    }

    private JSObject put(String store, JSObject input) throws Exception {
        String key = input.getString("key");
        if (key == null || key.indexOf(0) >= 0) throw new IllegalArgumentException("Invalid key");
        String json = input.getString("doc", "");
        String field = input.getString("field", "");
        long jsonBytes = input.optLong("jsonBytes");
        long bytes = input.optLong("bytes");
        if (jsonBytes < 0 || bytes < 0 || jsonBytes > Integer.MAX_VALUE || bytes > Integer.MAX_VALUE ||
            (jsonBytes == 0) == json.isEmpty() || json.length() > 65536 ||
            (field.isEmpty() && bytes > 0)) throw new IllegalArgumentException("Invalid record");
        if (migrating && DISK_RESERVE + jsonBytes + bytes > freeBytes.getAsLong()) {
            throw new android.database.sqlite.SQLiteFullException("Not enough space for chat record");
        }
        if (!input.optBoolean("add")) db.delete("records", "s=? AND k=?", new String[]{store, key});
        ContentValues values = new ContentValues();
        values.put("s", store);
        values.put("k", key);
        values.put("doc", json);
        values.put("json_bytes", jsonBytes);
        values.put("field", field);
        values.put("mime", input.getString("mime", ""));
        values.put("bytes", bytes);
        db.insertOrThrow("records", null, values);
        if (store.equals("sessionSummaries")) {
            JSONArray ids = input.optJSONArray("files");
            if (ids != null) {
                try (var add = db.compileStatement("INSERT OR IGNORE INTO refs(file,s,k) VALUES(?,?,?)")) {
                    add.bindString(2, store);
                    add.bindString(3, key);
                    for (int i = 0; i < ids.length(); i++) {
                        add.bindString(1, ids.getString(i));
                        add.execute();
                    }
                }
            }
        }
        nextPart = 0;
        pendingStore = store;
        pendingKey = key;
        remaining = jsonBytes + bytes;
        return new JSObject();
    }

    private JSObject append(String store, JSObject input) throws Exception {
        String key = input.getString("key");
        if (!store.equals(pendingStore) || !key.equals(pendingKey) ||
                input.getInt("part") != nextPart || remaining <= 0) throw new IllegalArgumentException("Unexpected chunk");
        byte[] data = Base64.decode(input.getString("data"), Base64.NO_WRAP);
        if (data.length != Math.min(remaining, CHUNK)) throw new IllegalArgumentException("Incomplete chunk");
        db.execSQL("INSERT INTO pieces(s,k,n,b) VALUES(?,?,?,?)", new Object[]{store, key, nextPart++, data});
        remaining -= data.length;
        return new JSObject();
    }

    private JSObject query(String store, JSObject input, String op) throws Exception {
        ArrayList<String> args = new ArrayList<>();
        args.add(store);
        StringBuilder where = new StringBuilder("s=?");
        if (input.has("file")) {
            if (!store.equals("sessionSummaries")) throw new IllegalArgumentException("Invalid file index");
            where.append(" AND k IN (SELECT k FROM refs WHERE file=?)");
            args.add(input.getString("file"));
        }
        if (input.has("key")) { where.append(" AND k=?"); args.add(input.getString("key")); }
        if (input.has("after")) { where.append(" AND k>?"); args.add(input.getString("after")); }
        if (input.has("lower")) { where.append(" AND k>=?"); args.add(input.getString("lower")); }
        if (input.has("upper")) { where.append(" AND k<?"); args.add(input.getString("upper")); }
        String[] params = args.toArray(new String[0]);
        if (op.equals("remove")) {
            if (!input.has("key") && !input.has("lower") && !input.optBoolean("clear"))
                throw new IllegalArgumentException("Missing delete bounds");
            db.delete("records", where.toString(), params);
            return new JSObject();
        }
        if (op.equals("count")) {
            return new JSObject().put("count", DatabaseUtils.longForQuery(db,
                "SELECT COUNT(*) FROM records WHERE " + where, params));
        }
        boolean keysOnly = input.optBoolean("keysOnly");
        String columns = keysOnly ? "k" : "k,doc,json_bytes,field,mime,bytes";
        int limit = Math.max(1, Math.min(256, input.optInt("limit", 256)));
        JSArray rows = new JSArray();
        int length = 0;
        boolean more;
        try (Cursor c = db.rawQuery("SELECT " + columns + " FROM records WHERE " + where +
                " ORDER BY k LIMIT " + (limit + 1), params)) {
            while ((more = c.moveToNext()) && rows.length() < limit && length < 65536) {
                JSObject row = new JSObject().put("key", c.getString(0));
                length += c.getString(0).length();
                if (!keysOnly) {
                    String doc = c.getString(1);
                    length += doc.length();
                    row.put("doc", doc).put("jsonBytes", c.getLong(2)).put("field", c.getString(3))
                        .put("mime", c.getString(4)).put("bytes", c.getLong(5));
                }
                rows.put(row);
            }
        }
        return new JSObject().put("rows", rows).put("more", more);
    }
}

package app.freeseek.chat;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.ContextWrapper;
import android.content.SharedPreferences;
import android.database.sqlite.SQLiteConstraintException;
import android.util.Base64;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.getcapacitor.JSObject;
import java.io.File;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import org.json.JSONArray;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class ChatSqlStoreTest {
    private final ScheduledThreadPoolExecutor io = new ScheduledThreadPoolExecutor(1);
    private ChatSqlStore store;
    private File dir;
    private Context isolated;
    private String prefs;

    @Before public void setup() throws Exception {
        var app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        prefs = "sql-test-" + UUID.randomUUID();
        dir = new File(app.getNoBackupFilesDir(), prefs);
        assertTrue(dir.mkdir());
        isolated = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
            @Override public SharedPreferences getSharedPreferences(String name, int mode) {
                return super.getSharedPreferences(prefs, mode);
            }
        };
        store = new ChatSqlStore(isolated, io);
        assertFalse(run(op("open")).getBoolean("ready"));
    }

    @After public void finish() {
        if (store != null) store.close();
        io.shutdownNow();
        if (isolated != null) isolated.deleteSharedPreferences(prefs);
        if (dir != null) {
            if (dir.listFiles() != null) for (File file : dir.listFiles()) file.delete();
            dir.delete();
        }
    }

    private JSObject op(String operation) {
        return new JSObject().put("op", operation).put("store", "sessions");
    }
    private JSObject run(JSObject data) throws Exception { return store.dispatch("unit", data); }
    private JSObject put(String key, String value) {
        return op("put").put("key", key).put("doc", value);
    }
    private JSObject publish(int chats) {
        return op("commit").put("counts", new JSObject().put("sessions", chats).put("sessionsStaging", 0)
            .put("files", 0).put("filesStaging", 0).put("sessionSummaries", 0).put("historyState", 0));
    }
    private void activate() throws Exception {
        run(op("begin").put("migrate", true));
        run(put("first","第一条消息"));
        run(publish(1));
    }

    @Test public void restartResumesOnlySealedBatchesAndRequiresAllCounts() throws Exception {
        run(op("begin").put("migrate", true));
        run(put("a","已核对"));
        run(op("checkpoint"));
        run(put("b","未完成"));
        store.close();
        store = new ChatSqlStore(isolated, io);
        assertFalse(run(op("open")).getBoolean("ready"));
        assertThrows(IllegalStateException.class, () -> run(op("begin")));
        assertEquals(1, run(op("begin").put("migrate", true)).getInt("copied"));
        assertThrows(IllegalStateException.class, () -> run(publish(2)));
        assertFalse(run(op("open")).getBoolean("ready"));
        run(op("begin").put("migrate", true));
        assertThrows(IllegalStateException.class, () -> run(op("commit")));
        assertEquals(1, run(op("begin").put("migrate", true)).getInt("copied"));
        run(put("b","已补回").put("add", true));
        run(publish(2));
        assertTrue(run(op("open")).getBoolean("ready"));
        run(op("begin"));
        assertEquals(2, run(op("count")).getInt("count"));
        assertEquals("已补回", run(op("scan").put("key","b")).getJSONArray("rows").getJSONObject(0).getString("doc"));
        run(op("commit"));
    }

    @Test public void checkpointRejectsIncompleteBlobsAndNormalWrites() throws Exception {
        run(op("begin").put("migrate", true));
        run(put("f","{}").put("store","files").put("field","blob").put("bytes",128));
        assertThrows(IllegalStateException.class, () -> run(op("checkpoint")));
        activate();
        run(op("begin").put("write", true));
        run(put("uncommitted","draft"));
        assertThrows(IllegalStateException.class, () -> run(op("checkpoint")));
        run(op("begin"));
        assertEquals(1, run(op("count")).getInt("count"));
        run(op("commit"));
    }

    @Test public void interruptedMigrationAndEditsNeverExposeHalfAHistoricalRecord() throws Exception {
        run(op("begin").put("migrate", true));
        run(put("partial","draft"));
        store.close();
        store = new ChatSqlStore(isolated, io);
        assertFalse(run(op("open")).getBoolean("ready"));
        activate();
        run(op("begin").put("write", true));
        assertEquals(1, run(op("count")).getInt("count"));
        run(put("transient","draft"));
        assertThrows(SQLiteConstraintException.class, () -> run(put("first","stale").put("add", true)));
        store.close();
        store = new ChatSqlStore(isolated, io);
        assertTrue(run(op("open")).getBoolean("ready"));
        run(op("begin"));
        assertEquals(1, run(op("count")).getInt("count"));
        assertEquals("第一条消息", run(op("scan")).getJSONArray("rows").getJSONObject(0).getString("doc"));
        run(op("commit"));
    }

    @Test public void lowSpaceBeforeAndAfterActivationNeverSelectsTheWrongStore() throws Exception {
        try (var probe = new ChatSqlStore(isolated, io, () -> 0)) {
            JSObject result = probe.dispatch("", op("open"));
            assertFalse(result.getBoolean("ready"));
            assertTrue(result.getBoolean("lowSpace"));
            probe.dispatch("copy", op("begin").put("migrate", true));
            assertThrows(android.database.sqlite.SQLiteFullException.class,
                () -> probe.dispatch("copy", put("paused", "test")));
        }
        activate();
        try (var probe = new ChatSqlStore(isolated, io, () -> 0)) {
            JSObject result = probe.dispatch("", op("open"));
            assertTrue(result.getBoolean("ready"));
            assertFalse(result.getBoolean("lowSpace"));
        }
    }

    @Test public void usagePageOnlyReturnsBillingFieldsFromInlineChunkedAndPackedChats() throws Exception {
        activate();
        String json = "{\"id\":\"bill\",\"usageOriginId\":\"origin\",\"title\":\"private title\",\"messages\":["
            + "{\"role\":\"user\",\"content\":\"private question\"},"
            + "{\"role\":\"assistant\",\"id\":\"answer\",\"model\":\"requested\",\"responseModel\":\"reported\","
            + "\"connection\":{\"providerId\":\"connection1\",\"revision\":\"private\"},"
            + "\"blocks\":[{\"text\":\"private %s\"}],"
            + "\"usageHistory\":[{\"usage\":{\"input_tokens\":8,\"cache_counts\":null,"
            + "\"standalone_search_requests\":2,\"standalone_image_requests\":1},\"createdAt\":123},"
            + "{\"providerId\":null,\"requestedModel\":\"chosen\",\"model\":\"provider\",\"createdAt\":456,"
            + "\"usage\":{\"cache_counts\":{\"input\":12,\"hit\":5},\"server_tool_use\":{\"tool_fetch\":3}}}]}],"
            + "\"inherited\":{\"messages\":[{\"usage\":{\"output_tokens\":999}}]},"
            + "\"compressionUsage\":[{\"requestId\":\"charge\",\"source\":\"memory\",\"usage\":{\"output_tokens\":7}}]}";
        String small = json.replace("%s", "短文");
        char[] text = new char[128 * 1024];
        Arrays.fill(text, '长');
        byte[] large = json.replace("%s", new String(text)).getBytes(java.nio.charset.StandardCharsets.UTF_8);
        for (int mode = 0; mode < 3; mode++) {
            run(op("begin").put("write", true));
            if (mode == 0) {
                run(put("bill", small));
            } else {
                run(mode == 1 ? put("bill","").put("jsonBytes",large.length)
                    : put("bill","{}").put("field","payload").put("bytes",large.length));
                for (int offset = 0, part = 0; offset < large.length; offset += 192 * 1024, part++) {
                    String data = Base64.encodeToString(large, offset,
                        Math.min(large.length - offset, 192 * 1024), Base64.NO_WRAP);
                    run(op("append").put("key","bill").put("part",part).put("data",data));
                }
            }
            run(op("commit"));
            run(op("begin"));
            JSObject result = run(op("usagePage").put("ids", new JSONArray().put("bill").put("first")));
            assertEquals(2, result.getInt("count"));
            // "first" is a malformed legacy row in this fixture and must go through the full reader.
            assertEquals(1, result.getJSONArray("rows").length());
            String projected = result.getJSONArray("rows").getJSONObject(0).getString("doc");
            assertFalse(projected.contains("private"));
            assertFalse(projected.contains("999"));
            assertTrue(projected.length() < 1024);
            var row = new org.json.JSONObject(projected);
            var messages = row.getJSONArray("messages");
            assertEquals(1, messages.length());
            var reply = messages.getJSONObject(0);
            assertEquals("origin", row.getString("usageOriginId"));
            assertEquals("answer", reply.getString("id"));
            assertEquals("reported", reply.getString("responseModel"));
            assertEquals("connection1", reply.getJSONObject("connection").getString("providerId"));
            var history = reply.getJSONArray("usageHistory");
            assertEquals(2, history.length());
            assertTrue(history.getJSONObject(0).getJSONObject("usage").isNull("cache_counts"));
            assertEquals(2, history.getJSONObject(0).getJSONObject("usage").getInt("standalone_search_requests"));
            assertEquals(1, history.getJSONObject(0).getJSONObject("usage").getInt("standalone_image_requests"));
            assertTrue(history.getJSONObject(1).has("providerId"));
            assertEquals("chosen", history.getJSONObject(1).getString("requestedModel"));
            assertEquals(3, history.getJSONObject(1).getJSONObject("usage").getJSONObject("server_tool_use").getInt("tool_fetch"));
            assertEquals("charge", row.getJSONArray("compressionUsage").getJSONObject(0).getString("requestId"));
            run(op("commit"));
        }
    }

    @Test public void truncatedBlobCannotReplaceACompleteAttachment() throws Exception {
        activate();
        run(op("begin").put("write", true));
        byte[] data = new byte[192 * 1024];
        Arrays.fill(data, (byte)137);
        String base64 = Base64.encodeToString(data, Base64.NO_WRAP);
        run(put("a","{}").put("store","files").put("field","blob").put("bytes",data.length));
        run(op("append").put("store","files").put("key","a").put("part",0).put("data",base64));
        run(op("commit"));
        run(op("begin").put("write", true));
        run(put("a","{}").put("store","files").put("field","blob").put("bytes",128));
        assertThrows(IllegalStateException.class, () -> run(op("commit")));
        run(op("begin"));
        assertEquals(base64, run(op("piece").put("store","files").put("key","a").put("part",0)).getString("data"));
        run(op("commit"));
    }

    @Test public void missingDatabaseAfterActivationCannotImportOldWebViewRowsAgain() throws Exception {
        activate();
        store.close();
        assertTrue(new File(dir, "freeseek-history.sqlite").delete());
        store = new ChatSqlStore(isolated, io);
        assertTrue(run(op("open")).getBoolean("ready"));
        assertThrows(IllegalStateException.class, () -> run(op("begin").put("migrate", true)));
        run(op("begin"));
        assertEquals(0, run(op("count")).getInt("count"));
        run(op("commit"));
    }

    @Test public void fileIndexAndPendingRangesStayWithinTheirTables() throws Exception {
        activate();
        run(op("begin").put("write", true));
        for (String id : Arrays.asList("a", "b")) {
            run(put(id, "{}").put("store","sessionSummaries").put("files",new JSONArray().put("shared")));
            run(put("pendingSend:" + id, "{}").put("store","historyState"));
        }
        run(put("compression:a","{}").put("store","historyState"));
        run(op("remove").put("store","sessionSummaries").put("key","a"));
        run(op("remove").put("store","historyState").put("lower","pendingSend:").put("upper","pendingSend;"));
        assertEquals(1, run(op("count").put("store","sessionSummaries").put("file","shared")).getInt("count"));
        assertEquals(1, run(op("count").put("store","historyState")).getInt("count"));
        run(op("commit"));
        assertThrows(IllegalStateException.class, () -> run(op("begin").put("migrate", true)));
    }
}

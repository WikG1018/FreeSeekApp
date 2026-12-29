package app.freeseek.chat;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.ContextWrapper;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteDatabaseCorruptException;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import java.io.FileOutputStream;
import java.util.UUID;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class AssistantSqlStoreTest {
    private Context context;
    private File dir, file;

    @Before public void setup() {
        Context app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        dir = new File(app.getNoBackupFilesDir(), "assistant-test-" + UUID.randomUUID());
        assertTrue(dir.mkdir());
        file = new File(dir, "assistants.sqlite");
        context = new ContextWrapper(app) {
            @Override public File getNoBackupFilesDir() { return dir; }
        };
    }

    @After public void close() {
        for (File f : dir.listFiles()) assertTrue(f.delete());
        assertTrue(dir.delete());
    }

    @Test public void upgradesExistingLibraryAndRejectsStaleWriter() throws Exception {
        try (SQLiteDatabase legacy = SQLiteDatabase.openOrCreateDatabase(file, null)) {
            legacy.execSQL("CREATE TABLE library_v1(part INTEGER PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL)");
            legacy.execSQL("INSERT INTO library_v1 VALUES(0,7,?)", new Object[]{"旧人设"});
        }
        String text = new String(new char[65535]).replace((char)0, '中') + "🐳记忆";
        try (AssistantSqlStore store = new AssistantSqlStore(context)) {
            assertEquals("旧人设", store.snapshot(-1, null).getString("value"));
            assertEquals(8, store.snapshot(7, text).getInt("revision"));
            try {
                store.snapshot(7, "stale");
                fail("Stale write succeeded");
            } catch (IllegalStateException expected) { }
            assertEquals(text, store.snapshot(-1, null).getString("value"));
        }
        try (AssistantSqlStore store = new AssistantSqlStore(context)) {
            assertEquals(text, store.snapshot(-1, null).getString("value"));
            assertEquals(8, store.snapshot(-1, null).getInt("revision"));
        }
    }

    @Test public void corruptDatabaseSurvivesRepeatedOpensAndCanBeRepaired() throws Exception {
        byte[] invalid = new byte[8192];
        java.util.Arrays.fill(invalid, (byte) 65);
        try (FileOutputStream out = new FileOutputStream(file)) { out.write(invalid); }
        try (AssistantSqlStore store = new AssistantSqlStore(context)) {
            for (int i = 0; i < 2; i++) {
                try {
                    store.snapshot(-1, null);
                    fail("Corruption looked like an empty library");
                } catch (android.database.sqlite.SQLiteException expected) { }
                assertTrue(file.isFile());
                assertEquals(invalid.length, file.length());
                try (java.io.DataInputStream input = new java.io.DataInputStream(new java.io.FileInputStream(file))) {
                    byte[] actual = new byte[invalid.length];
                    input.readFully(actual);
                    assertArrayEquals(invalid, actual);
                }
            }
            // Only the test explicitly replaces its own synthetic damaged file.
            assertTrue(file.delete());
            assertEquals(0, store.snapshot(-1, null).getInt("revision"));
            assertEquals(1, store.snapshot(0, "restored").getInt("revision"));
        }
    }

    @Test public void brokenChunksAreNeverReplacedByAnEmptySnapshot() {
        try (AssistantSqlStore store = new AssistantSqlStore(context)) { store.snapshot(0, "first"); }
        try (SQLiteDatabase fixture = SQLiteDatabase.openOrCreateDatabase(file, null)) {
            fixture.execSQL("UPDATE library_v1 SET part = 1");
        }
        try (AssistantSqlStore store = new AssistantSqlStore(context)) {
            try {
                store.snapshot(1, "second");
                fail("Unexpected write");
            } catch (SQLiteDatabaseCorruptException expected) { }
        }
    }
}

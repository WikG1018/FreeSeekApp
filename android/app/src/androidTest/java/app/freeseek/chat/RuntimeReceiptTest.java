package app.freeseek.chat;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.net.Uri;
import android.os.SystemClock;

import androidx.test.platform.app.InstrumentationRegistry;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.util.zip.ZipOutputStream;
import org.json.JSONObject;
import org.junit.Test;

/** Full companion check, separate from the lightweight link-only CI fixture.
 * On an isolated emulator install both debug APKs, then use -e fullRuntime true. */
public class RuntimeReceiptTest {
    @Test public void skippedAndExecutedTestsRemainDistinct() throws Exception {
        assumeTrue("true".equals(InstrumentationRegistry.getArguments().getString("fullRuntime")));
        runSuite("python", "test_skipped.py", "import unittest\nclass TestWork(unittest.TestCase):\n" +
            "    @unittest.skip('fixture')\n    def test_skipped(self): self.fail()\n", 0);
        runSuite("node", "work.test.js", "const test=require('node:test');\n" +
            "test('works',()=>{});\ntest.skip('not run',()=>{});\n", 1);
    }

    private static void entry(ZipOutputStream out, String name, String text) throws Exception {
        out.putNextEntry(new ZipEntry(name));
        out.write(text.getBytes(StandardCharsets.UTF_8));
        out.closeEntry();
    }

    private static void runSuite(String language, String file, String source, int passed) throws Exception {
        var resolver = InstrumentationRegistry.getInstrumentation().getTargetContext().getContentResolver();
        String id = "receipt-" + UUID.randomUUID();
        var uri = Uri.parse("content://app.freeseek.runtime.jobs/" + id);
        try (var client = resolver.acquireUnstableContentProviderClient(uri)) {
            assertNotNull(client);
            try {
                try (var zip = new ZipOutputStream(resolver.openOutputStream(Uri.withAppendedPath(uri, "input"), "w"))) {
                    entry(zip, "request.json", new JSONObject().put("operation", language)
                        .put("entry", file).put("tests", true).toString());
                    entry(zip, "project/" + file, source);
                }
                var result = client.call("submit", id, null);
                long end = SystemClock.elapsedRealtime() + 240000;
                while (SystemClock.elapsedRealtime() < end &&
                    java.util.Arrays.asList("starting", "running", "preparing").contains(result.getString("state"))) {
                    Thread.sleep(500);
                    result = client.call("status", id, null);
                }
                assertEquals(language, "done", result.getString("state"));
                try (var zip = new ZipInputStream(resolver.openInputStream(Uri.withAppendedPath(uri, "output")))) {
                    assertEquals("result.json", zip.getNextEntry().getName());
                    var out = new ByteArrayOutputStream();
                    byte[] buffer = new byte[1024];
                    int n;
                    while ((n = zip.read(buffer)) > 0) {
                        assertTrue(out.size() + n <= 64000);
                        out.write(buffer, 0, n);
                    }
                    var receipt = new JSONObject(out.toString("UTF-8"));
                    assertEquals(receipt.toString(), 0, receipt.getInt("exitCode"));
                    assertEquals(passed, receipt.getInt("assertions"));
                    var counts = receipt.getJSONObject("testCounts");
                    assertEquals(passed, counts.getInt("passed"));
                    assertEquals(1, counts.getInt("skipped"));
                    assertEquals(0, counts.getInt("failed"));
                }
            } finally {
                client.call("cancel", id, null);
                client.call("ack", id, null);
            }
        }
    }
}

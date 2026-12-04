package app.freeseek.chat;

import static org.junit.Assert.*;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class UpdateDownloadTest {
    private static final String SHA256 = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    private static HttpURLConnection response(int status, long length, String range, String body) throws Exception {
        return new HttpURLConnection(new URL("https://fixture.invalid/freeseek.apk")) {
            @Override public void connect() { }
            @Override public void disconnect() { }
            @Override public boolean usingProxy() { return false; }
            @Override public int getResponseCode() { return status; }
            @Override public long getContentLengthLong() { return length; }
            @Override public String getContentType() { return "application/vnd.android.package-archive"; }
            @Override public String getHeaderField(String name) { return "Content-Range".equals(name) ? range : null; }
            @Override public InputStream getInputStream() {
                return new ByteArrayInputStream(body.getBytes(StandardCharsets.US_ASCII));
            }
        };
    }

    @Test public void interruptedBytesAreResumedAndOnlyTheMatchingDigestSurvives() throws Exception {
        File partial = File.createTempFile("update-instrumentation-", ".part",
            InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir());
        try {
            assertThrows(IOException.class, () -> UpdatePlugin.writePackageResponse(
                response(200, 3, null, "ab"), partial, 0, 3, false, () -> false, bytes -> { }));
            assertEquals(2, partial.length());
            assertTrue(UpdatePlugin.writePackageResponse(response(200, 3, null, "abc"),
                partial, 2, 3, false, () -> false, bytes -> { }).getBool("restartRequired"));
            assertEquals(2, partial.length());
            assertThrows(IOException.class, () -> UpdatePlugin.writePackageResponse(
                response(206, 1, "bytes 1-1/3", "b"), partial, 2, 3, false, () -> false, bytes -> { }));
            assertEquals(2, partial.length());
            assertNull(UpdatePlugin.writePackageResponse(response(206, 1, "bytes 2-2/3", "c"),
                partial, 2, 3, false, () -> false, bytes -> { }));
            UpdatePlugin.verifyPartialPackage(partial, file -> UpdatePlugin.verifyPackageBytes(file, 3, SHA256));
            assertEquals(3, partial.length());

            UpdatePlugin.writePackageResponse(response(200, 3, null, "abx"),
                partial, 0, 3, false, () -> false, bytes -> { });
            assertThrows(IllegalStateException.class, () -> UpdatePlugin.verifyPartialPackage(
                partial, file -> UpdatePlugin.verifyPackageBytes(file, 3, SHA256)));
            assertFalse(partial.exists());
        } finally {
            partial.delete();
        }
    }
}

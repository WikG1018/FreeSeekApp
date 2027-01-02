package app.freeseek.chat;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLStreamHandler;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.List;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class UpdateRangeTest {
    @Rule public final TemporaryFolder files = new TemporaryFolder();

    private static final class MetadataFixture extends URLStreamHandler {
        final List<String> requested = new ArrayList<>();
        final List<Integer> timeouts = new ArrayList<>();
        String location = "/release.json";
        long elapsed;
        int closed;

        URL initial() throws IOException {
            return new URL(null, "https://github.com/releases/latest", this);
        }

        @Override protected HttpURLConnection openConnection(URL url) {
            requested.add(url.getPath());
            return new HttpURLConnection(url) {
                @Override public void connect() {}
                @Override public boolean usingProxy() { return false; }
                @Override public void disconnect() { closed++; }
                @Override public int getResponseCode() {
                    assertFalse(getInstanceFollowRedirects());
                    assertFalse(getUseCaches());
                    timeouts.add(getConnectTimeout());
                    elapsed += 1500;
                    return url.getPath().equals("/release.json") ? 200 : 302;
                }
                @Override public String getHeaderField(String name) {
                    return name.equals("Location") ? location : null;
                }
            };
        }
    }

    @Test public void metadataIncludesQueueTimeAndRedirectsInOneDeadline() throws Exception {
        var fixture = new MetadataFixture();
        fixture.elapsed = 500;
        var reply = UpdatePlugin.openMetadata(fixture.initial(), 8000, () -> fixture.elapsed);
        try (reply) {
            assertEquals(200, reply.status());
            assertEquals(List.of("/releases/latest", "/release.json"), fixture.requested);
            assertEquals(List.of(7500, 6000), fixture.timeouts);
            assertEquals(1, fixture.closed);
            assertFalse(reply.deadline().isCancelled());
        }
        assertTrue(reply.deadline().isCancelled());
        assertEquals(2, fixture.closed);
    }

    @Test public void metadataStopsBeforeAnotherHopWhenExpiredOrNotTrusted() throws Exception {
        var fixture = new MetadataFixture();
        assertThrows(SocketTimeoutException.class, () -> UpdatePlugin.openMetadata(
            fixture.initial(), 1000, () -> fixture.elapsed));
        assertEquals(1, fixture.closed);
        assertThrows(SocketTimeoutException.class, () -> UpdatePlugin.openMetadata(
            fixture.initial(), 1000, () -> fixture.elapsed));
        assertEquals(1, fixture.requested.size());
        fixture.location = "https://other.example/update.json";
        assertThrows(IOException.class, () -> UpdatePlugin.openMetadata(
            fixture.initial(), 8000, () -> fixture.elapsed));
        assertEquals(2, fixture.requested.size());
        assertEquals(2, fixture.closed);
    }

    @Test public void checksTheCompleteResumedPackageDigest() throws Exception {
        File partial = files.newFile("app.part");
        String digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        Files.write(partial.toPath(), new byte[] { 'a', 'b' });
        assertThrows(IllegalStateException.class, () -> UpdatePlugin.verifyPackageBytes(partial, 3, digest));
        Files.write(partial.toPath(), new byte[] { 'c' }, java.nio.file.StandardOpenOption.APPEND);
        UpdatePlugin.verifyPackageBytes(partial, 3, digest);
        Files.write(partial.toPath(), new byte[] { 'a', 'b', 'x' });
        assertThrows(IllegalStateException.class, () -> UpdatePlugin.verifyPackageBytes(partial, 3, digest));
    }
    @Test public void acceptsOnlyTheRemainingBytesOfThePublishedPackage() {
        assertTrue(UpdatePlugin.validRange("bytes 400-999/1000", 600, 400, 999, 1000));
        assertTrue(UpdatePlugin.validRange("bytes 400-999/1000", -1, 400, 999, 1000));
        assertFalse(UpdatePlugin.validRange("bytes 399-999/1000", 601, 400, 999, 1000));
        assertFalse(UpdatePlugin.validRange("bytes 400-999/1001", 600, 400, 999, 1000));
        assertFalse(UpdatePlugin.validRange("bytes 400-999/1000", 599, 400, 999, 1000));
        assertFalse(UpdatePlugin.validRange("bytes 400-899/1000", 500, 400, 999, 1000));
        assertFalse(UpdatePlugin.validRange(null, 600, 400, 999, 1000));
    }

    @Test public void acceptsABoundedSampleOrAResponseThatContinuesToTheEnd() {
        assertTrue(UpdatePlugin.validRange("bytes 400-499/1000", 100, 400, 499, 1000));
        assertTrue(UpdatePlugin.validRange("bytes 400-999/1000", 600, 400, 499, 1000));
        assertFalse(UpdatePlugin.validRange("bytes 400-398/1000", -1, 400, 499, 1000));
    }

    @Test public void allowsOnlyTrustedHttpsHostsForUpdateRedirects() throws Exception {
        java.net.URL initial = new java.net.URL("https://gh-proxy.com/https://github.com/WikG1018/FreeSeekApp/releases/latest/download/update.json");
        assertTrue(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("https://gh-proxy.com/other")));
        assertTrue(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("https://github.com/WikG1018/FreeSeekApp/releases/download/v3.5.6/update.json")));
        assertTrue(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("https://api.github.com/repos/WikG1018/FreeSeekApp/releases/latest")));
        assertTrue(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("https://objects.githubusercontent.com/release")));
        assertFalse(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("https://evil.example/update.json")));
        assertFalse(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("http://github.com/update.json")));
        assertFalse(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("https://github.com:8443/update.json")));
        assertFalse(UpdatePlugin.allowedAssetRedirect(initial, new java.net.URL("https://user@github.com/update.json")));
    }
}

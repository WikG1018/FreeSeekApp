package app.freeseek.chat;

import static org.junit.Assert.*;

import java.io.DataOutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.junit.Test;

public class SyncTransportTest {
    @Test public void directConnectionHintIsOnlyForCloudNetworkFailuresWithAConfiguredProxy() {
        for (String code : new String[]{"SYNC_TIMEOUT", "SYNC_NETWORK"}) {
            assertEquals("SYNC_DIRECT_PROXY", SyncTransportPlugin.directFailure(code, true, true));
            assertEquals(code, SyncTransportPlugin.directFailure(code, true, false));
            assertEquals(code, SyncTransportPlugin.directFailure(code, false, true));
        }
        for (String code : new String[]{"SYNC_AUTH", "SYNC_PASSWORD", "SYNC_PROTOCOL", "SYNC_CLOSED", "SYNC_PERMISSION"}) {
            assertEquals(code, SyncTransportPlugin.directFailure(code, true, true));
        }
    }

    private static final String ROOT = "https://storage.example.test:8443/dav/user/";
    private static final String NAME = "0123456789abcdef0123456789abcdef.fs";
    private static final String BLOCK = "data/" + NAME.substring(0, 32) + NAME;
    private static final InetAddress LOOP = InetAddress.getLoopbackAddress();

    private static List<Request> plan(String method, String name, String condition, String body) throws Exception {
        return SyncDav.plan(ROOT, "test-account", "test-password", method, name, condition, body);
    }

    @Test public void fixedDirectoryAndConditionalWrites() throws Exception {
        List<Request> folders = plan("MKCOL", null, null, null);
        assertEquals(3, folders.size());
        assertEquals(ROOT + "FreeSeekSync/", folders.get(0).url().toString());
        assertEquals(ROOT + "FreeSeekSync/v1/", folders.get(1).url().toString());
        assertEquals(ROOT + "FreeSeekSync/v1/data/", folders.get(2).url().toString());
        assertEquals("1", plan("PROPFIND", null, null, null).get(0).header("Depth"));
        Request write = plan("PUT", NAME, "\"v1\"", "encrypted").get(0);
        assertEquals("\"v1\"", write.header("If-Match"));
        Request create = plan("PUT", BLOCK, "*", "x").get(0);
        assertEquals("*", create.header("If-None-Match"));
        assertEquals(ROOT + "FreeSeekSync/v1/" + BLOCK, create.url().toString());
        assertEquals("192.168.0.2", SyncDav.plan("https://192.168.0.2:9999/同步", "u", "p",
            "GET", NAME, null, null).get(0).url().host());
    }

    @Test public void rejectBadHostsNamesMethodsAndBodiesBeforeIO() {
        for (String base : new String[]{"http://storage.test", "https://user@storage.test",
            "https://storage.test/?query", "https://storage.test/#fragment", "https:///storage.test",
            "https://storage.test/%2f", "https://storage.test:0"}) {
            assertThrows(SyncFailure.class, () -> SyncDav.plan(base, "u", "p", "GET", NAME, null, null));
        }
        for (String path : new String[]{"../" + NAME, "/" + NAME, NAME.toUpperCase(), NAME + "#a",
            "data/" + NAME, NAME + "\n", "data/%2e%2e/" + NAME}) {
            assertThrows(SyncFailure.class, () -> plan("GET", path, null, null));
        }
        assertThrows(SyncFailure.class, () -> plan("DELETE", NAME, null, null));
        assertThrows(SyncFailure.class, () -> plan("PROPFIND", NAME, null, null));
        assertThrows(SyncFailure.class, () -> plan("PUT", NAME, "W/\"weak\"", "a"));
        assertThrows(SyncFailure.class, () -> plan("PUT", NAME, "\"tag\"\r\nX-Fake: 1", "a"));
        assertThrows(SyncFailure.class, () -> plan("PUT", NAME, null, "明文"));
        assertEquals("SYNC_TOO_LARGE", assertThrows(SyncFailure.class,
            () -> plan("PUT", NAME, null, "x".repeat(SyncDav.LIMIT + 1))).code);
    }

    @Test public void boundedResponsesAndNoErrorBodyDisclosure() throws Exception {
        List<Request> seen = new ArrayList<>();
        OkHttpClient mock = new OkHttpClient.Builder().addInterceptor(chain -> {
            Request request = chain.request();
            int index = seen.size();
            seen.add(request);
            int status = new int[]{405, 201, 204, 207, 404, 302, 200, 200, 200}[index];
            byte[] bytes = switch (index) {
                case 3 -> "<根/>".getBytes(StandardCharsets.UTF_8);
                case 6 -> "opaque".getBytes(StandardCharsets.UTF_8);
                case 7 -> new byte[SyncDav.LIMIT + 1];
                case 8 -> new byte[]{(byte) 255};
                default -> "error page".getBytes(StandardCharsets.UTF_8);
            };
            return new Response.Builder().code(status).message("test").protocol(Protocol.HTTP_1_1)
                .header("ETag", "\"strong\"").request(request).body(ResponseBody.create(bytes, null)).build();
        }).build();
        try (SyncDav dav = new SyncDav()) {
            assertEquals(200, dav.execute(mock, plan("MKCOL", null, null, null)).status);
            assertEquals("<根/>", dav.execute(mock, plan("PROPFIND", null, null, null)).data);
            List<Request> get = plan("GET", NAME, null, null);
            assertNull(dav.execute(mock, get).data);
            assertNull(dav.execute(mock, get).data);
            SyncDav.Result ok = dav.execute(mock, get);
            assertEquals("opaque", ok.data);
            assertEquals("\"strong\"", ok.etag);
            assertEquals("SYNC_TOO_LARGE", assertThrows(SyncFailure.class, () -> dav.execute(mock, get)).code);
            assertEquals("SYNC_PROTOCOL", assertThrows(SyncFailure.class, () -> dav.execute(mock, get)).code);
            assertEquals(9, seen.size());
        }
    }

    @Test public void localAddressesAreLiteralAndPrivate() throws Exception {
        for (String bad : new String[]{"localhost", "0.0.0.0", "127.0.0.1", "::1", "172.32.0.1",
            "10.01.02.03", "10.0.0.256", "192.169.1.1", "192.168.1.1.", "10.0.0."}) {
            assertThrows(SyncFailure.class, () -> SyncLan.address(bad));
        }
        for (String good : new String[]{"10.0.0.1", "172.16.0.1", "172.31.0.1", "192.168.1.1"}) {
            assertEquals(good, SyncLan.address(good).getHostAddress());
        }
    }

    @Test(timeout = 8000) public void bothSidesTransferConsecutiveFrames() throws Exception {
        try (SyncLan host = new SyncLan(); SyncLan client = new SyncLan()) {
            int port = host.listen(LOOP);
            client.connect(LOOP, LOOP, port);
            host.accept();
            FutureTask<String> received = new FutureTask<>(host::receive);
            new Thread(received).start();
            String payload = "a".repeat(SyncLan.LIMIT);
            client.send(payload);
            client.send("第二包");
            assertEquals(payload, received.get(5, TimeUnit.SECONDS));
            assertEquals("第二包", host.receive());
            host.send("{\"ok\":true}");
            assertEquals("{\"ok\":true}", client.receive());
            assertEquals("SYNC_TOO_LARGE", assertThrows(SyncFailure.class, () -> host.send(payload + "a")).code);
        }
    }

    @Test(timeout = 5000) public void boundedWireFormatAndCancellation() throws Exception {
        for (int value : new int[]{0, -1, 524289}) {
            try (SyncLan host = new SyncLan(); Socket socket = new Socket(LOOP, host.listen(LOOP))) {
                host.accept();
                new DataOutputStream(socket.getOutputStream()).writeInt(value);
                assertEquals(value == 0 ? "SYNC_PROTOCOL" : "SYNC_TOO_LARGE",
                    assertThrows(SyncFailure.class, host::receive).code);
            }
        }
        SyncLan waiting = new SyncLan();
        waiting.listen(LOOP);
        CountDownLatch started = new CountDownLatch(1);
        FutureTask<Boolean> cancelled = new FutureTask<>(() -> {
            started.countDown();
            try { waiting.accept(); return false; } catch (java.io.IOException expected) { return true; }
        });
        new Thread(cancelled).start();
        assertTrue(started.await(2, TimeUnit.SECONDS));
        waiting.close();
        assertTrue(cancelled.get(2, TimeUnit.SECONDS));
    }
}

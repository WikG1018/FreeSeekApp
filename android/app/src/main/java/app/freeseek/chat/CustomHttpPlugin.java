package app.freeseek.chat;

import android.os.Build;
import android.os.SystemClock;
import android.util.Base64;
import com.getcapacitor.*;
import com.getcapacitor.annotation.*;
import java.net.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

/** 用户自行配置的 API。流式传输避免 CORS 限制；不记录 URL、请求头或正文。 */
@CapacitorPlugin(name = "CustomHttp", permissions = {
    @Permission(alias = "localNetwork", strings = { "android.permission.ACCESS_LOCAL_NETWORK" })
})
public class CustomHttpPlugin extends Plugin {
    private static final long RESPONSE_LIMIT = 64L * 1024 * 1024;
    private static final int STREAM_IDLE_MS = 120_000;
    private static final int LONG_RESPONSE_IDLE_MS = 300_000;
    private final ExecutorService io = Executors.newFixedThreadPool(4);
    private final ConcurrentHashMap<String, Transfer> transfers = new ConcurrentHashMap<>();
    private final Map<String, HttpRequestBuffer> pendingBodies = new HashMap<>();
    private final android.os.Handler expiry = new android.os.Handler(android.os.Looper.getMainLooper());
    private boolean destroyed;
    private static class Transfer {
        volatile boolean cancelled;
        volatile HttpURLConnection connection;
        volatile long receivedAt;
        final HttpResponseBuffer buffer;
        final String requestId;
        HttpRequestBuffer request;
        boolean reportedDelayedRead;

        Transfer(File cache, String requestId) {
            this.buffer = new HttpResponseBuffer(cache);
            this.requestId = requestId;
        }

        void finish(String code) {
            receivedAt = SystemClock.elapsedRealtime();
            buffer.finish(code);
        }

        void cancel() {
            cancelled = true;
            if (request != null) request.close();
            buffer.cancel();
            HttpURLConnection active = connection;
            if (active != null) new Thread(active::disconnect, "freeseek-api-cancel").start();
        }
    }
    private boolean localAddress(URL url) throws Exception {
        for (InetAddress address : InetAddress.getAllByName(url.getHost())) {
            byte[] bytes = address.getAddress();
            if (address.isAnyLocalAddress() || address.isLoopbackAddress() || address.isLinkLocalAddress() || address.isSiteLocalAddress() ||
                (bytes.length == 16 && (bytes[0] & 0xfe) == 0xfc)) return true;
        }
        return false;
    }
    private synchronized HttpRequestBuffer takeBody(String id) {
        HttpRequestBuffer body = pendingBodies.remove(id);
        if (body != null) expiry.removeCallbacksAndMessages(body);
        return body;
    }

    private synchronized void discardBody(String id) {
        HttpRequestBuffer body = takeBody(id);
        if (body != null) body.close();
    }

    /** Capacitor parses each invocation as a JSON string on the UI thread. A large
     * inline request can exhaust the heap before start() is even called. */
    @PluginMethod public synchronized void appendRequest(PluginCall call) {
        String id = call.getString("id", "");
        int index = call.getInt("index", -1);
        HttpRequestBuffer body = pendingBodies.get(id);
        try {
            if (destroyed || !id.matches("[A-Za-z0-9-]{1,100}") || transfers.containsKey(id)) {
                throw new IOException("Invalid request");
            }
            if (body == null) {
                if (index != 0 || pendingBodies.size() >= 8) throw new IOException("Invalid request part");
                body = new HttpRequestBuffer(getContext().getCacheDir());
                pendingBodies.put(id, body);
                HttpRequestBuffer expected = body;
                expiry.postAtTime(() -> {
                    synchronized (CustomHttpPlugin.this) {
                        if (pendingBodies.get(id) == expected) discardBody(id);
                    }
                }, body, SystemClock.uptimeMillis() + STREAM_IDLE_MS);
            }
            body.append(index, call.getString("part", ""));
            call.resolve();
        } catch (IOException error) {
            discardBody(id);
            call.reject("Request buffer unavailable", "REQUEST_BUFFER_ERROR");
        }
    }

    @PluginMethod public synchronized void start(PluginCall call) {
        String id = call.getString("id", "");
        String correlation = call.getString("requestId", "");
        String requestId = correlation.matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
            ? correlation : null;
        Transfer transfer = new Transfer(getContext().getCacheDir(), requestId);
        if (destroyed || !id.matches("[A-Za-z0-9-]{1,100}") || transfers.size() >= 8 || transfers.putIfAbsent(id, transfer) != null) {
            discardBody(id);
            call.reject("Invalid or busy request", "INVALID_REQUEST"); return;
        }
        transfer.request = takeBody(id);
        io.execute(() -> {
            boolean started = false;
            long received = 0;
            long lastByteAt = 0;
            String stage = "headers";
            int readTimeoutMs = Boolean.TRUE.equals(call.getBoolean("waitForJson", false))
                || Boolean.TRUE.equals(call.getBoolean("extendedStreamIdle", false))
                ? LONG_RESPONSE_IDLE_MS : STREAM_IDLE_MS;
            try {
                URL url = new URL(call.getString("url", ""));
                if ((!url.getProtocol().equals("https") && !url.getProtocol().equals("http")) || url.getUserInfo() != null || url.getRef() != null) {
                    throw new IllegalArgumentException("Invalid API address");
                }
                if (Build.VERSION.SDK_INT >= 37 && localAddress(url) && getPermissionState("localNetwork") != PermissionState.GRANTED) {
                    DiagnosticsLog.warn(getContext(), "api", "local-network.permission-required",
                        new JSObject().put("requestId", requestId));
                    call.reject("Local network permission required", "LOCAL_NETWORK_PERMISSION"); return;
                }
                String method = call.getString("method", "GET");
                if (!method.equals("GET") && !method.equals("POST")) throw new IllegalArgumentException("Invalid method");
                int stagedBytes = call.getInt("stagedBytes", 0);
                int chunks = call.getInt("chunks", 0);
                HttpRequestBuffer staged = transfer.request;
                byte[] body = call.getString("body", "").getBytes(StandardCharsets.UTF_8);
                if (staged != null || stagedBytes != 0 || chunks != 0) {
                    stage = "request-buffer";
                    if (staged == null || body.length != 0 || !method.equals("POST")) {
                        throw new IOException("Invalid request buffer");
                    }
                    staged.rewind(stagedBytes, chunks);
                    stage = "headers";
                }
                if (body.length > HttpRequestBuffer.LIMIT) throw new IllegalArgumentException("Request too large");
                if (transfer.cancelled) throw new InterruptedIOException();
                HttpURLConnection connection = (HttpURLConnection) url.openConnection();
                transfer.connection = connection;
                connection.setRequestMethod(method); connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(20000);
                connection.setReadTimeout(readTimeoutMs);
                connection.setUseCaches(false); connection.setRequestProperty("Accept-Encoding", "identity");
                JSObject headers = call.getObject("headers", new JSObject());
                for (Iterator<String> keys = headers.keys(); keys.hasNext();) {
                    String name = keys.next(), value = headers.getString(name);
                    if (!name.matches("[!#$%&'*+.^_`|~0-9A-Za-z-]+") || value == null || value.contains("\r") || value.contains("\n") ||
                        Arrays.asList("host", "content-length", "connection", "transfer-encoding", "cookie", "origin").contains(name.toLowerCase(Locale.ROOT))) {
                        throw new IllegalArgumentException("Invalid header");
                    }
                    connection.setRequestProperty(name, value);
                }
                if (method.equals("POST")) {
                    connection.setDoOutput(true);
                    connection.setFixedLengthStreamingMode(staged != null ? stagedBytes : body.length);
                    try (OutputStream out = connection.getOutputStream()) {
                        if (staged != null) {
                            byte[] block = new byte[16384];
                            int length;
                            while ((length = staged.read(block)) != -1) {
                                if (transfer.cancelled) throw new InterruptedIOException();
                                out.write(block, 0, length);
                            }
                            staged.close();
                        } else {
                            for (int offset = 0; offset < body.length; offset += 16384) {
                                if (transfer.cancelled) throw new InterruptedIOException();
                                out.write(body, offset, Math.min(16384, body.length - offset));
                            }
                        }
                    }
                }
                int status = connection.getResponseCode();
                if (transfer.cancelled) throw new InterruptedIOException();
                JSObject result = new JSObject(); result.put("status", status);
                result.put("contentType", connection.getContentType() == null ? "" : connection.getContentType());
                String mcp = connection.getHeaderField("Mcp-Session-Id");
                if (mcp != null && mcp.matches("[!-~]{1,256}")) result.put("mcpSessionId", mcp);
                String retryAfter = connection.getHeaderField("Retry-After");
                if (retryAfter != null && retryAfter.matches("[ -~]{1,96}")) result.put("retryAfter", retryAfter);
                String upstreamId = connection.getHeaderField("x-request-id");
                if (upstreamId == null) upstreamId = connection.getHeaderField("request-id");
                if (upstreamId != null && upstreamId.matches("[!-~]{1,256}")) result.put("requestId", upstreamId);
                String dsRequestId = connection.getHeaderField("x-ds-request-id");
                if (dsRequestId != null && dsRequestId.matches("[!-~]{1,256}")) result.put("dsRequestId", dsRequestId);
                call.resolve(result); started = true;
                JSObject meta = new JSObject().put("status", status).put("method", method)
                    .put("bodyBytes", staged != null ? stagedBytes : body.length).put("chunks", chunks)
                    .put("requestId", requestId).put("readTimeoutMs", readTimeoutMs);
                DiagnosticsLog.record(getContext(), "api", "custom.response", meta);
                stage = "response-body";
                InputStream input = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
                String encoding = connection.getContentEncoding();
                if (input != null && "gzip".equalsIgnoreCase(encoding)) input = new java.util.zip.GZIPInputStream(input);
                else if (input != null && "deflate".equalsIgnoreCase(encoding)) input = new java.util.zip.InflaterInputStream(input);
                if (input != null) try (InputStream in = input) {
                    byte[] buffer = new byte[HttpResponseBuffer.CHUNK_BYTES];
                    while (!transfer.cancelled) {
                        stage = "response-body";
                        int count = in.read(buffer);
                        if (count == -1) break;
                        if (count == 0 || transfer.cancelled) continue;
                        lastByteAt = SystemClock.elapsedRealtime();
                        received += count;
                        if (received > RESPONSE_LIMIT) {
                            stage = "response-limit";
                            throw new IOException("Response too large");
                        }
                        stage = "buffer-write";
                        transfer.buffer.write(buffer, count);
                    }
                }
                if (!transfer.cancelled) {
                    DiagnosticsLog.record(getContext(), "api", "custom.body-completed",
                        new JSObject().put("requestId", requestId).put("receivedBytes", received)
                            .put("pendingBytes", transfer.buffer.pendingBytes()).put("spooledBytes", transfer.buffer.spooledBytes())
                            .put("appVisible", TaskNotifications.appVisible));
                    transfer.finish(null);
                }
            } catch (Exception error) {
                String code = transfer.cancelled ? "CANCELLED"
                    : error instanceof SocketTimeoutException ? "TIMEOUT"
                    : "request-buffer".equals(stage) ? "REQUEST_BUFFER_ERROR"
                    : "buffer-write".equals(stage) ? "BUFFER_ERROR"
                    : "response-limit".equals(stage) ? "RESPONSE_TOO_LARGE" : "NETWORK_ERROR";
                JSObject meta = new JSObject().put("requestId", requestId)
                    .put("stage", stage).put("receivedBytes", received).put("code", code)
                    .put("readTimeoutMs", readTimeoutMs)
                    .put("exception", error.getClass().getName()).put("appVisible", TaskNotifications.appVisible)
                    .put("pendingBytes", transfer.buffer.pendingBytes()).put("spooledBytes", transfer.buffer.spooledBytes());
                if (lastByteAt != 0) meta.put("lastByteAgeMs", SystemClock.elapsedRealtime() - lastByteAt);
                if (transfer.cancelled) {
                    DiagnosticsLog.record(getContext(), "api", "custom.cancelled", meta);
                } else {
                    try { meta.put("network", DiagnosticDevice.network(getContext())); }
                    catch (RuntimeException unavailable) { meta.put("networkState", "unavailable"); }
                    DiagnosticsLog.warn(getContext(), "api", "custom.failed", meta);
                }
                if (started) transfer.finish(code); else call.reject(code, code);
            } finally {
                if (transfer.request != null) transfer.request.close();
                if (!started || transfer.cancelled) transfers.remove(id, transfer);
                if (transfer.connection != null) transfer.connection.disconnect();
                transfer.connection = null;
            }
        });
    }
    @PluginMethod public void read(PluginCall call) {
        String id = call.getString("id", "");
        Transfer transfer = transfers.get(id);
        if (transfer == null) {
            call.reject("Response is no longer available", "CANCELLED");
            return;
        }
        try {
            boolean accepted = transfer.buffer.read((bytes, count, code) -> {
                if (bytes != null) {
                    long receivedAt = transfer.receivedAt;
                    long delay = SystemClock.elapsedRealtime() - receivedAt;
                    if (receivedAt != 0 && delay >= 1000 && !transfer.reportedDelayedRead) {
                        transfer.reportedDelayedRead = true;
                        DiagnosticsLog.record(getContext(), "api", "custom.buffer-read-resumed", new JSObject()
                            .put("requestId", transfer.requestId).put("elapsedMs", delay)
                            .put("pendingBytes", transfer.buffer.pendingBytes() + count)
                            .put("appVisible", TaskNotifications.appVisible));
                    }
                    call.resolve(new JSObject().put("data", Base64.encodeToString(bytes, 0, count, Base64.NO_WRAP)));
                } else {
                    transfers.remove(id, transfer);
                    if (code == null) call.resolve(new JSObject().put("done", true));
                    else call.reject(code, code);
                }
            });
            if (!accepted) call.reject("Response read is already pending", "INVALID_REQUEST");
        } catch (IOException error) {
            DiagnosticsLog.warn(getContext(), "api", "custom.failed", new JSObject()
                .put("requestId", transfer.requestId).put("stage", "buffer-read").put("code", "BUFFER_ERROR")
                .put("exception", error.getClass().getName()).put("appVisible", TaskNotifications.appVisible));
            transfers.remove(id, transfer);
            transfer.cancel();
            call.reject("BUFFER_ERROR", "BUFFER_ERROR");
        }
    }
    @PluginMethod public void cancel(PluginCall call) {
        discardBody(call.getString("id", ""));
        Transfer transfer = transfers.remove(call.getString("id", ""));
        if (transfer != null) transfer.cancel();
        call.resolve();
    }
    @PluginMethod public void requestLocalNetwork(PluginCall call) {
        if (Build.VERSION.SDK_INT < 37 || getPermissionState("localNetwork") == PermissionState.GRANTED) { permissionResult(call); return; }
        requestPermissionForAlias("localNetwork", call, "permissionResult");
    }
    @PermissionCallback private void permissionResult(PluginCall call) {
        JSObject result = new JSObject();
        result.put("granted", Build.VERSION.SDK_INT < 37 || getPermissionState("localNetwork") == PermissionState.GRANTED);
        DiagnosticsLog.record(getContext(), "api", "local-network.permission-result", result);
        call.resolve(result);
    }
    @Override protected synchronized void handleOnDestroy() {
        destroyed = true;
        expiry.removeCallbacksAndMessages(null);
        for (HttpRequestBuffer body : pendingBodies.values()) body.close();
        pendingBodies.clear();
        for (Transfer transfer : transfers.values()) transfer.cancel();
        transfers.clear();
        io.shutdownNow();
    }
}

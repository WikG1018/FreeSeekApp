package app.freeseek.chat;

import java.io.Closeable;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import okhttp3.Call;
import okhttp3.Credentials;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/** Fixed-purpose WebDAV. The renderer cannot choose request headers, arbitrary paths or redirects. */
final class SyncDav implements Closeable {
    static final int LIMIT = 4 * 1024 * 1024;
    private static final Pattern BAD_URL = Pattern.compile("[\\x00-\\x1f\\x7f\\\\?#]|%(?:2f|5c|00)|^https://[^/]*@", Pattern.CASE_INSENSITIVE);
    private static final Pattern CONTROL = Pattern.compile("[\\x00-\\x1f\\x7f]");
    private static final Pattern NON_ASCII = Pattern.compile("[^\\x20-\\x7e\\t\\r\\n]");
    private static final Pattern TAG = Pattern.compile("\"[\\x21\\x23-\\x7e]{0,512}\"");
    private static final String PROPS = "<?xml version=\"1.0\" encoding=\"utf-8\"?>"
        + "<d:propfind xmlns:d=\"DAV:\"><d:prop><d:getetag/><d:getcontentlength/></d:prop></d:propfind>";
    private volatile Call pending;
    private volatile boolean cancelled;

    static final class Result {
        final int status;
        final String etag;
        final String data;

        Result(int status, String etag, String data) {
            this.status = status;
            this.etag = etag != null && TAG.matcher(etag).matches() ? etag : null;
            this.data = data;
        }
    }

    static List<Request> plan(String baseUrl, String username, String password, String method,
                              String name, String condition, String data) throws SyncFailure {
        if (baseUrl == null || baseUrl.length() > 2048 || !baseUrl.regionMatches(true, 0, "https://", 0, 8)
            || baseUrl.startsWith("/", 8) || !baseUrl.trim().equals(baseUrl) || BAD_URL.matcher(baseUrl).find()
            || username == null || username.isEmpty() || username.length() > 512 || username.indexOf(':') >= 0
            || CONTROL.matcher(username).find() || password == null || password.isEmpty() || password.length() > 8192
            || CONTROL.matcher(password).find()) throw new SyncFailure("SYNC_INVALID");
        HttpUrl root = HttpUrl.parse(baseUrl);
        if (root == null || !root.isHttps() || !root.username().isEmpty() || !root.password().isEmpty()
            || root.query() != null || root.fragment() != null) throw new SyncFailure("SYNC_INVALID");

        boolean file = "GET".equals(method) || "PUT".equals(method);
        if (!file && !"MKCOL".equals(method) && !"PROPFIND".equals(method)) throw new SyncFailure("SYNC_INVALID");
        if (file ? name == null || !name.matches("(?:[a-f0-9]{32}|data/[a-f0-9]{64})\\.fs") : name != null) {
            throw new SyncFailure("SYNC_INVALID");
        }
        Request.Builder builder = new Request.Builder()
            .header("Authorization", Credentials.basic(username, password, StandardCharsets.UTF_8))
            .header("Accept-Encoding", "identity")
            .header("Cache-Control", "no-store");
        RequestBody body = null;
        if ("PUT".equals(method)) {
            if (data == null || data.isEmpty()) throw new SyncFailure("SYNC_INVALID");
            if (data.length() > LIMIT) throw new SyncFailure("SYNC_TOO_LARGE");
            if (NON_ASCII.matcher(data).find()) throw new SyncFailure("SYNC_INVALID");
            if ("*".equals(condition)) builder.header("If-None-Match", "*");
            else if (condition != null) {
                if (!TAG.matcher(condition).matches()) throw new SyncFailure("SYNC_INVALID");
                builder.header("If-Match", condition);
            }
            body = RequestBody.create(data.getBytes(StandardCharsets.US_ASCII), MediaType.get("application/octet-stream"));
        } else {
            if (data != null || condition != null) throw new SyncFailure("SYNC_INVALID");
            if ("PROPFIND".equals(method)) {
                builder.header("Depth", "1");
                body = RequestBody.create(PROPS, MediaType.get("application/xml; charset=utf-8"));
            } else if ("MKCOL".equals(method)) {
                body = RequestBody.create(new byte[0], null);
            }
        }
        String base = root.toString().replaceFirst("/+$", "") + "/FreeSeekSync/";
        String[] paths = "MKCOL".equals(method) ? new String[]{"", "v1/", "v1/data/"}
            : new String[]{"v1/" + (file ? name : "")};
        List<Request> requests = new ArrayList<>(paths.length);
        for (String path : paths) requests.add(builder.url(base + path).method(method, body).build());
        return requests;
    }

    Result execute(OkHttpClient client, List<Request> requests) throws IOException {
        for (Request request : requests) {
            Call current = client.newCall(request);
            pending = current;
            if (cancelled) throw new SyncFailure("SYNC_CLOSED");
            try (Response response = current.execute()) {
                int status = response.code();
                if ("MKCOL".equals(request.method()) && (status == 200 || status == 201 || status == 204 || status == 405)) {
                    continue;
                }
                String data = null;
                if (response.isSuccessful() && ("GET".equals(request.method()) || "PROPFIND".equals(request.method()))) {
                    String encoding = response.header("Content-Encoding");
                    if (encoding != null && !"identity".equalsIgnoreCase(encoding)) throw new SyncFailure("SYNC_PROTOCOL");
                    ResponseBody body = response.body();
                    if (body == null) throw new SyncFailure("SYNC_PROTOCOL");
                    if (body.contentLength() > LIMIT || body.source().request(LIMIT + 1L)) throw new SyncFailure("SYNC_TOO_LARGE");
                    data = SyncFailure.text(body.source().readByteArray());
                }
                return new Result(status, response.header("ETag"), data);
            } finally {
                pending = null;
            }
        }
        return new Result(200, null, null);
    }

    @Override public void close() {
        cancelled = true;
        Call call = pending;
        if (call != null) call.cancel();
    }
}

package app.freeseek.chat;

import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.util.JsonReader;
import android.util.JsonToken;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.Reader;
import java.io.StringReader;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Project only billing inputs, leaving prompts, replies and attachment data off the bridge. */
final class ChatUsageReader {
    private static final int MAX_PAGE = 64 * 1024;
    private static final Set<String> FIELDS = new HashSet<>(Arrays.asList(
        "role", "model", "responseModel", "connection", "providerId", "requestedModel", "createdAt",
        "usage", "usageHistory", "source", "requestId", "input_tokens", "output_tokens",
        "cache_creation_input_tokens", "cache_read_input_tokens", "cache_counts", "hit", "input",
        "standalone_search_requests", "standalone_image_requests", "server_tool_use", "web_search_requests",
        "tool_search", "tool_fetch", "tool_image_search"));

    private ChatUsageReader() {}

    static JSObject page(SQLiteDatabase db, String store, JSONArray ids) throws JSONException {
        if ((!store.equals("sessions") && !store.equals("sessionsStaging")) ||
                ids == null || ids.length() > 32) throw new IllegalArgumentException("Invalid usage query");
        JSArray rows = new JSArray();
        int size = 0;
        int consumed = 0;
        for (; consumed < ids.length(); consumed++) {
            String id = ids.getString(consumed);
            String json;
            try {
                json = project(db, store, id);
            } catch (IOException | JSONException | IllegalStateException | NumberFormatException error) {
                // Fall back to the full reader for an unfamiliar record. Never infer zero usage.
                continue;
            }
            if (json == null || json.length() > MAX_PAGE) continue;
            if (size + json.length() > MAX_PAGE) break;
            rows.put(new JSObject().put("key", id).put("doc", json));
            size += json.length();
        }
        return new JSObject().put("rows", rows).put("count", consumed);
    }

    private static String project(SQLiteDatabase db, String store, String id) throws IOException, JSONException {
        String[] args = {store, id};
        try (Cursor row = db.rawQuery("SELECT doc,json_bytes,field,bytes FROM records WHERE s=? AND k=?", args)) {
            if (!row.moveToFirst()) return null;
            long jsonBytes = row.getLong(1);
            boolean packed = "payload".equals(row.getString(2));
            if (!packed && !row.getString(2).isEmpty()) return null;
            if (!packed && jsonBytes == 0) return read(new StringReader(row.getString(0)), id);
            try (Cursor pieces = db.rawQuery("SELECT n,b FROM pieces WHERE s=? AND k=? ORDER BY n", args)) {
                InputStream bytes = new Pieces(pieces, jsonBytes + row.getLong(3));
                if (packed && bytes.skip(jsonBytes) != jsonBytes) return null;
                return read(new InputStreamReader(bytes, StandardCharsets.UTF_8.newDecoder()), id);
            }
        }
    }

    private static String read(Reader reader, String id) throws IOException, JSONException {
        try (JsonReader in = new JsonReader(reader)) {
            JSONObject result = new JSONObject();
            in.beginObject();
            while (in.hasNext()) {
                String key = in.nextName();
                if (key.equals("id") || key.equals("usageOriginId")) result.put(key, in.nextString());
                else if (key.equals("messages") || key.equals("compressionUsage")) {
                    JSONArray items = new JSONArray();
                    in.beginArray();
                    while (in.hasNext()) {
                        if (items.length() >= 512 || in.peek() != JsonToken.BEGIN_OBJECT) return null;
                        JSONObject item = (JSONObject) value(in, 0);
                        if (!key.equals("messages") || ("assistant".equals(item.optString("role")) &&
                                (item.has("usage") || item.has("usageHistory")))) items.put(item);
                    }
                    in.endArray();
                    result.put(key, items);
                } else in.skipValue();
            }
            in.endObject();
            if (!id.equals(result.optString("id")) || !result.has("messages") ||
                    in.peek() != JsonToken.END_DOCUMENT) return null;
            return result.toString();
        }
    }

    private static Object value(JsonReader in, int depth) throws IOException, JSONException {
        if (depth > 8) throw new IOException("Unexpected usage nesting");
        switch (in.peek()) {
            case BEGIN_ARRAY:
                JSONArray items = new JSONArray();
                in.beginArray();
                while (in.hasNext()) {
                    if (items.length() >= 512) throw new IOException("Large usage history");
                    items.put(value(in, depth + 1));
                }
                in.endArray();
                return items;
            case BEGIN_OBJECT:
                JSONObject item = new JSONObject();
                in.beginObject();
                while (in.hasNext()) {
                    String name = in.nextName();
                    if (FIELDS.contains(name) || (depth == 0 && name.equals("id"))) {
                        item.put(name, value(in, depth + 1));
                    }
                    else in.skipValue();
                }
                in.endObject();
                return item;
            case NUMBER: return in.nextDouble();
            case BOOLEAN: return in.nextBoolean();
            case NULL: in.nextNull(); return JSONObject.NULL;
            default: return in.nextString();
        }
    }

    // Stream a multi-part record without allocating a byte array the size of the chat.
    private static final class Pieces extends InputStream {
        private final Cursor cursor;
        private int next, offset;
        private long remaining;
        private byte[] block = new byte[0];

        Pieces(Cursor cursor, long remaining) {
            this.cursor = cursor;
            this.remaining = remaining;
        }

        @Override public int read(byte[] buffer, int start, int length) throws IOException {
            if (length == 0) return 0;
            if (offset == block.length) {
                if (!cursor.moveToNext()) {
                    if (remaining != 0) throw new IOException("Incomplete chat payload");
                    return -1;
                }
                if (cursor.getInt(0) != next++) throw new IOException("Missing chat chunk");
                block = cursor.getBlob(1);
                offset = 0;
                remaining -= block.length;
                if (block.length == 0 || remaining < 0) throw new IOException("Invalid chat chunk");
            }
            int count = Math.min(length, block.length - offset);
            System.arraycopy(block, offset, buffer, start, count);
            offset += count;
            return count;
        }

        @Override public int read() throws IOException {
            byte[] one = new byte[1];
            return read(one, 0, 1) < 0 ? -1 : one[0] & 255;
        }
    }
}

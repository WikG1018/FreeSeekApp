package app.freeseek.chat;

import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;

/** Holds a single POST until its complete UTF-8 length has been verified. */
final class HttpRequestBuffer implements Closeable {
    static final int LIMIT = 32 * 1024 * 1024;
    static final int CHUNK_CHARS = 256 * 1024;
    private final RandomAccessFile body;
    private int nextIndex;
    private int size;

    HttpRequestBuffer(File cache) throws IOException {
        File temp = File.createTempFile("freeseek-post-", ".buffer", cache);
        try {
            body = new RandomAccessFile(temp, "rw");
        } catch (IOException error) {
            temp.delete();
            throw error;
        }
        // Unlink before any write. The OS frees these bytes on close or process death.
        if (!temp.delete()) {
            close();
            throw new IOException("Unable to unlink request");
        }
    }

    void append(int index, String text) throws IOException {
        if (index != nextIndex || text.isEmpty() || text.length() > CHUNK_CHARS ||
                Character.isLowSurrogate(text.charAt(0)) || Character.isHighSurrogate(text.charAt(text.length() - 1))) {
            throw new IOException("Invalid request part");
        }
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > LIMIT - size) throw new IOException("Request too large");
        body.write(bytes);
        size += bytes.length;
        nextIndex++;
    }

    void rewind(int expected, int chunks) throws IOException {
        if (expected <= 0 || expected != size || nextIndex != chunks || body.length() != expected) {
            throw new IOException("Incomplete request");
        }
        body.seek(0);
    }

    int read(byte[] chunk) throws IOException {
        return body.read(chunk);
    }

    @Override public void close() {
        try { body.close(); } catch (IOException ignored) {}
    }
}

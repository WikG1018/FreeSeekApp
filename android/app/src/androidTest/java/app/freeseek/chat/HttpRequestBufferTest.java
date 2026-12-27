package app.freeseek.chat;

import static org.junit.Assert.*;

import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import org.junit.Test;

public class HttpRequestBufferTest {
    private final File cache = InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir();

    @Test public void preservesUnicodeAndDoesNotLeaveAReadableRequestFile() throws Exception {
        File directory = new File(cache, "test-post-buffer");
        assertTrue(directory.isDirectory() || directory.mkdir());
        try (HttpRequestBuffer body = new HttpRequestBuffer(directory)) {
            String first = "{\"question\":\"长对话 🌊\",";
            String second = "\"text\":\"中文与换行\\n\"}";
            body.append(0, first);
            body.append(1, second);
            assertEquals(0, directory.list().length);
            byte[] expected = (first + second).getBytes(StandardCharsets.UTF_8);
            body.rewind(expected.length, 2);
            ByteArrayOutputStream received = new ByteArrayOutputStream();
            byte[] chunk = new byte[7];
            int count;
            while ((count = body.read(chunk)) != -1) received.write(chunk, 0, count);
            assertArrayEquals(expected, received.toByteArray());
        } finally {
            assertTrue(directory.delete());
        }
    }

    @Test public void rejectsMissingDuplicateAndOutOfOrderParts() throws Exception {
        try (HttpRequestBuffer body = new HttpRequestBuffer(cache)) {
            assertThrows(IOException.class, () -> body.append(1, "b"));
            assertThrows(IOException.class, () -> body.append(0, "\uD83C"));
            body.append(0, "abc");
            assertThrows(IOException.class, () -> body.append(0, "abc"));
            assertThrows(IOException.class, () -> body.rewind(2, 1));
            assertThrows(IOException.class, () -> body.rewind(3, 2));
            body.rewind(3, 1);
        }
    }

    @Test public void enforcesByteLimitAcrossParts() throws Exception {
        char[] data = new char[HttpRequestBuffer.CHUNK_CHARS];
        Arrays.fill(data, 'x');
        String part = new String(data);
        int count = HttpRequestBuffer.LIMIT / data.length;
        try (HttpRequestBuffer body = new HttpRequestBuffer(cache)) {
            for (int i = 0; i < count; i++) body.append(i, part);
            assertThrows(IOException.class, () -> body.append(count, "a"));
            body.rewind(HttpRequestBuffer.LIMIT, count);
        }
    }
}

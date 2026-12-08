package app.freeseek.chat;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class BackupImportSourceTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final Uri picked = Uri.parse("content://example.documents/document/backup");
    private final byte[] bytes = "synthetic backup bytes".getBytes(StandardCharsets.UTF_8);

    private AssetFileDescriptor pipe() throws IOException {
        ParcelFileDescriptor[] pair = ParcelFileDescriptor.createPipe();
        // This fixture fits in the kernel's pipe buffer.
        try (OutputStream writer = new ParcelFileDescriptor.AutoCloseOutputStream(pair[1])) {
            writer.write(bytes);
        }
        return new AssetFileDescriptor(pair[0], 0, AssetFileDescriptor.UNKNOWN_LENGTH);
    }

    private File cached(BackupImportSource source) {
        return new File(context.getCacheDir(), "history-import-sources/" + source.id + ".zip");
    }

    @Test public void regularFileStaysAtItsOriginalLocation() throws Exception {
        File original = File.createTempFile("import-test-", ".zip", context.getCacheDir());
        BackupImportSource source = new BackupImportSource(context);
        try {
            try (OutputStream writer = new FileOutputStream(original)) { writer.write(bytes); }
            try (AssetFileDescriptor file = new AssetFileDescriptor(
                    ParcelFileDescriptor.open(original, ParcelFileDescriptor.MODE_READ_ONLY), 0, bytes.length)) {
                assertEquals(picked, source.prepare(picked, file, bytes.length, "test.zip",
                    (n, total) -> fail("A regular file does not need staging")));
            }
            source.discard();
            assertEquals(bytes.length, original.length());
            assertFalse(cached(source).exists());
        } finally { source.discard(); original.delete(); }
    }

    @Test public void sequentialProviderWithOrWithoutSizeProducesTheSameBytesAndReleasesItsCopy() throws Exception {
        for (long size : new long[]{bytes.length, -1}) {
            BackupImportSource source = new BackupImportSource(context);
            try (AssetFileDescriptor stream = pipe()) {
                Uri readable = source.prepare(picked, stream, size, "测试.zip", (n, total) -> assertEquals(size, total));
                assertNotEquals(picked, readable);
                assertEquals(bytes.length, source.copiedBytes);
                try (InputStream in = context.getContentResolver().openInputStream(readable)) {
                    ByteArrayOutputStream received = new ByteArrayOutputStream();
                    for (int b; (b = in.read()) != -1;) received.write(b);
                    assertArrayEquals(bytes, received.toByteArray());
                }
            } finally { source.discard(); }
            assertFalse(cached(source).exists());
        }
    }

    @Test public void shortStreamAndInsufficientSpaceDoNotLeaveAPartialBackup() throws Exception {
        for (long size : new long[]{bytes.length + 1, Long.MAX_VALUE}) {
            BackupImportSource source = new BackupImportSource(context);
            try (AssetFileDescriptor stream = pipe()) {
                try {
                    source.prepare(picked, stream, size, "test.zip", (n, total) -> {});
                    fail("An incomplete copy must not be delivered");
                } catch (IOException expected) {
                    assertEquals(size == Long.MAX_VALUE, expected instanceof BackupImportSource.NoSpace);
                    assertFalse(cached(source).exists());
                }
            } finally { source.discard(); }
        }
    }
}

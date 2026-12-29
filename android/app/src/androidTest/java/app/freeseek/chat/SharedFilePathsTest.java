package app.freeseek.chat;

import static org.junit.Assert.*;

import android.content.Context;
import androidx.core.content.FileProvider;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.File;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class SharedFilePathsTest {
    @Test public void allowsOnlyDedicatedOutboxPaths() {
        Context ctx = InstrumentationRegistry.getInstrumentation().getTargetContext();
        String authority = ctx.getPackageName() + ".fileprovider";
        for (String child : new String[]{"history-import-sources/demo.zip", "photo-capture/demo.jpg",
                "diagnostic-shares/id/sample.zip", "task-shares/id/document.docx", "agent-runtime/installer/verified.apk"}) {
            assertNotNull(FileProvider.getUriForFile(ctx, authority, new File(ctx.getCacheDir(), child)));
        }
        assertNotNull(FileProvider.getUriForFile(ctx, authority, new File(ctx.getFilesDir(), "updates/verified.apk")));
        File external = ctx.getExternalFilesDir(null);
        if (external != null) {
            assertNotNull(FileProvider.getUriForFile(ctx, authority, new File(external, "Pictures/demo.jpg")));
            reject(ctx, authority, new File(external, "Download/private.zip"));
        }
        for (String child : new String[]{"private.txt", "agent-runtime/task.zip", "agent-runtime/result.part",
                "task-shares-old/other.pdf", "task-shares/../private.txt"}) {
            reject(ctx, authority, new File(ctx.getCacheDir(), child));
        }
        reject(ctx, authority, new File(ctx.getNoBackupFilesDir(), "assistants.sqlite"));
    }

    private void reject(Context ctx, String authority, File file) {
        try {
            FileProvider.getUriForFile(ctx, authority, file);
            fail("Unexpected shareable file");
        } catch (IllegalArgumentException expected) { }
    }
}

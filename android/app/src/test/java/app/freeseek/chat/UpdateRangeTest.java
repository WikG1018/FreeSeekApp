package app.freeseek.chat;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.nio.file.Files;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class UpdateRangeTest {
    @Rule public final TemporaryFolder files = new TemporaryFolder();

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
}

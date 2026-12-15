package app.freeseek.chat;

import static org.junit.Assert.*;
import org.junit.Test;

public class WebStorageHeadroomTest {
    private static final long MiB = 1024L * 1024;

    @Test public void protectsWebViewSpaceOnLargeDrivesBeforeOptionalWrites() {
        WebStorageHeadroom phone = new WebStorageHeadroom(2600 * MiB, 228 * 1024 * MiB);
        assertEquals(2048 * MiB, phone.pressure);
        assertEquals(2560 * MiB, phone.reserve);
        assertTrue(phone.allowsBackgroundWrite(40 * MiB));
        assertFalse(phone.allowsBackgroundWrite(40 * MiB + 1));
        assertFalse(phone.allowsBackgroundWrite(Long.MAX_VALUE));
        assertFalse(new WebStorageHeadroom(1777 * MiB, 228 * 1024 * MiB).allowsBackgroundWrite(0));
    }

    @Test public void scalesReserveByTheVolumeAndRejectsBadStats() {
        WebStorageHeadroom phone = new WebStorageHeadroom(1024 * MiB, 8 * 1024 * MiB);
        assertEquals(8 * 1024 * MiB / 10, phone.pressure);
        assertTrue(phone.allowsBackgroundWrite(0));
        assertFalse(phone.allowsBackgroundWrite(2));
        assertFalse(phone.allowsBackgroundWrite(-1));
        assertThrows(IllegalArgumentException.class, () -> new WebStorageHeadroom(10, 0));
    }
}

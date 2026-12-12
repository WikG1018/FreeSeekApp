package app.freeseek.chat;

import static org.junit.Assert.*;
import org.junit.Test;

public class NativePaletteTest {
    @Test public void surfaceMarkAndTextAreOpaqueAndUseFallbackForOldClients() {
        assertEquals(0xff131a17, NativePalette.opaque("#131a17", 0));
        assertEquals(0xffd9d36a, NativePalette.opaque("#D9D36A", 0));
        assertEquals(0xff0f1115, NativePalette.opaque("#0f1115", 0));
        for (String color : new String[]{null, "", "#abc", "#00000000", "#ffzzff", "#ffffff\n"}) {
            assertEquals(0xff151517, NativePalette.opaque(color, 0xff151517));
        }
    }
}

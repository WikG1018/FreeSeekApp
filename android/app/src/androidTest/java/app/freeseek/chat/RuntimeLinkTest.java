package app.freeseek.chat;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.net.Uri;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.ArrayList;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

public class RuntimeLinkTest {
    private final ArrayList<String> transitions = new ArrayList<>();
    private final AtomicInteger attempts = new AtomicInteger();
    private long lastElapsed;

    private void record(String stage, String result, int count, long elapsed) {
        lastElapsed = elapsed;
        transitions.add(stage + "/" + result + "/" + count);
    }

    @Test public void nullProviderHasABoundedRetryWindow() throws Exception {
        try (var link = new RuntimeLink(() -> { attempts.incrementAndGet(); return null; }, this::record)) {
            try {
                link.invoke("status", "missing");
                fail("An unavailable provider must not report a new job");
            } catch (RuntimeLink.Failure e) {
                assertEquals("runtime-provider-unavailable", e.getMessage());
                assertEquals("connect-status", e.stage);
                // A busy emulator may oversleep. Fewer attempts are correct only
                // when the next delay would exceed the six-second read budget.
                int[] delays = { 180, 400, 800, 1300, 1800 };
                int count = attempts.get();
                assertTrue(count >= 1 && count <= delays.length + 1);
                if (count <= delays.length) {
                    assertTrue(lastElapsed + delays[count - 1] > 6000);
                }
                assertEquals(count > 1 ? 2 : 1, transitions.size());
                if (count > 1) assertEquals("connect-status/retrying/1", transitions.get(0));
                assertEquals("connect-status/runtime-provider-unavailable/" + count,
                    transitions.get(transitions.size() - 1));
            }
        }
    }

    @Test public void permissionAndWriteFailuresAreNotRetried() throws Exception {
        for (String method : new String[]{"submit", "cancel", "ack", "status"}) {
            attempts.set(0);
            boolean denied = method.equals("status");
            try (var link = new RuntimeLink(() -> {
                attempts.incrementAndGet();
                if (denied) throw new SecurityException();
                return null;
            }, this::record)) {
                link.invoke(method, "unused");
                fail("No provider should be available");
            } catch (RuntimeLink.Failure error) {
                assertEquals(denied ? "runtime-provider-denied" : "runtime-provider-unavailable", error.getMessage());
                assertEquals(1, attempts.get());
            }
        }
    }

    @Test public void delayedColdStartRecoversAndReusesTheSameClient() throws Exception {
        assumeTrue(InstrumentationRegistry.getArguments().getString("companion", "").equals("installed"));
        var context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        var uri = Uri.parse("content://app.freeseek.runtime.jobs");
        try (var link = new RuntimeLink(() -> attempts.incrementAndGet() <= 2 ? null
                : context.getContentResolver().acquireUnstableContentProviderClient(uri), this::record)) {
            String id = "fixture-" + java.util.UUID.randomUUID();
            assertEquals("new", link.invoke("status", id).getString("state"));
            assertEquals("call-status/recovered/3", transitions.get(1));
            var client = link.connected();
            assertEquals(1, link.invoke("info", null).getInt("protocol"));
            assertEquals("new", link.invoke("status", id).getString("state"));
            assertSame(client, link.connected());
            assertEquals(3, attempts.get());
        }
    }
}

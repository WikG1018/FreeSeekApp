package app.freeseek.chat;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Intent;
import android.os.Build;
import android.os.SystemClock;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.junit.Test;

/** Opt-in, synthetic two-app test. The test itself never grants OS permissions. */
public class PhoneJourneyTest {
    @Test public void pauseResumeAndCancelFromNotice() throws Exception {
        assumeTrue("synthetic".equals(InstrumentationRegistry.getArguments().getString("phoneJourney")));
        var inst = InstrumentationRegistry.getInstrumentation();
        var context = inst.getTargetContext();
        var activity = inst.startActivitySync(new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        var service = new AtomicReference<PhoneAssistService>();
        var notices = context.getSystemService(NotificationManager.class);
        boolean systemDialog = InstrumentationRegistry.getArguments().getString("osPrompt", "").equals("true");
        var failure = new AtomicReference<String>();
        try {
            long deadline = SystemClock.elapsedRealtime() + 18_000;
            while (SystemClock.elapsedRealtime() < deadline) {
                inst.runOnMainSync(() -> service.set(PhoneAssistService.current()));
                if (service.get() != null) break;
                Thread.sleep(150);
            }
            assertNotNull("Enable FreeSeek assistance in an isolated emulator for this test", service.get());
            String owner = inst.getContext().getPackageName();
            var flow = PhoneFlow.parse(new JSONObject().put("action", "search").put("app", "示例书店").put("query", "科幻"));
            for (String mode : systemDialog ? new String[]{"permission"} : new String[]{"resume", "occupied", "leave", "stop"}) {
                String lease = "fixture-" + mode;
                boolean stop = mode.equals("stop");
                boolean leave = mode.equals("leave");
                boolean occupied = mode.equals("occupied");
                var completed = new AtomicReference<String>();
                var frames = new AtomicInteger();
                var paused = new AtomicInteger();
                var opened = new AtomicInteger();
                inst.runOnMainSync(() -> {
                    if (!BackgroundReplyService.retain(context, lease, lease, true, true)) failure.set("retain");
                    if (!service.get().start(lease, lease, owner, flow, true, frame -> {
                        if (paused.get() == 0 || frame.optString("image").length() < 100) failure.set("unexpected image");
                        frames.incrementAndGet();
                        int n = frame.optInt("frame");
                        service.get().decision("unrelated", n, "handoff");
                        service.get().decision(lease, n - 1, "handoff");
                        service.get().decision(lease, n, frame.optString("stage").equals("results") ? "results" : "search");
                    }, completed::set)) failure.set("service");
                });
                try {
                    assertNull(failure.get());
                    context.startActivity(new Intent(inst.getContext(), PhoneFixtureActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK)
                        .putExtra("fixtureId", lease).putExtra("scenario", systemDialog ? "osPermission" :
                                occupied ? "occupied" : "assistJourney"));
                    long end = SystemClock.elapsedRealtime() + 26_000;
                    while (completed.get() == null && SystemClock.elapsedRealtime() < end) {
                        for (var entry : notices.getActiveNotifications()) {
                            Notification notice = entry.getNotification();
                            if (!String.valueOf(notice.extras.getCharSequence(Notification.EXTRA_TITLE)).contains("操作手机")) continue;
                            opened.incrementAndGet();
                            String status = String.valueOf(notice.extras.getCharSequence(Notification.EXTRA_TEXT));
                            if (status.contains("已暂停") && paused.getAndIncrement() == 0) {
                                assertEquals(0, frames.get());
                                assertTrue(notice.actions.length == 1);
                                if (systemDialog) assertTrue(status.contains("系统弹窗"));
                                else assertTrue(status.contains("验证"));
                                if (stop) notice.actions[0].actionIntent.send();
                                if (leave) context.startActivity(new Intent(context, MainActivity.class)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                            }
                        }
                        Thread.sleep(110);
                    }
                    assertNull(failure.get());
                    assertEquals(stop ? "stopped" : leave ? "left" : occupied ? "occupied" : "results", completed.get());
                    assertTrue("No progress notification", opened.get() > 0);
                    if (!occupied) assertTrue("No private-step alert", paused.get() > 0);
                    if (stop || leave || occupied || Build.VERSION.SDK_INT < 34) assertEquals(0, frames.get());
                    else assertTrue("No window image", frames.get() > 0);
                } finally {
                    inst.runOnMainSync(() -> {
                        service.get().cancel(lease);
                        BackgroundReplyService.finish(context, lease, "stopped");
                    });
                }
                if (!stop) {
                    context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    Thread.sleep(1100);
                }
            }
        } finally {
            inst.runOnMainSync(activity::finish);
        }
    }
}

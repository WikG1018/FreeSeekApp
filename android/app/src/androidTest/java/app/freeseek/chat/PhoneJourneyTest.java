package app.freeseek.chat;

import static org.junit.Assert.*;
import static org.junit.Assume.assumeTrue;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.res.Resources;
import android.os.Build;
import android.os.SystemClock;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.junit.Test;

/** Opt-in, synthetic two-app test. The test itself never grants OS permissions. */
public class PhoneJourneyTest {
    // Capture the same language as PhoneAssistService.start on the main thread. The WebView
    // can finish restoring the app language later and refresh the notification title.
    private static String phoneText(Context app, Resources started, Notification notice) {
        String title = String.valueOf(notice.extras.getCharSequence(Notification.EXTRA_TITLE));
        if (!title.equals(started.getString(R.string.fs_phone_title))
                && !title.equals(AppLanguage.forWork(app, true).getString(R.string.fs_phone_title))) {
            return null;
        }
        return String.valueOf(notice.extras.getCharSequence(Notification.EXTRA_TEXT));
    }

    @Test public void replanFromObservedContent() throws Exception {
        assumeTrue("synthetic".equals(InstrumentationRegistry.getArguments().getString("phoneJourney")));
        var inst = InstrumentationRegistry.getInstrumentation();
        var context = inst.getTargetContext();
        var activity = inst.startActivitySync(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        var service = new AtomicReference<PhoneAssistService>();
        for (int i = 0; i < 100 && service.get() == null; i++) {
            inst.runOnMainSync(() -> service.set(PhoneAssistService.current()));
            Thread.sleep(120);
        }
        assertNotNull(service.get());
        var owner = inst.getContext().getPackageName();
        try {
            for (String mode : new String[]{"readPilot", "readGraphic", "readMore", "readChanged"}) {
                boolean vision = mode.equals("readGraphic");
                if (vision && Build.VERSION.SDK_INT < 34) continue;
                String job = "pilot-" + mode;
                var flow = PhoneFlow.parse(new JSONObject().put("action","search").put("app","示例书店")
                    .put("query","科幻").put("read_count",1));
                var output = new AtomicReference<org.json.JSONArray>();
                var completed = new AtomicReference<String>();
                var choices = new java.util.concurrent.CopyOnWriteArrayList<String>();
                var firstFrame = new AtomicInteger(-1);
                var captured = new AtomicInteger();
                try {
                    inst.runOnMainSync(() -> {
                        BackgroundReplyService.retain(context, job, job, true, true);
                        assertTrue(service.get().start(job, job, owner, flow, true, vision ?
                            e -> service.get().decision(job, e.optInt("frame"), "search") : null, e -> {
                            int frame = e.optInt("frame");
                            String stage = e.optString("stage");
                            if (stage.equals("cancel")) return;
                            String actions = e.optJSONArray("actions").toString();
                            String decision = "keep";
                            String visual = "";
                            if (stage.equals("rank")) {
                                if (mode.equals("readChanged") && firstFrame.compareAndSet(-1, frame)) {
                                    new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() ->
                                        service.get().decision(job, frame, "pick1"), 1800);
                                    return;
                                }
                                decision = actions.contains("tab1") ? "tab1" : "pick1";
                            } else if (vision && e.optString("image").length() > 100) {
                                captured.incrementAndGet();
                                visual = "图中标价 79 元";
                            } else if (actions.contains("expand")) decision = "expand";
                            else if (actions.contains("more")) decision = "more";
                            else if (e.optString("visibleText").contains("没有定价")) decision = "skip";
                            choices.add(decision);
                            service.get().decision(job, frame, decision, visual);
                        }, (status, items) -> { output.set(items); completed.set(status); }));
                    });
                    context.startActivity(new Intent(inst.getContext(), PhoneFixtureActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK)
                        .putExtra("fixtureId", job).putExtra("scenario", mode));
                    long deadline = SystemClock.elapsedRealtime() + 28000;
                    while (completed.get() == null && SystemClock.elapsedRealtime() < deadline) Thread.sleep(120);
                    assertEquals(mode + " " + choices, "read", completed.get());
                    var item = output.get().getJSONObject(0);
                    switch (mode) {
                        case "readPilot" -> {
                            assertEquals("[tab1, pick1, skip, pick1, expand, keep]", choices.toString());
                            assertTrue(item.getString("excerpt").contains("45 元"));
                            assertFalse(item.getString("excerpt").contains("没有定价"));
                        }
                        case "readGraphic" -> {
                            assertEquals(1, captured.get());
                            assertTrue(item.getBoolean("visual"));
                            assertEquals("图中标价 79 元", item.getString("excerpt"));
                            assertFalse(item.has("image"));
                        }
                        case "readMore" -> {
                            assertTrue(choices.toString(),choices.contains("more"));
                            assertTrue(item.getString("excerpt").contains("32 元"));
                            assertTrue(item.getString("excerpt").contains("含运费"));
                        }
                        case "readChanged" -> {
                            assertTrue(firstFrame.get() > 0);
                            assertTrue(item.getString("title").endsWith("乙"));
                        }
                    }
                } finally {
                    inst.runOnMainSync(() -> {
                        service.get().cancel(job);
                        BackgroundReplyService.finish(context, job, "stopped");
                    });
                }
                context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                Thread.sleep(800);
            }
        } finally { inst.runOnMainSync(activity::finish); }
    }

    @Test public void compareArticlesAndRejectUnverifiedText() throws Exception {
        assumeTrue("synthetic".equals(InstrumentationRegistry.getArguments().getString("phoneJourney")));
        var inst = InstrumentationRegistry.getInstrumentation();
        var context = inst.getTargetContext();
        var activity = inst.startActivitySync(new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try {
            var service = new AtomicReference<PhoneAssistService>();
            for (int i = 0; i < 100 && service.get() == null; i++) {
                inst.runOnMainSync(() -> service.set(PhoneAssistService.current()));
                Thread.sleep(120);
            }
            assertNotNull(service.get());
            String owner = inst.getContext().getPackageName();
            for (String mode : new String[]{"readThree", "readRank", "readWrong", "readDuplicate", "readDraft", "readSensitive", "readStop"}) {
                boolean rank = mode.equals("readRank");
                var flow = PhoneFlow.parse(new JSONObject().put("app","示例书店").put("action","search")
                    .put("query","科幻").put("read_count",rank ? 1 : 3));
                var completed = new AtomicReference<String>();
                var output = new AtomicReference<org.json.JSONArray>();
                var ranks = new AtomicInteger();
                String job = "compare-" + mode;
                var language = new AtomicReference<Resources>();
                try {
                    inst.runOnMainSync(() -> {
                        language.set(AppLanguage.forWork(context, true));
                        BackgroundReplyService.retain(context, job, job, true, true);
                        assertTrue(service.get().start(job, job, owner, flow, true, null,
                            !rank ? null : event -> {
                                if ("article".equals(event.optString("stage"))) {
                                    service.get().decision(job, event.optInt("frame"), "keep");
                                    return;
                                }
                                assertEquals("rank",event.optString("stage"));
                                assertEquals(3,event.optJSONArray("titles").length());
                                assertFalse(event.has("image"));
                                ranks.incrementAndGet();
                                service.get().decision(job, event.optInt("frame"), "pick2");
                            }, (reason, items) -> { output.set(items); completed.set(reason); }));
                    });
                    context.startActivity(new Intent(inst.getContext(), PhoneFixtureActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK)
                        .putExtra("fixtureId", job).putExtra("scenario", mode));
                    long deadline = SystemClock.elapsedRealtime() + 26_000;
                    var notices = context.getSystemService(NotificationManager.class);
                    while (completed.get() == null && SystemClock.elapsedRealtime() < deadline) {
                        if (mode.equals("readStop")) for (var n : notices.getActiveNotifications()) {
                            var ui = language.get();
                            String status = phoneText(context, ui, n.getNotification());
                            if (status != null && status.contains(ui.getString(R.string.fs_read_return, "1/" + flow.readCount))) {
                                inst.runOnMainSync(() -> service.get().cancel(job));
                            }
                        }
                        Thread.sleep(100);
                    }
                    String expected = switch (mode) {
                        case "readThree", "readRank" -> "read";
                        case "readWrong", "readDuplicate" -> "read-partial";
                        case "readStop" -> "stopped";
                        default -> "read-unavailable";
                    };
                    assertEquals(mode, expected, completed.get());
                    if (mode.equals("readStop") || mode.equals("readDraft") || mode.equals("readSensitive")) {
                        assertNull(mode, output.get());
                        continue;
                    }
                    var items = output.get();
                    assertNotNull(mode, items);
                    assertEquals(mode, rank || mode.equals("readDuplicate") ? 1 : mode.equals("readWrong") ? 2 : 3, items.length());
                    assertFalse(items.toString().contains("无关评论"));
                    assertFalse(items.toString().contains("丁"));
                    if (rank) {
                        assertEquals(1,ranks.get());
                        assertEquals("科幻 · 乙", items.getJSONObject(0).getString("title"));
                        assertTrue(items.toString().contains("45 元"));
                    }
                    if (mode.equals("readWrong")) assertFalse(items.toString().contains("32 元"));
                    if (mode.equals("readThree")) {
                        assertTrue(items.toString().contains("32 元"));
                        assertTrue(items.toString().contains("45 元"));
                        assertTrue(items.toString().contains("29 元"));
                    }
                } finally {
                    inst.runOnMainSync(() -> {
                        service.get().cancel(job);
                        BackgroundReplyService.finish(context, job, "stopped");
                    });
                }
                context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                Thread.sleep(800);
            }
        } finally {
            inst.runOnMainSync(activity::finish);
        }
    }

    @Test public void readOnlyNavigationAndRecovery() throws Exception {
        assumeTrue("synthetic".equals(InstrumentationRegistry.getArguments().getString("phoneJourney")));
        var inst = InstrumentationRegistry.getInstrumentation();
        var context = inst.getTargetContext();
        var activity = inst.startActivitySync(new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        try {
            var service = new AtomicReference<PhoneAssistService>();
            for (int i = 0; i < 100 && service.get() == null; i++) {
                inst.runOnMainSync(() -> service.set(PhoneAssistService.current()));
                Thread.sleep(120);
            }
            assertNotNull("Enable FreeSeek assistance in an isolated emulator for this test", service.get());
            String owner = inst.getContext().getPackageName();
            for (String mode : new String[]{"complex", "protectedTail", "policy", "browse", "wrong", "stalled", "nested", "locateOnly", "duplicate"}) {
                boolean large = mode.equals("complex") || mode.equals("protectedTail");
                boolean protectedScreen = mode.equals("policy") || mode.equals("protectedTail") || mode.equals("duplicate");
                var args = new JSONObject().put("app","示例书店").put("target","第 15 册")
                    .put("action", large ? "find" : "search");
                if (!large) args.put("query","科幻");
                if (!large && !mode.equals("locateOnly")) args.put("open_detail",true).put("expand_text",true);
                var flow = PhoneFlow.parse(args);
                var completed = new AtomicReference<String>();
                String job = "browse-" + mode;
                var frames = new AtomicInteger();
                var started = new java.util.concurrent.atomic.AtomicBoolean();
                var language = new AtomicReference<Resources>();
                inst.runOnMainSync(() -> {
                    language.set(AppLanguage.forWork(context, true));
                    BackgroundReplyService.retain(context, job, job, true, true);
                    started.set(service.get().start(job, job, owner, flow, true,
                        protectedScreen || large ? frame -> frames.incrementAndGet() : null, completed::set));
                });
                try {
                    assertTrue(mode, started.get());
                    context.startActivity(new Intent(inst.getContext(), PhoneFixtureActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK)
                        .putExtra("fixtureId", job).putExtra("scenario", mode));
                    var notices = context.getSystemService(NotificationManager.class);
                    boolean paused = false, returned = false;
                    long end = SystemClock.elapsedRealtime() + 20000;
                    if (mode.equals("browse")) {
                        Thread.sleep(1150);
                        inst.runOnMainSync(() -> service.get().toggleManual());
                        Thread.sleep(1700);
                        assertNull("Manual pause must not auto-resume", completed.get());
                        inst.runOnMainSync(() -> service.get().toggleManual());
                    }
                    while (completed.get() == null && SystemClock.elapsedRealtime() < end) {
                        for (var n : notices.getActiveNotifications()) {
                            var ui = language.get();
                            String status = phoneText(context, ui, n.getNotification());
                            if (status == null) continue;
                            returned |= status.contains(ui.getString(R.string.fs_wrong_return));
                            if (status.contains(ui.getString(R.string.fs_paused))
                                    && !status.contains(ui.getString(R.string.fs_paused_manual))) {
                                paused = true;
                                if (protectedScreen) inst.runOnMainSync(() -> service.get().cancel(job));
                            }
                        }
                        Thread.sleep(100);
                    }
                    assertEquals(mode, 0, frames.get());
                    assertEquals(mode + " unexpected handoff", protectedScreen, paused);
                    assertEquals(mode, protectedScreen ? "stopped" : large || mode.equals("locateOnly") ? "found" :
                        mode.equals("wrong") ? "detail-unverified" : "expanded", completed.get());
                    if (mode.equals("wrong")) assertTrue("Did not return to results", returned);
                } finally {
                    inst.runOnMainSync(() -> {
                        service.get().cancel(job);
                        BackgroundReplyService.finish(context, job, "stopped");
                    });
                }
                context.startActivity(new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                Thread.sleep(800);
            }
        } finally {
            inst.runOnMainSync(activity::finish);
        }
    }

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
                var advanced = new AtomicInteger();
                var completed = new AtomicReference<String>();
                var frames = new AtomicInteger();
                var paused = new AtomicInteger();
                var opened = new AtomicInteger();
                var language = new AtomicReference<Resources>();
                inst.runOnMainSync(() -> {
                    language.set(AppLanguage.forWork(context, true));
                    if (!BackgroundReplyService.retain(context, lease, lease, true, true)) failure.set("retain");
                    if (!service.get().start(lease, lease, owner, flow, true, frame -> {
                        if (frame.optString("stage").equals("cancel")) return;
                        if (paused.get() == 0 || advanced.get() == 0 || frame.optString("image").length() < 100) {
                            failure.compareAndSet(null, mode + ": unexpected image, pauses=" + paused.get()
                                + ", stage=" + frame.optString("stage"));
                        }
                        frames.incrementAndGet();
                        int n = frame.optInt("frame");
                        service.get().decision("unrelated", n, "handoff");
                        service.get().decision(lease, n - 1, "handoff");
                        var boxes = frame.optJSONArray("candidates");
                        if (boxes == null || boxes.length() != 2) failure.set("missing controls");
                        service.get().decision(lease, n, frames.get() == 1 ? "unavailable" : "pick2");
                    }, completed::set)) failure.set("service");
                });
                try {
                    assertNull(failure.get());
                    context.startActivity(new Intent(inst.getContext(), PhoneFixtureActivity.class)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK)
                        .putExtra("fixtureId", lease).putExtra("scenario", systemDialog ? "osPermission" :
                                occupied ? "occupied" : "assistJourney"));
                    long stopSent = 0;
                    long end = SystemClock.elapsedRealtime() + 26_000;
                    while (completed.get() == null && SystemClock.elapsedRealtime() < end) {
                        for (var entry : notices.getActiveNotifications()) {
                            Notification notice = entry.getNotification();
                            var ui = language.get();
                            String status = phoneText(context, ui, notice);
                            if (status == null) continue;
                            opened.incrementAndGet();
                            if (status.contains(ui.getString(R.string.fs_paused)) && paused.getAndIncrement() == 0) {
                                assertEquals(0, frames.get());
                                assertNotNull(notice.actions);
                                assertEquals(1, notice.actions.length);
                                assertNotNull(notice.actions[0].actionIntent);
                                if (systemDialog) {
                                    assertTrue(status, status.contains(ui.getString(R.string.fs_permission)));
                                    // The external emulator driver dismisses the fixture's prompt.
                                    // Never allow the app or its assistance service to do that.
                                    var checkpoint = new android.os.Bundle();
                                    checkpoint.putString("fixtureStep", "waiting-for-user-dismissal");
                                    inst.sendStatus(2, checkpoint);
                                } else {
                                    assertTrue(status, status.contains(ui.getString(R.string.fs_verify))
                                        || status.contains(ui.getString(R.string.fs_login)));
                                }
                                if (mode.equals("resume")) {
                                    advanced.incrementAndGet();
                                    context.startActivity(new Intent(inst.getContext(), PhoneFixtureActivity.class)
                                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                                        .putExtra("fixtureId", lease).putExtra("verified", true));
                                }
                                if (stop) {
                                    stopSent = SystemClock.elapsedRealtime();
                                    notice.actions[0].actionIntent.send();
                                }
                                if (leave) context.startActivity(new Intent(context, MainActivity.class)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                            }
                        }
                        Thread.sleep(110);
                    }
                    assertNull(failure.get());
                    assertEquals(mode + " visible=" + opened.get() + " pauses=" + paused.get()
                        + " handled=" + advanced.get() + " frames=" + frames.get(),
                        stop ? "stopped" : leave ? "left" : occupied ? "occupied" : "results", completed.get());
                    if (stop) {
                        long delay = SystemClock.elapsedRealtime() - stopSent;
                        assertTrue("Stop was not issued", stopSent > 0);
                        var timing = new android.os.Bundle();
                        timing.putLong("noticeStopMs", delay);
                        inst.sendStatus(2, timing);
                        assertTrue("Stop receipt exceeded two seconds: " + delay, delay < 2000);
                    }
                    assertTrue("No progress notification", opened.get() > 0);
                    if (!occupied) assertTrue("No private-step alert", paused.get() > 0);
                    // Normal search with a unique local control must not require a model call.
                    if (stop || leave || occupied || systemDialog || Build.VERSION.SDK_INT < 34) assertEquals(0, frames.get());
                    else assertEquals("Retry once after vision recovers", 2, frames.get());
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

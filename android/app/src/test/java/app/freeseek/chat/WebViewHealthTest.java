package app.freeseek.chat;

import static app.freeseek.chat.WebViewHealth.Attempt.*;
import static org.junit.Assert.*;

import app.freeseek.chat.WebViewHealth.Attempt;
import app.freeseek.chat.WebViewHealth.Check;
import java.util.ArrayList;
import java.util.List;
import java.util.PriorityQueue;
import org.junit.Test;

public class WebViewHealthTest {
    private long now;
    private final PriorityQueue<Task> tasks = new PriorityQueue<>((a, b) -> Long.compare(a.time, b.time));
    private final List<Attempt> inspections = new ArrayList<>();
    private final List<String> results = new ArrayList<>();
    private final Check check = new Check(
        (action, delay) -> tasks.add(new Task(now + delay, action)),
        (visit, attempt) -> inspections.add(attempt),
        reason -> results.add(reason == null ? "ready" : reason)
    );

    private record Task(long time, Runnable action) {}

    private void until(long time) {
        while (!tasks.isEmpty() && tasks.peek().time <= time) {
            Task task = tasks.remove();
            now = task.time;
            task.action.run();
        }
        now = time;
    }

    @Test public void normalStartupProbesOnce() {
        check.start(true);
        until(849);
        assertTrue(inspections.isEmpty());
        until(850);
        check.awaitPaint();
        check.result(FIRST, null);
        until(10000);
        assertEquals(List.of(FIRST), inspections);
        assertEquals(List.of("ready"), results);
    }

    @Test public void slowResumeCanRecoverAfterBothEarlySamplesAreEmpty() {
        check.start(false);
        until(300);
        check.result(FIRST, "webview-not-shown");
        until(2500);
        check.result(RETRY, "webview-no-content");
        until(6499);
        assertEquals(List.of(FIRST, RETRY), inspections);
        assertTrue(results.isEmpty());
        until(6500);
        assertTrue(check.pending(FINAL));
        check.awaitPaint();
        check.result(FINAL, null);
        until(10000);
        assertEquals(List.of("ready"), results);
    }

    @Test public void latePaintCannotCompleteTheFinalScriptProbe() {
        check.start(true);
        until(850);
        check.awaitPaint();
        until(6500);
        assertFalse(check.pending(FIRST));
        check.result(FIRST, null);
        until(7999);
        assertTrue(results.isEmpty());
        until(8000);
        assertEquals(List.of("webview-js-timeout"), results);
    }

    @Test public void missingVisualCallbackExpiresOnce() {
        check.start(false);
        until(6500);
        check.awaitPaint();
        until(8000);
        check.result(FINAL, null);
        assertEquals(List.of("webview-visual-timeout"), results);
    }

    @Test public void lateRetryAndTimeoutCannotOverrideFinalFailure() {
        check.start(true);
        until(6000);
        check.result(FIRST, "webview-no-content");
        until(6500);
        check.result(FINAL, "webview-not-shown");
        until(10000);
        assertEquals(List.of(FIRST, FINAL), inspections);
        assertEquals(List.of("webview-not-shown"), results);
    }

    @Test public void pauseInvalidatesInFlightCallbacksAndTimers() {
        check.start(false);
        until(6500);
        check.awaitPaint();
        check.cancel();
        check.result(FINAL, null);
        until(10000);
        assertTrue(results.isEmpty());
        assertFalse(check.pending(FINAL));
    }
}

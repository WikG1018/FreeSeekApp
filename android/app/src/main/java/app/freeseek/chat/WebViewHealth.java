package app.freeseek.chat;

import android.content.res.Configuration;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.core.view.ViewCompat;
import com.getcapacitor.JSObject;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import org.json.JSONArray;

/** Detects an attached WebView whose foreground document or visual state never becomes ready. */
final class WebViewHealth {
    private static final long DEADLINE_MS = 6500;
    private static final String PROBE =
        "(function(){var frame=document.querySelector('[data-fs-app-frame]');" +
        "var guard=document.getElementById('fs-startup'),v=window.visualViewport;" +
        "function painted(e){if(!e)return false;var r=e.getBoundingClientRect(),s=getComputedStyle(e);" +
        "return r.width>1&&r.height>1&&s.visibility==='visible'&&s.display!=='none';}" +
        "return [innerWidth,innerHeight,v?Math.round(v.height):innerHeight,painted(frame),painted(guard)];})()";
    private final MainActivity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Check current;
    private ReturnFrame resumeFrame;

    WebViewHealth(MainActivity activity) {
        this.activity = activity;
    }

    void foreground(WebView web, boolean first, long backgroundMs, boolean trimmed) {
        stop();
        if (web == null) return;
        long started = SystemClock.elapsedRealtime();
        JSObject evidence = new JSObject().put("phase", first ? "startup" : "resume")
            .put("backgroundMs", backgroundMs).put("backgroundTrimmed", trimmed);
        // A quick return can happen between pause and stop. Observe it too, but never
        // defer a draw if the window did not actually go into the background.
        if (!first) resumeFrame = ReturnFrame.resume(web, backgroundMs > 0 && trimmed, evidence);
        current = new Check(main::postDelayed, (check, attempt) -> inspect(web, evidence, check, attempt), reason -> {
            stop();
            // Android can still be applying the saved -night override and measuring
            // the window at onResume. Report the dimensions and palette we inspected.
            evidence.put("elapsedMs", SystemClock.elapsedRealtime() - started)
                .put("windowNight", (activity.getResources().getConfiguration().uiMode
                    & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES)
                .put("windowColor", StartupSplash.background(activity))
                .put("webviewWidth", web.getWidth()).put("webviewHeight", web.getHeight());
            if (reason == null) {
                DiagnosticsLog.record(activity, "app", "webview.foreground-ready", evidence);
            } else {
                activity.showStartupRecovery(evidence.put("reason", reason));
            }
        });
        current.start(first);
    }

    private void inspect(WebView web, JSObject evidence, Check check, Attempt attempt) {
        if (!web.isAttachedToWindow() || !web.isShown() || web.getWidth() <= 1 || web.getHeight() <= 1) {
            check.result(attempt, "webview-not-shown");
            return;
        }
        ViewCompat.requestApplyInsets(activity.getWindow().getDecorView());
        web.requestLayout();
        web.invalidate();
        try {
            web.evaluateJavascript("window.dispatchEvent(new Event('freeseek:native-foreground'));" + PROBE, value -> {
                if (!check.pending(attempt)) return;
                JSONArray frame;
                try {
                    frame = new JSONArray(value);
                } catch (Exception ignored) {
                    check.result(attempt, "webview-invalid-layout");
                    return;
                }
                evidence.put("viewportWidth", frame.optInt(0))
                    .put("viewportHeight", frame.optInt(1))
                    .put("visualViewportHeight", frame.optInt(2))
                    .put("appVisible", frame.optBoolean(3))
                    .put("guardVisible", frame.optBoolean(4));
                if (frame.optInt(0) <= 1 || frame.optInt(1) <= 1 ||
                    !(frame.optBoolean(3) || frame.optBoolean(4))) {
                    check.result(attempt, "webview-no-content");
                    return;
                }
                check.awaitPaint();
                try {
                    web.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) {
                            check.result(attempt, null);
                        }
                    });
                    web.invalidate();
                } catch (IllegalStateException detached) {
                    check.result(attempt, "webview-visual-failed");
                }
            });
        } catch (IllegalStateException detached) {
            check.result(attempt, "webview-js-failed");
        }
    }

    void stop() {
        if (resumeFrame != null) resumeFrame.cancel();
        resumeFrame = null;
        if (current != null) current.cancel();
        current = null;
        main.removeCallbacksAndMessages(null);
    }

    enum Attempt { FIRST, RETRY, FINAL }

    /** One foreground visit. WebView callbacks can outlive both their attempt and the Activity's visit. */
    static final class Check {
        interface Timer { void post(Runnable action, long delayMs); }
        private final Timer timer;
        private final BiConsumer<Check, Attempt> inspect;
        private final Consumer<String> finish;
        private Attempt active;
        private boolean cancelled;
        private String timeoutReason = "webview-js-timeout";

        Check(Timer timer, BiConsumer<Check, Attempt> inspect, Consumer<String> finish) {
            this.timer = timer;
            this.inspect = inspect;
            this.finish = finish;
        }

        void start(boolean first) {
            timer.post(() -> begin(Attempt.FIRST), first ? 850 : 300);
            timer.post(() -> begin(Attempt.FINAL), DEADLINE_MS);
        }

        private void begin(Attempt attempt) {
            if (cancelled || active == Attempt.FINAL) return;
            active = attempt;
            if (attempt == Attempt.FINAL) {
                // A hung renderer can drop either callback. The UI thread must own the timeout.
                timeoutReason = "webview-js-timeout";
                timer.post(() -> result(Attempt.FINAL, timeoutReason), 1500);
            }
            inspect.accept(this, attempt);
        }

        boolean pending(Attempt attempt) {
            return !cancelled && active == attempt;
        }

        void awaitPaint() {
            timeoutReason = "webview-visual-timeout";
        }

        void result(Attempt attempt, String reason) {
            if (!pending(attempt)) return;
            if (reason == null || attempt == Attempt.FINAL) {
                cancel();
                finish.accept(reason);
                return;
            }
            // An empty early sample does not end the grace period.
            active = null;
            if (attempt == Attempt.FIRST) timer.post(() -> begin(Attempt.RETRY), 2200);
        }

        void cancel() {
            cancelled = true;
        }
    }
}

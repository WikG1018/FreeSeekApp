package app.freeseek.chat;

import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.ViewTreeObserver;
import android.webkit.WebView;
import com.getcapacitor.JSObject;

/** Observe the first return draw. Only defer it if Android reported a memory trim. */
final class ReturnFrame implements ViewTreeObserver.OnPreDrawListener {
    private static final long TRIMMED_BUDGET_MS = 280;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final long started = SystemClock.uptimeMillis();
    private final Runnable deadline = () -> release("deadline");
    private final Runnable committed = this::onCommit;
    private final JSObject evidence;
    private final boolean trimmed;
    private boolean released;
    private boolean requested;
    private boolean watchingCommit;

    static ReturnFrame resume(WebView web, boolean trimmed, JSObject evidence) {
        if (!web.isAttachedToWindow()) return null;
        return new ReturnFrame(web, trimmed, evidence);
    }

    private ReturnFrame(WebView web, boolean trimmed, JSObject evidence) {
        this.web = web;
        this.evidence = evidence;
        this.trimmed = trimmed;
        web.getViewTreeObserver().addOnPreDrawListener(this);
    }

    @Override public boolean onPreDraw() {
        // onResume can run before the new surface exists. Asking for visual state there
        // can acknowledge the old document even when the new surface is still blank.
        if (!requested && !released) {
            requested = true;
            evidence.put("resumeDrawMs", SystemClock.uptimeMillis() - started);
            // A live chat already has content. Don't cancel a frame of the system's
            // transition waiting for another round trip through the renderer.
            if (!trimmed) {
                release("direct");
                return true;
            }
            // Start the fallback only when we defer a draw. Never wait on the UI thread.
            main.postDelayed(deadline, TRIMMED_BUDGET_MS);
            awaitFrame(true);
        }
        return released;
    }

    private void awaitFrame(boolean rebuilding) {
        if (released) return;
        if (!StartupSplash.requestVisualState(web, () -> {
            if (released) return;
            // After a trim the first callback can acknowledge just the old document.
            // Recheck on the next display frame so Chromium can repopulate its tiles.
            if (rebuilding) web.postOnAnimation(() -> awaitFrame(false));
            else release("content");
        })) release("unavailable");
    }

    private void release(String reason) {
        if (released) return;
        released = true;
        main.removeCallbacks(deadline);
        ViewTreeObserver tree = web.getViewTreeObserver();
        if (tree.isAlive()) tree.removeOnPreDrawListener(this);
        if (requested && !"cancelled".equals(reason)) {
            if (Build.VERSION.SDK_INT >= 29 && tree.isAlive() && web.isHardwareAccelerated()) {
                watchingCommit = true;
                tree.registerFrameCommitCallback(committed);
            }
            if (trimmed) web.invalidate();
        }
        evidence.put("resumeFrame", reason).put("resumeWaitMs", SystemClock.uptimeMillis() - started);
    }

    // This measures submission to Android, independently of the later DOM health check.
    // No pixels or chat content are captured.
    private void onCommit() {
        if (!watchingCommit) return;
        watchingCommit = false;
        evidence.put("resumeCommitMs", SystemClock.uptimeMillis() - started);
    }

    void cancel() {
        release("cancelled");
        if (watchingCommit && Build.VERSION.SDK_INT >= 29) {
            watchingCommit = false;
            ViewTreeObserver tree = web.getViewTreeObserver();
            if (tree.isAlive()) tree.unregisterFrameCommitCallback(committed);
        }
    }
}

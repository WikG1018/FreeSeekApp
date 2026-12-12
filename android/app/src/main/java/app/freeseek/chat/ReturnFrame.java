package app.freeseek.chat;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.ViewTreeObserver;
import android.webkit.WebView;
import com.getcapacitor.JSObject;

/** Coordinate the first visible draw with the existing document, without reloading it. */
final class ReturnFrame implements ViewTreeObserver.OnPreDrawListener {
    private static final long NORMAL_BUDGET_MS = 80;
    private static final long TRIMMED_BUDGET_MS = 280;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final long started = SystemClock.uptimeMillis();
    private final Runnable deadline = () -> release("deadline");
    private final JSObject evidence;
    private final boolean trimmed;
    private boolean released;
    private boolean requested;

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
            // Start the fallback only when we defer a draw. Never wait on the UI thread.
            main.postDelayed(deadline, trimmed ? TRIMMED_BUDGET_MS : NORMAL_BUDGET_MS);
            awaitFrame(trimmed);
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

    void release(String reason) {
        if (released) return;
        released = true;
        main.removeCallbacks(deadline);
        ViewTreeObserver tree = web.getViewTreeObserver();
        if (tree.isAlive()) tree.removeOnPreDrawListener(this);
        web.invalidate();
        evidence.put("resumeFrame", reason).put("resumeWaitMs", SystemClock.uptimeMillis() - started);
    }
}

package app.freeseek.chat;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import com.getcapacitor.JSObject;
import com.getcapacitor.WebViewListener;

/** Only the chat window owns startup artwork. Icon taps on a running task never reach this code. */
final class StartupSplash extends WebViewListener {
    private static final long FIRST_FRAME_TIMEOUT_MS = 2200;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final WebView webView;
    private final MainActivity activity;
    private final boolean restoring;
    private final boolean classic;
    private final Runnable timeout = () -> reveal(true);
    private FrameLayout cover;
    private View mark;
    private boolean requested;
    private boolean destroyed;

    StartupSplash(WebView webView, MainActivity activity, boolean restoring) {
        this.webView = webView;
        this.activity = activity;
        this.restoring = restoring;
        classic = AppIcons.classic(activity);
        cover = new FrameLayout(activity);
        cover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        if (!restoring) {
            mark = new View(activity);
            mark.setBackgroundResource(artwork(classic));
            int side = Math.round(288 * activity.getResources().getDisplayMetrics().density);
            cover.addView(mark, new FrameLayout.LayoutParams(side, side, Gravity.CENTER));
        }
        applyColors();
        activity.addContentView(cover, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        // Never gate WebView pre-draw: even a failed page must be able to show its recovery UI.
        main.postDelayed(timeout, FIRST_FRAME_TIMEOUT_MS);
    }

    static int artwork(boolean classic) {
        return classic ? R.drawable.freeseek_classic_launch : R.drawable.freeseek_launch_mark;
    }

    static int background(Context context) {
        return AppearancePlugin.themeColor(context, android.R.attr.windowBackground, R.color.freeseek_launch_surface);
    }

    void applyColors() {
        if (cover == null) return;
        cover.setBackgroundColor(background(activity));
        if (classic && mark != null) {
            mark.getBackground().mutate().setTint(
                AppearancePlugin.themeColor(activity, R.attr.freeseekLaunchInk, R.color.freeseek_launch_ink));
        }
    }

    @Override public void onPageCommitVisible(WebView view, String url) {
        if (cover == null) notifyPage();
    }

    @Override public void onPageLoaded(WebView view) {
        if (cover == null) notifyPage();
    }

    boolean markPaintable() {
        if (cover == null || requested || destroyed) return false;
        requested = true;
        if (restoring) {
            // Remove the HTML mark before releasing the native surface on task recreation.
            webView.evaluateJavascript("window.__FreeSeekStartup && window.__FreeSeekStartup.restoring()",
                ignored -> awaitFrame());
        } else {
            awaitFrame();
        }
        return true;
    }

    private void awaitFrame() {
        if (cover == null || destroyed) return;
        if (!requestVisualState(webView, () -> reveal(false))) {
            DiagnosticsLog.warn(activity, "app", "startup.splash.visual-callback-unavailable", new JSObject());
            reveal(false);
        }
    }

    static boolean requestVisualState(WebView view, Runnable onReady) {
        try {
            view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                @Override public void onComplete(long requestId) {
                    onReady.run();
                }
            });
            return true;
        } catch (IllegalStateException detached) {
            return false;
        }
    }

    private void reveal(boolean timedOut) {
        if (cover == null || destroyed) return;
        var details = new JSObject().put("restoring", restoring).put("classic", classic)
            .put("background", background(activity)).put("paintRequested", requested);
        if (timedOut) DiagnosticsLog.warn(activity, "app", "startup.splash.forced", details);
        else DiagnosticsLog.record(activity, "app", "startup.splash.released", details);
        removeCover();
        notifyPage();
    }

    private void removeCover() {
        main.removeCallbacks(timeout);
        if (cover != null && cover.getParent() instanceof ViewGroup parent) parent.removeView(cover);
        cover = null;
        mark = null;
    }

    void destroy() {
        destroyed = true;
        removeCover();
    }

    private void notifyPage() {
        if (destroyed || !webView.isAttachedToWindow()) return;
        webView.evaluateJavascript(
            "window.__FreeSeekNativeSplashDone=true;" +
            "window.dispatchEvent(new Event('freeseek:native-splash-ended'));",
            null
        );
    }
}

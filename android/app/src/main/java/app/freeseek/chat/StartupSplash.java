package app.freeseek.chat;

import android.content.Context;
import android.content.res.ColorStateList;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import com.getcapacitor.JSObject;
import com.getcapacitor.WebViewListener;

/** Only the chat window owns startup artwork. Icon taps on a running task never reach this code. */
final class StartupSplash extends WebViewListener {
    private static final long FIRST_FRAME_TIMEOUT_MS = 2200;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final long started = SystemClock.elapsedRealtime();
    private final WebView webView;
    private final MainActivity activity;
    private final boolean restoring;
    private final boolean classic;
    private final Runnable timeout = () -> reveal(true);
    private final Runnable finishRestore = this::removeCover;
    private ProgressBar progress;
    private TextView hint;
    private FrameLayout cover;
    private View mark;
    private boolean requested;
    private boolean contentReady;
    private boolean destroyed;

    StartupSplash(WebView webView, MainActivity activity, boolean restoring) {
        this.webView = webView;
        this.activity = activity;
        this.restoring = restoring;
        classic = AppIcons.classic(activity);
        cover = new FrameLayout(activity);
        cover.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        if (restoring) {
            // Let WebView draw under this layer, including on devices that won't raster until
            // the window submits its first frame. A live chat never recreates this layer.
            float density = activity.getResources().getDisplayMetrics().density;
            int side = Math.round(26 * density);
            progress = new ProgressBar(activity);
            cover.addView(progress, new FrameLayout.LayoutParams(side, side, Gravity.CENTER));
            hint = new TextView(activity);
            hint.setTextSize(14);
            hint.setGravity(Gravity.CENTER);
            hint.setTranslationY(36 * density);
            cover.addView(hint, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));
        } else {
            mark = new View(activity);
            mark.setBackgroundResource(artwork(classic));
            int side = Math.round(288 * activity.getResources().getDisplayMetrics().density);
            cover.addView(mark, new FrameLayout.LayoutParams(side, side, Gravity.CENTER));
        }
        applyColors();
        activity.addContentView(cover, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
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
        if (progress != null) {
            int color = AppearancePlugin.themeColor(activity, R.attr.freeseekLaunchInk, R.color.freeseek_launch_ink);
            progress.setIndeterminateTintList(ColorStateList.valueOf(color));
            hint.setTextColor(color);
        }
        if (classic && mark != null) {
            mark.getBackground().mutate().setTint(
                AppearancePlugin.themeColor(activity, R.attr.freeseekLaunchInk, R.color.freeseek_launch_ink));
        }
    }

    @Override public void onPageCommitVisible(WebView view, String url) {
        if (restoring) prepareRestore();
        if (cover == null) notifyPage();
    }

    @Override public void onPageLoaded(WebView view) {
        if (restoring) prepareRestore();
        if (cover == null) notifyPage();
    }

    boolean markPaintable() {
        if (cover == null || requested || destroyed) return false;
        requested = true;
        if (restoring) {
            prepareRestore();
        } else {
            awaitFrame();
        }
        return true;
    }

    private void prepareRestore() {
        if (destroyed || contentReady) return;
        // Loading the launch image says nothing about the restored conversation.
        webView.evaluateJavascript("window.__FreeSeekStartup && window.__FreeSeekStartup.restoring()", value -> {
            if (hint == null || destroyed || value == null || value.length() > 200) return;
            try {
                Object caption = new org.json.JSONTokener(value).nextValue();
                if (caption instanceof String) hint.setText((String) caption);
            } catch (org.json.JSONException ignored) {
                // The startup guard may not have loaded yet.
            }
        });
    }

    void restored() {
        if (!restoring || contentReady || destroyed || cover == null) return;
        contentReady = true;
        awaitFrame();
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
            .put("background", background(activity)).put("paintRequested", requested)
            .put("contentReady", contentReady).put("elapsedMs", SystemClock.elapsedRealtime() - started);
        if (timedOut) DiagnosticsLog.warn(activity, "app", "startup.splash.forced", details);
        else DiagnosticsLog.record(activity, "app", "startup.splash.released", details);
        if (restoring && !timedOut && cover.isShown()) {
            main.removeCallbacks(timeout);
            cover.animate().alpha(0f).setDuration(110).withEndAction(finishRestore).start();
            main.postDelayed(finishRestore, 220);
        } else {
            removeCover();
        }
        notifyPage();
    }

    private void removeCover() {
        main.removeCallbacks(timeout);
        main.removeCallbacks(finishRestore);
        if (cover != null && cover.getParent() instanceof ViewGroup parent) parent.removeView(cover);
        cover = null;
        mark = null;
        progress = null;
        hint = null;
    }

    void destroy() {
        destroyed = true;
        if (cover != null && restoring) cover.animate().cancel();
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

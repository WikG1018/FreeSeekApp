package app.freeseek.chat;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ResultReceiver;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.FrameLayout;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** A separate process and origin with no Capacitor bridge or network routes. */
public final class WorkspacePreviewActivity extends Activity {
    private static final String HOST = "freeseek-preview.invalid";
    static final String PAGE_POLICY = "default-src 'none'; script-src 'self' 'unsafe-inline'; "
        + "style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; "
        + "worker-src 'none'; form-action 'none'; base-uri 'none'";
    private static boolean storageConfigured;
    static boolean showing;
    static final int FRAME_DRAWN = 1;
    static final int LOAD_FAILED = 2;
    private boolean frameReady;
    private boolean failureReported;
    private final long openedAt = android.os.SystemClock.elapsedRealtime();
    private ResultReceiver feedback;
    private File root;
    private WebView page;

    static void configureStorage() {
        if (!storageConfigured && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WebView.setDataDirectorySuffix("workbench-preview");
            storageConfigured = true;
        }
    }
    @Override protected void onStart() { super.onStart(); showing = true; }
    @Override protected void onStop() { showing = false; super.onStop(); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        feedback = getIntent().getParcelableExtra("feedback");
        String id = getIntent().getStringExtra("id");
        String entry = getIntent().getStringExtra("entry");
        if (!WorkspaceFilesPlugin.token(id) || !WorkspaceFilesPlugin.safePath(entry)) { finish(); return; }
        root = new File(new File(getCacheDir(), "project-stage"), id + ".preview");
        if (!new File(root, entry).isFile()) { finish(); return; }
        configureStorage();
        boolean dark = getIntent().getBooleanExtra("dark", false);
        int background = NativePalette.opaque(getIntent().getStringExtra("background"),
            dark ? 0xff151517 : Color.WHITE);
        int foreground = NativePalette.opaque(getIntent().getStringExtra("foreground"),
            dark ? 0xfff9fafb : 0xff0f1115);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setBackgroundDrawable(new ColorDrawable(background));
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        // 对比度强制开关是 API 29 才有的；低版本保持系统默认。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            getWindow().setStatusBarContrastEnforced(false);
            // Keep the platform contrast protection for button navigation, matching WindowEdges.
            getWindow().setNavigationBarContrastEnforced(true);
        }
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setBackgroundColor(background);
        LinearLayout bar = new LinearLayout(this);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        int direction = getIntent().getIntExtra("layoutDirection", getResources().getConfiguration().getLayoutDirection());
        bar.setLayoutDirection(direction);
        TextView back = new TextView(this);
        boolean rtl = direction == android.view.View.LAYOUT_DIRECTION_RTL;
        back.setTextDirection(android.view.View.TEXT_DIRECTION_LTR);
        back.setText(rtl ? "›" : "‹");
        back.setContentDescription(getIntent().getStringExtra("back"));
        back.setTextColor(foreground);
        back.setTextSize(31);
        back.setGravity(Gravity.CENTER);
        back.setFocusable(true);
        back.setClickable(true);
        back.setOnClickListener(view -> finish());
        bar.addView(back, new LinearLayout.LayoutParams(dp(48), dp(48)));
        TextView label = new TextView(this);
        label.setText(getIntent().getStringExtra("label"));
        label.setTextColor(foreground);
        label.setTextSize(17);
        label.setGravity(Gravity.START | Gravity.CENTER_VERTICAL);
        label.setSingleLine(true);
        label.setEllipsize(android.text.TextUtils.TruncateAt.END);
        bar.addView(label, new LinearLayout.LayoutParams(0, dp(32), 1));
        column.addView(bar, new LinearLayout.LayoutParams(-1, dp(52)));
        FrameLayout viewport = new FrameLayout(this);
        TextView status = new TextView(this);
        status.setLayoutDirection(direction);
        status.setText(getIntent().getStringExtra("loading"));
        status.setTextColor(foreground);
        status.setBackgroundColor(background);
        status.setTextSize(14);
        status.setGravity(Gravity.CENTER);
        viewport.addView(status, new FrameLayout.LayoutParams(-1, -1));
        column.addView(viewport, new LinearLayout.LayoutParams(-1, 0, 1));
        ViewCompat.setOnApplyWindowInsetsListener(column, (view, insets) -> {
            Insets safe = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        setContentView(column);
        ViewCompat.requestApplyInsets(column);
        viewport.postOnAnimation(() -> viewport.post(() -> {
            if (isFinishing() || isDestroyed()) return;
            try {
                render(viewport, status, id, entry, background);
            } catch (RuntimeException error) {
                showFailure(viewport, status, "initialize");
            }
        }));
    }

    private void render(FrameLayout viewport, TextView status, String id, String entry, int background) {
        page = new WebView(this) {
            @Override protected void onDraw(android.graphics.Canvas canvas) {
                super.onDraw(canvas);
                if (frameReady) {
                    frameReady = false;
                    postOnAnimation(() -> {
                        if (page != this || status.getVisibility() != android.view.View.VISIBLE) return;
                        status.setVisibility(android.view.View.GONE);
                        reportFrame(FRAME_DRAWN, "draw");
                    });
                }
            }
        };
        page.setBackgroundColor(background);
        page.setOverScrollMode(android.view.View.OVER_SCROLL_NEVER);
        WebSettings settings = page.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setUseWideViewPort(true);
        CookieManager.getInstance().setAcceptCookie(false);
        page.setWebViewClient(new WebViewClient() {
            private boolean failed;
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    failed = true;
                    reportFrame(LOAD_FAILED, "load");
                    status.setText(getIntent().getStringExtra("failed"));
                }
            }
            @Override public void onPageFinished(WebView view, String url) {
                if (!failed && !isFinishing()) {
                    view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long request) {
                            if (failed || isFinishing() || page != view) return;
                            // Keep the loading surface visible until the committed frame has drawn.
                            frameReady = true;
                            view.postInvalidateOnAnimation();
                        }
                    });
                }
            }
            @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                if (page == view) showFailure(viewport, status, "renderer");
                return true;
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !local(request.getUrl());
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!"GET".equals(request.getMethod()) || !local(uri)) return blocked();
                String path = uri.getPath().substring(id.length() + 2);
                if (!WorkspaceFilesPlugin.safePath(path)) return blocked();
                File file = new File(root, path);
                try {
                    if (!file.isFile() || !file.getCanonicalPath().startsWith(root.getCanonicalPath() + File.separator)) {
                        return blocked();
                    }
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    headers.put("Content-Security-Policy", PAGE_POLICY);
                    String lower = path.toLowerCase(Locale.ROOT);
                    String type = lower.endsWith(".html") || lower.endsWith(".htm") ? "text/html"
                            : lower.endsWith(".css") ? "text/css"
                            : lower.endsWith(".mjs") || lower.endsWith(".js") ? "application/javascript"
                            : lower.endsWith(".svg") ? "image/svg+xml" : "text/plain";
                    return new WebResourceResponse(type, "UTF-8", 200, "OK", headers, new FileInputStream(file));
                } catch (Exception error) {
                    return blocked();
                }
            }
            private boolean local(Uri uri) {
                return "https".equals(uri.getScheme()) && HOST.equals(uri.getHost())
                        && uri.getPath() != null && uri.getPath().startsWith("/" + id + "/");
            }
        });
        // 渲染进程客户端是 API 29 才有的；低版本没有这个回调，页面失败时由下面的超时兜底。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            page.setWebViewRenderProcessClient(new android.webkit.WebViewRenderProcessClient() {
                @Override public void onRenderProcessUnresponsive(WebView view, android.webkit.WebViewRenderProcess process) {
                    if (process != null) process.terminate();
                    reportFrame(LOAD_FAILED, "unresponsive");
                    status.setVisibility(android.view.View.VISIBLE);
                    status.setText(getIntent().getStringExtra("failed"));
                }
                @Override public void onRenderProcessResponsive(WebView view, android.webkit.WebViewRenderProcess process) {}
            });
        }
        viewport.addView(page, 0, new FrameLayout.LayoutParams(-1, -1));
        Uri.Builder url = new Uri.Builder().scheme("https").authority(HOST).appendPath(id);
        for (String segment : entry.split("/")) url.appendPath(segment);
        WebView loading = page;
        loading.loadUrl(url.build().toString());
        viewport.postDelayed(() -> {
            if (page == loading && !isFinishing() && !isDestroyed()
                    && status.getVisibility() == android.view.View.VISIBLE) {
                showFailure(viewport, status, "timeout");
            }
        }, 12_000);
    }

    private void reportFrame(int outcome, String stage) {
        if (feedback == null || (outcome == LOAD_FAILED && failureReported)) return;
        if (outcome == LOAD_FAILED) failureReported = true;
        Bundle data = new Bundle();
        data.putString("stage", stage);
        data.putLong("elapsedMs", android.os.SystemClock.elapsedRealtime() - openedAt);
        feedback.send(outcome, data);
    }

    private void showFailure(FrameLayout viewport, TextView status, String stage) {
        reportFrame(LOAD_FAILED, stage);
        if (page != null) {
            viewport.removeView(page);
            page.destroy();
            page = null;
        }
        status.setVisibility(android.view.View.VISIBLE);
        status.setText(getIntent().getStringExtra("failed"));
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private static WebResourceResponse blocked() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not found",
                java.util.Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }
    @Override protected void onDestroy() {
        if (page != null) { page.stopLoading(); page.destroy(); }
        if (isFinishing() && root != null) WorkspaceFilesPlugin.remove(root);
        super.onDestroy();
    }
}

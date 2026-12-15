package app.freeseek.chat;

import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ResultReceiver;
import android.webkit.*;
import java.io.ByteArrayInputStream;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.UUID;
import org.json.JSONObject;

/** Short offline startup check in a separate process. No app bridge, file access or credentials. */
public final class HtmlCheckService extends Service {
    private static final String ENTRY = "https://page-check.invalid/index.html";
    private static final long LOAD_MS = 6000;
    private static final long OBSERVE_MS = 2500;
    // Include time for Android to start the separate preview process and initialize WebView.
    static final long REQUEST_MS = LOAD_MS + OBSERVE_MS + 3000;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private WebView page;
    private String job;
    private ResultReceiver reply;
    private int observed;
    private int latestStart;
    private String stage;
    private final Runnable timeout = () -> {
        stage += "-timeout";
        finish("unavailable", null);
    };

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        latestStart = startId;
        if (intent != null && intent.hasExtra("cancelCapture")) {
            if (job != null && job.equals(intent.getStringExtra("cancelCapture"))) finish("unavailable", null);
            else if (reply == null) stopSelfResult(startId);
            return START_NOT_STICKY;
        }
        ResultReceiver receiver = intent == null ? null : intent.getParcelableExtra("reply");
        if (reply != null) {
            if (receiver != null) receiver.send(0, result("unavailable", null));
            return START_NOT_STICKY;
        }
        reply = receiver;
        job = intent == null ? null : intent.getStringExtra("job");
        observed = 0;
        stage = "prepare";
        final boolean inspectMotion = intent != null && intent.getBooleanExtra("inspectMotion", false);
        String html = intent == null ? null : intent.getStringExtra("html");
        if (reply == null || html == null || html.length() > 256 * 1024 || Build.VERSION.SDK_INT < 28 || WorkspacePreviewActivity.showing) {
            finish("unavailable", null);
            return START_NOT_STICKY;
        }
        try {
            String options = intent.getStringExtra("scene");
            final JSONObject scene = options == null ? null : new JSONObject(options);
            WorkspacePreviewActivity.configureStorage();
            page = new WebView(this);
            WebSettings settings = page.getSettings();
            settings.setJavaScriptEnabled(true);
            settings.setAllowFileAccess(false);
            settings.setAllowContentAccess(false);
            settings.setBlockNetworkLoads(true);
            settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
            settings.setJavaScriptCanOpenWindowsAutomatically(false);
            CookieManager.getInstance().setAcceptCookie(false);
            byte[] bytes = html.getBytes(StandardCharsets.UTF_8);
            final WebView origin = page;
            page.setWebViewClient(new WebViewClient() {
                private boolean inspecting;
                @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                    return true;
                }
                @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                    boolean entry = request.isForMainFrame() && ENTRY.equals(request.getUrl().toString());
                    return new WebResourceResponse("text/html", "UTF-8", entry ? 200 : 404, entry ? "OK" : "Blocked",
                        Collections.singletonMap("Content-Security-Policy", WorkspacePreviewActivity.PAGE_POLICY),
                        new ByteArrayInputStream(entry ? bytes : new byte[0]));
                }
                @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                    if (view == page) {
                        stage = "renderer-gone";
                        finish("unavailable", null);
                    }
                    return true;
                }
                @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                    if (request.isForMainFrame() && page == view) {
                        stage = "load-error";
                        finish("unavailable", null);
                    }
                }
                @Override public void onPageFinished(WebView view, String url) {
                    if (view == page && ENTRY.equals(url) && !inspecting) {
                        inspecting = true;
                        stage = "document";
                        handler.postDelayed(() -> {
                            if (page != view) return;
                            view.evaluateJavascript("!!document.body", value -> {
                                if (page != view) return;
                                if ("true".equals(value) && scene != null) {
                                    stage = "render";
                                    handler.removeCallbacks(timeout);
                                    handler.postDelayed(timeout, 14000);
                                    new SceneCapture(view, handler, reply, scene, () -> page == view,
                                        () -> finish("opened", null), () -> finish("unavailable", null)).run();
                                } else if ("true".equals(value) && inspectMotion) inspectPage(view);
                                else finish("true".equals(value) ? "opened" : "unavailable", null);
                            });
                        }, 250);
                    }
                }
            });
            page.setWebChromeClient(new WebChromeClient() {
                @Override public boolean onConsoleMessage(ConsoleMessage message) {
                    String text = message.message();
                    if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR && text != null && text.startsWith("Uncaught")) {
                        String detail = "Line " + message.lineNumber() + ": " + text.substring(0, Math.min(text.length(), 240));
                        handler.post(() -> { if (page == origin) finish("error", detail); });
                    }
                    return true;
                }
            });
            if (scene == null) {
                page.layout(0, 0, 390, 640);
            } else {
                boolean landscape = scene.optBoolean("landscape");
                int w = landscape ? 640 : 360, h = landscape ? 360 : 640;
                page.setInitialScale(100);
                page.setLayerType(android.view.View.LAYER_TYPE_SOFTWARE, null);
                page.measure(android.view.View.MeasureSpec.makeMeasureSpec(w, android.view.View.MeasureSpec.EXACTLY),
                    android.view.View.MeasureSpec.makeMeasureSpec(h, android.view.View.MeasureSpec.EXACTLY));
                page.layout(0, 0, w, h);
            }
            stage = "load";
            handler.postDelayed(timeout, LOAD_MS);
            page.loadUrl(ENTRY);
        } catch (RuntimeException | org.json.JSONException error) {
            finish("unavailable", null);
        }
        return START_NOT_STICKY;
    }

    private void inspectPage(WebView view) {
        // A slow first navigation must not consume the time needed for pause and resume.
        stage = "observe";
        handler.removeCallbacks(timeout);
        handler.postDelayed(timeout, OBSERVE_MS);
        // Only the bundled observer can define a receipt. It never gains a native interface.
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                getAssets().open("public/static/html-observer.js.txt"), StandardCharsets.UTF_8))) {
            StringBuilder script = new StringBuilder();
            for (String line; (line = reader.readLine()) != null;) script.append(line).append('\n');
            if (script.length() == 0) { finish("opened", null); return; }
            String slot = JSONObject.quote("fs_" + UUID.randomUUID().toString());
            String probe = "(function(){let bits=-1;Object.defineProperty(window," + slot +
                ",{get:()=>bits});const inspect=" + script + ";inspect(f=>{bits=(f.motion?1:0)|(f.paused?2:0)|(f.resumed?4:0)})})()";
            view.evaluateJavascript(probe, ignored -> {
                if (page == view) pollObservation(view, slot);
            });
        } catch (Exception unavailable) {
            finish("opened", null);
        }
    }

    private void pollObservation(WebView view, String slot) {
        handler.postDelayed(() -> {
            if (page != view) return;
            view.evaluateJavascript("window[" + slot + "]", value -> {
                if (page != view) return;
                if (value != null && value.matches("[0-7]")) {
                    observed = Integer.parseInt(value);
                    finish("opened", null);
                } else {
                    pollObservation(view, slot);
                }
            });
        }, 140);
    }

    private static Bundle result(String status, String detail) {
        Bundle data = new Bundle();
        data.putString("status", status);
        if (detail != null) data.putString("detail", detail);
        return data;
    }
    private void finish(String status, String detail) {
        if (reply != null) {
            Bundle data = result(status, detail);
            data.putString("stage", stage);
            if ("opened".equals(status)) data.putInt("observed", observed);
            reply.send(0, data);
        }
        reply = null;
        handler.removeCallbacksAndMessages(null);
        if (page != null) {
            WebView old = page;
            page = null;
            old.destroy();
        }
        stopSelfResult(latestStart);
    }
    @Override public void onDestroy() {
        if (reply != null) finish("unavailable", null);
        super.onDestroy();
    }
}

package app.freeseek.chat;

import static org.junit.Assert.*;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.os.Build;
import android.util.TypedValue;
import android.view.ContextThemeWrapper;
import android.webkit.WebView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.runner.lifecycle.ActivityLifecycleCallback;
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry;
import androidx.test.runner.lifecycle.Stage;
import com.getcapacitor.JSObject;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Collectors;
import java.util.zip.ZipFile;

/** 对实际打包资源和原生桥运行；同一测试可在 Android 10–17 执行。 */
@RunWith(AndroidJUnit4.class)
public class AndroidCompatibilityTest {
    private String evaluate(MainActivity activity, String script) throws Exception {
        CountDownLatch done = new CountDownLatch(1); AtomicReference<String> result = new AtomicReference<>();
        activity.runOnUiThread(() -> activity.getBridge().getWebView().evaluateJavascript(script, value -> { result.set(value); done.countDown(); }));
        assertTrue("JavaScript evaluation timeout", done.await(8, TimeUnit.SECONDS)); return result.get();
    }
    private void awaitTrue(MainActivity activity, String expression) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(25);
        while (System.nanoTime() < deadline) {
            if ("true".equals(evaluate(activity, expression))) { return; }
            Thread.sleep(100);
        }
        fail("WebView condition timed out: " + expression);
    }
    private static String readZipText(ZipFile zip, String name) throws Exception {
        try (var reader = new BufferedReader(new InputStreamReader(
            zip.getInputStream(zip.getEntry(name)), StandardCharsets.UTF_8))) {
            return reader.lines().collect(Collectors.joining("\n"));
        }
    }
    @Test public void launcherDoesNotShowItsOwnSplashOnReturn() throws Exception {
        var app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        var chat = app.getPackageManager().getActivityInfo(new ComponentName(app, MainActivity.class), 0);
        assertEquals(ActivityInfo.LAUNCH_SINGLE_TASK, chat.launchMode);
        assertNotNull(chat.taskAffinity);
        for (Class<?> entry : new Class<?>[]{WhalesLauncher.class, ClassicLauncher.class, MainActivity.class}) {
            var info = app.getPackageManager().getActivityInfo(new ComponentName(app, entry),
                PackageManager.MATCH_DISABLED_COMPONENTS);
            assertEquals("A separate icon task creates a second transition on every tap",
                chat.taskAffinity, info.taskAffinity);
            assertEquals(0, info.flags & (ActivityInfo.FLAG_EXCLUDE_FROM_RECENTS | ActivityInfo.FLAG_NO_HISTORY));
            var theme = app.getResources().newTheme();
            theme.applyStyle(info.getThemeResource(), true);
            var attr = new TypedValue();
            assertTrue(theme.resolveAttribute(android.R.attr.windowDisablePreview, attr, true));
            assertNotEquals(entry.getSimpleName() + " should suppress the starting preview", 0, attr.data);
            if (entry != MainActivity.class) {
                assertEquals(R.style.AppTheme_IconEntry, info.getThemeResource());
                assertTrue(theme.resolveAttribute(android.R.attr.windowIsTranslucent, attr, true));
                assertNotEquals("The system can ignore windowDisablePreview on a launcher tap", 0, attr.data);
            } else {
                assertTrue(theme.resolveAttribute(android.R.attr.windowIsTranslucent, attr, true));
                assertEquals("Only the Android 12+ starting window should be translucent",
                    Build.VERSION.SDK_INT >= 31, attr.data != 0);
            }
        }
    }

    @Test public void splashKeepsWhaleColorsInBothDayAndNightThemes() {
        var app = InstrumentationRegistry.getInstrumentation().getTargetContext();
        for (int mode : new int[]{Configuration.UI_MODE_NIGHT_NO, Configuration.UI_MODE_NIGHT_YES}) {
            var config = new Configuration(app.getResources().getConfiguration());
            config.uiMode = (config.uiMode & ~Configuration.UI_MODE_NIGHT_MASK) | mode;
            var context = app.createConfigurationContext(config);
            int background = mode == Configuration.UI_MODE_NIGHT_YES ? 0xff151517 : 0xffffffff;
            for (int id : new int[]{R.style.AppTheme_IconEntry, R.style.AppTheme_ChatLaunch}) {
                var entry = new ContextThemeWrapper(context, id);
                assertEquals(background, AppearancePlugin.themeColor(entry, android.R.attr.windowBackground,
                    android.R.color.transparent));
                if (Build.VERSION.SDK_INT >= 31) {
                    assertEquals(background, AppearancePlugin.themeColor(entry, android.R.attr.windowSplashScreenBackground,
                        android.R.color.transparent));
                }
            }
            // A user-selected theme can disagree with Android in either direction.
            checkPalette(context, "classic", true, 0xff151517, 0xffadc4ff);
            checkPalette(context, "classic", false, 0xffffffff, 0xff345dcc);
            checkPalette(context, "dawn", false, 0xfff6f1ea, 0xffc8613a);
            checkPalette(context, "dawn", true, 0xff1f1b18, 0xffd9744a);
            checkPalette(context, "dusk", true, 0xff2a2226, 0xffe88a5a);
            checkPalette(context, "firefly", true, 0xff131a17, 0xffd9d36a);
            for (boolean classic : new boolean[]{true, false}) {
                int artwork = StartupSplash.artwork(classic);
                assertEquals(classic ? R.drawable.freeseek_classic_launch : R.drawable.freeseek_launch_mark, artwork);
                // Render the selected resource: a version-specific drawable can tint the right bitmap.
                var art = context.getDrawable(artwork);
                int iconDp = Build.VERSION.SDK_INT >= 26 ? 144 : 288;
                int side = Math.round(iconDp * context.getResources().getDisplayMetrics().density);
                var bitmap = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888);
                art.setBounds(0, 0, side, side);
                art.draw(new Canvas(bitmap));
                int highlights = 0, blue = 0, left = side, right = 0;
                int step = Math.max(1, side / 144);
                for (int y = 0; y < side; y += step) {
                    for (int x = 0; x < side; x += step) {
                        int pixel = bitmap.getPixel(x, y);
                        if (Color.alpha(pixel) < 235) continue;
                        left = Math.min(left, x);
                        right = Math.max(right, x);
                        if (Color.red(pixel) > Color.blue(pixel) + 30) highlights++;
                        if (Color.blue(pixel) > Color.red(pixel) + 40) blue++;
                    }
                }
                bitmap.recycle();
                assertTrue("Missing blue whales", blue > 100);
                float width = (float) (right - left) / side;
                assertTrue("Unexpected whale width " + width, width > 0.28f && width < 0.45f);
                if (classic) assertEquals("Classic splash should stay monochrome", 0, highlights);
                else assertTrue("Lost whale highlights, night mode " + mode, highlights > 20);
            }
        }
    }

    private void checkPalette(android.content.Context system, String style, boolean dark, int surface, int ink) {
        var app = new ContextThemeWrapper(system, AppearancePlugin.windowStyle(style, dark));
        assertEquals(style, surface, StartupSplash.background(app));
        assertEquals(style, ink, AppearancePlugin.themeColor(app, R.attr.freeseekLaunchInk, R.color.freeseek_launch_ink));
    }

    @Test public void recreatingChatRestoresContentWithoutRepeatingTheHomeAnimation() throws Exception {
        var test = InstrumentationRegistry.getInstrumentation();
        var context = test.getTargetContext();
        var intent = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity first = (MainActivity) test.startActivitySync(intent);
        MainActivity replacement = null;
        try {
            awaitTrue(first, "document.readyState==='complete' && !document.documentElement.hasAttribute('data-fs-starting')");
            // On Android 7 a class-only ActivityMonitor can report the outgoing instance.
            // Wait for the replacement in the same task to actually resume before accessing its WebView.
            var lifecycle = ActivityLifecycleMonitorRegistry.getInstance();
            var next = new AtomicReference<MainActivity>();
            var resumed = new CountDownLatch(1);
            int taskId = first.getTaskId();
            ActivityLifecycleCallback observer = (activity, stage) -> {
                if (stage == Stage.RESUMED && activity instanceof MainActivity chat
                        && chat != first && chat.getTaskId() == taskId) {
                    next.set(chat);
                    resumed.countDown();
                }
            };
            lifecycle.addLifecycleCallback(observer);
            try {
                test.runOnMainSync(first::recreate);
                assertTrue("The recreated chat did not resume", resumed.await(15, TimeUnit.SECONDS));
                replacement = next.get();
            } finally {
                lifecycle.removeLifecycleCallback(observer);
            }
            assertNotNull(replacement);
            assertNotSame(first, replacement);
            assertTrue("The previous chat was not destroyed", first.isDestroyed());
            var translucent = new TypedValue();
            assertTrue(replacement.getTheme().resolveAttribute(android.R.attr.windowIsTranslucent, translucent, true));
            assertEquals("The chat window must be opaque after recreation", 0, translucent.data);
            awaitTrue(replacement, "document.readyState==='complete' && !!document.querySelector('[data-fs-app-frame]')"
                + " && document.getElementById('fs-startup').style.display==='none'");
            assertEquals("A restored task must hide the launch artwork before the handoff",
                "true", evaluate(replacement, "document.getElementById('fs-startup-mark').style.display==='none'"));
        } finally {
            test.runOnMainSync(replacement == null ? first::finish : replacement::finish);
        }
    }

    @Test public void aMissingOrLateResumeFrameCannotKeepChatHidden() throws Exception {
        var test = InstrumentationRegistry.getInstrumentation();
        var intent = new Intent(test.getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) test.startActivitySync(intent);
        var probe = new AtomicReference<WebView>();
        var callback = new AtomicReference<WebView.VisualStateCallback>();
        var result = new JSObject();
        var deadlinePassed = new CountDownLatch(1);
        try {
            test.runOnMainSync(() -> {
                WebView web = new WebView(activity) {
                    @Override public void postVisualStateCallback(long id, VisualStateCallback cb) {
                        callback.set(cb);
                    }
                };
                probe.set(web);
                activity.addContentView(web, new android.widget.FrameLayout.LayoutParams(1, 1));
                var cancelled = new JSObject();
                var first = ReturnFrame.resume(web, true, cancelled);
                assertNotNull(first);
                assertNull("Do not query the previous window surface", callback.get());
                assertFalse(first.onPreDraw());
                var late = callback.getAndSet(null);
                assertNotNull(late);
                first.cancel();
                late.onComplete(0);
                assertTrue(first.onPreDraw());
                assertEquals("cancelled", cancelled.optString("resumeFrame"));
                var live = new JSObject();
                var direct = ReturnFrame.resume(web, false, live);
                assertTrue("Normal resume must let the very first draw through", direct.onPreDraw());
                assertNull("Live chat should not wait for the WebView", callback.get());
                assertEquals("direct", live.optString("resumeFrame"));
                direct.cancel();
                var second = ReturnFrame.resume(web, true, result);
                assertNotNull(second);
                assertFalse(second.onPreDraw());
                web.postDelayed(deadlinePassed::countDown, 400);
            });
            assertTrue(deadlinePassed.await(5, TimeUnit.SECONDS));
            test.runOnMainSync(() -> {
                assertEquals("deadline", result.optString("resumeFrame"));
                callback.get().onComplete(0);
                assertEquals("deadline", result.optString("resumeFrame"));
            });
        } finally {
            test.runOnMainSync(() -> {
                WebView web = probe.get();
                if (web != null) {
                    if (web.getParent() instanceof android.view.ViewGroup parent) parent.removeView(web);
                    web.destroy();
                }
                activity.finish();
            });
        }
    }

    private void returnFromHome(MainActivity chat) throws Exception {
        var test = InstrumentationRegistry.getInstrumentation();
        var context = test.getTargetContext();
        var lifecycle = ActivityLifecycleMonitorRegistry.getInstance();
        var stopped = new CountDownLatch(1);
        var resumed = new CountDownLatch(1);
        var otherTask = new AtomicReference<Integer>();
        int taskId = chat.getTaskId();
        ActivityLifecycleCallback observer = (activity, stage) -> {
            if (activity == chat && stage == Stage.STOPPED) stopped.countDown();
            if (activity == chat && stage == Stage.RESUMED) resumed.countDown();
            if (activity instanceof WhalesLauncher && stage == Stage.CREATED && activity.getTaskId() != taskId) {
                otherTask.set(activity.getTaskId());
            }
        };
        lifecycle.addLifecycleCallback(observer);
        try {
            test.runOnMainSync(() -> assertTrue(chat.moveTaskToBack(true)));
            assertTrue("Chat did not enter the background", stopped.await(12, TimeUnit.SECONDS));
            Intent icon = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
            assertNotNull(icon);
            context.startActivity(icon.addFlags(Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED));
            assertTrue("The original chat must resume", resumed.await(15, TimeUnit.SECONDS));
            assertNull("A launcher tap started a separate task", otherTask.get());
            assertEquals(taskId, chat.getTaskId());
            assertEquals("true", evaluate(chat, "window.__iconPage"));
        } finally {
            lifecycle.removeLifecycleCallback(observer);
        }
    }

    @Test public void changingLauncherKeepsChatAndPendingNotificationsAlive() throws Exception {
        var test = InstrumentationRegistry.getInstrumentation();
        var context = test.getTargetContext();
        boolean before = AppIcons.classic(context);
        var manager = context.getPackageManager();
        Intent entry = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .setPackage(context.getPackageName());
        // A class-only monitor can return an activity before its WebView resumes.
        // Wait for the actual chat, not the launcher trampoline or a finishing instance.
        var lifecycle = ActivityLifecycleMonitorRegistry.getInstance();
        var launched = new AtomicReference<MainActivity>();
        var resumed = new CountDownLatch(1);
        ActivityLifecycleCallback observer = (candidate, stage) -> {
            if (stage == Stage.RESUMED && candidate instanceof MainActivity chat
                    && !chat.isFinishing() && !chat.isDestroyed()) {
                launched.set(chat);
                resumed.countDown();
            }
        };
        lifecycle.addLifecycleCallback(observer);
        try {
            context.startActivity(manager.getLaunchIntentForPackage(context.getPackageName()));
            assertTrue("Launcher did not resume chat", resumed.await(15, TimeUnit.SECONDS));
        } finally {
            lifecycle.removeLifecycleCallback(observer);
        }
        MainActivity activity = launched.get();
        assertNotNull("Launcher must enter the real chat", activity);
        String session = "icon-test-" + java.util.UUID.randomUUID();
        try {
            awaitTrue(activity, "document.readyState==='complete' && !!window.Capacitor && !document.documentElement.hasAttribute('data-fs-starting')");
            evaluate(activity, "window.__iconPage=true; Capacitor.addListener('WorkspaceFiles','reminder'," +
                "function(event){window.__iconSession=event.sessionId});");
            returnFromHome(activity);
            var pending = TaskNotifications.open(activity, session, "reply");
            int previous = AppIcons.notification(context);
            for (boolean classic : new boolean[]{!before, before}) {
                test.runOnMainSync(() -> AppIcons.select(activity, classic));
                // Package changes can finish an aliased Activity asynchronously, after the bridge resolved.
                android.os.SystemClock.sleep(2800);
                assertFalse(activity.isFinishing() || activity.isDestroyed());
                assertEquals("true", evaluate(activity, "window.__iconPage"));
                var entries = manager.queryIntentActivities(entry, 0);
                assertEquals(1, entries.size());
                assertEquals((classic ? ClassicLauncher.class : WhalesLauncher.class).getName(),
                    entries.get(0).activityInfo.name);
                assertNotEquals(previous, AppIcons.notification(context));
                previous = AppIcons.notification(context);
                returnFromHome(activity);
                if (classic != before) {
                    pending.send();
                    awaitTrue(activity, "window.__iconSession==='" + session + "'");
                }
            }
        } finally {
            TaskNotifications.forget(context, session);
            test.runOnMainSync(() -> {
                if (AppIcons.classic(context) != before) AppIcons.select(activity, before);
                activity.finish();
            });
        }
    }

    private void verifyNativeDiagnosticArchive(MainActivity activity) throws Exception {
        evaluate(activity, "window.__nativeExport=null;" +
            "Capacitor.nativePromise('Diagnostics','exportStartup'," +
            "{mode:'fallback',phase:'diagnostics',share:true,errorName:'PRIVATE_NATIVE_CANARY'})" +
            ".then(function(r){window.__nativeExport=r.launched;},function(){window.__nativeExport=false;});");
        awaitTrue(activity, "window.__nativeExport===true");
        File[] folders = new File(activity.getCacheDir(), "diagnostic-shares").listFiles();
        assertNotNull(folders);
        File archive = null;
        for (File folder : folders) {
            File[] files = folder.listFiles((dir, name) -> name.matches("freeseek-native-diagnostics-[0-9]+\\.zip"));
            if (files == null) continue;
            for (File file : files) {
                if (archive == null || file.lastModified() > archive.lastModified()) archive = file;
            }
        }
        assertNotNull("The chooser must receive a real diagnostic ZIP", archive);
        try (ZipFile zip = new ZipFile(archive)) {
            assertEquals("native-fallback", new JSONObject(readZipText(zip, "manifest.json")).getString("diagnostic_mode"));
            JSONObject nativeEnv = new JSONObject(readZipText(zip, "environment.json")).getJSONObject("native");
            assertEquals(Build.VERSION.SDK_INT, nativeEnv.getInt("sdk"));
            assertEquals(Build.MODEL, nativeEnv.getString("model"));
            assertTrue(readZipText(zip, "native-events.jsonl").contains("bridge.ready"));
            assertFalse(readZipText(zip, "client-events.jsonl").contains("PRIVATE_NATIVE_CANARY"));
        }
    }
    @Test public void startupAndNativeBridges() throws Exception {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        Intent intent = new Intent(instrumentation.getTargetContext(), MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) instrumentation.startActivitySync(intent);
        try {
            awaitTrue(activity, "!!document.getElementById('root') && document.getElementById('root').childElementCount > 0 && document.getElementById('fs-startup').style.display === 'none'");
            assertEquals("true", evaluate(activity, "typeof Blob.prototype.stream==='function' && typeof Array.prototype.toReversed==='function' && typeof Object.hasOwn==='function' && typeof AbortSignal.prototype.throwIfAborted==='function'"));
            assertEquals("Unexpected inline script in the packaged page", "false",
                evaluate(activity, "(function(){var s=document.createElement('script');" +
                    "s.textContent='window.__unapprovedScriptRan=true';document.head.appendChild(s);" +
                    "s.remove();return !!window.__unapprovedScriptRan;})()"));
            evaluate(activity, "window.__nativeCheck=null; Promise.all([" +
                "Capacitor.nativePromise('Diagnostics','snapshot',{})," +
                "Capacitor.nativePromise('MicPermission','check',{})," +
                "Capacitor.nativePromise('Diagnostics','readEvents',{})" +
                "]).then(function(r){" +
                "var e=r[0].environment; window.__nativeCheck={" +
                "sdk:e.sdk,version:e.version,pageSize:e.pageSizeBytes,mic:typeof r[1].granted==='boolean'," +
                "model:e.model,manufacturer:e.manufacturer,webviewDetected:e.webviewDetected," +
                "webviewVersion:e.webviewVersion,displayWidth:e.display.widthPixels," +
                "processExits:e.collection.processExits,network:e.collection.network," +
                "privateIds:['serial','imei','androidId','fingerprint'].some(function(k){return k in e;})," +
                "nativeLifecycle:r[2].events.some(function(event){return event.event==='bridge.ready' && typeof event.runId==='string';})" +
                "};},function(){window.__nativeCheck={failed:true};});");
            awaitTrue(activity, "window.__nativeCheck!==null");
            String encoded=evaluate(activity, "JSON.stringify(window.__nativeCheck)");
            JSONObject result=new JSONObject(new org.json.JSONArray("["+encoded+"]").getString(0));
            assertFalse(result.optBoolean("failed")); assertEquals(Build.VERSION.SDK_INT,result.getInt("sdk"));
            assertTrue(result.getInt("pageSize") >= 4096);assertTrue(result.getBoolean("mic"));
            assertEquals(Build.MODEL, result.getString("model"));
            assertEquals(Build.MANUFACTURER, result.getString("manufacturer"));
            assertTrue(result.getBoolean("webviewDetected"));
            assertFalse(result.getString("webviewVersion").isEmpty());
            assertTrue(result.getInt("displayWidth") > 0);
            assertEquals(Build.VERSION.SDK_INT >= 30 ? "available" : "unsupported", result.getString("processExits"));
            assertEquals("available", result.getString("network"));
            assertFalse(result.getBoolean("privateIds"));
            assertTrue(result.getBoolean("nativeLifecycle"));
            evaluate(activity, "window.__untrusted=null;Capacitor.nativePromise('Update','get',{url:'https://invalid.example/not-a-release'}).then(function(){window.__untrusted=false;},function(){window.__untrusted=true;});");
            awaitTrue(activity, "window.__untrusted===true");
            evaluate(activity, "window.__invalidSave=null;Capacitor.nativePromise('Backup','create',{fileName:'../bad.zip',size:-1}).then(function(){window.__invalidSave=false;},function(){window.__invalidSave=true;});");
            awaitTrue(activity, "window.__invalidSave===true");
            assertEquals("true",evaluate(activity,"document.documentElement.scrollWidth<=innerWidth+1"));
            awaitTrue(activity, "document.documentElement.style.getPropertyValue('--fs-native-top')!==''");
            // 画布包含状态栏和导航栏。可点击控件使用同一份真实边距。
            final int[] expected = new int[2];
            instrumentation.runOnMainSync(() -> {
                var decor = activity.getWindow().getDecorView();
                var insets = androidx.core.view.ViewCompat.getRootWindowInsets(decor);
                assertNotNull("Window insets must be available", insets);
                var safe = insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.systemBars() | androidx.core.view.WindowInsetsCompat.Type.displayCutout());
                var webView = activity.getBridge().getWebView();
                int[] origin = new int[2], canvas = new int[2];
                decor.getLocationOnScreen(origin); webView.getLocationOnScreen(canvas);
                assertEquals("Canvas starts at top of window", origin[1], canvas[1]);
                assertEquals("Canvas ends at bottom of window", decor.getHeight(), webView.getHeight());
                float density = webView.getResources().getDisplayMetrics().density;
                expected[0] = Math.round(safe.top / density);
                expected[1] = Math.round(safe.bottom / density);
            });
            awaitTrue(activity, "Math.abs(parseFloat(document.documentElement.style.getPropertyValue('--fs-native-top'))-" + expected[0] + ")<=1 && Math.abs(parseFloat(document.documentElement.style.getPropertyValue('--fs-native-bottom'))-" + expected[1] + ")<=1");
            assertEquals("true", evaluate(activity, "(function(){var b=document.querySelector('[aria-controls=mobile-sider]'),t=document.querySelector('textarea');return (!b||b.getBoundingClientRect().top>=" + expected[0] + "-1)&&(!t||t.getBoundingClientRect().bottom<=innerHeight-" + expected[1] + "+1)})()"));
            verifyNativeDiagnosticArchive(activity);
        } finally { activity.runOnUiThread(activity::finish); }
    }

    @Test public void lateStartupPaintDoesNotReuseDestroyedWebView() {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        Intent intent = new Intent(instrumentation.getTargetContext(), MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        MainActivity activity = (MainActivity) instrumentation.startActivitySync(intent);
        try {
            instrumentation.runOnMainSync(() -> {
                int[] requests = {0};
                WebView web = new WebView(activity) {
                    @Override public void postVisualStateCallback(long id, VisualStateCallback callback) {
                        requests[0]++;
                        throw new IllegalStateException("The test WebView is closed");
                    }
                };
                StartupSplash splash = new StartupSplash(web, activity, false);
                splash.destroy();
                web.destroy();
                splash.markPaintable();
                assertEquals("A disposed splash must ignore a queued first-paint request", 0, requests[0]);
                assertFalse(StartupSplash.requestVisualState(web, () -> fail("A closed WebView cannot render")));
                assertEquals(1, requests[0]);
            });
        } finally {
            activity.runOnUiThread(activity::finish);
        }
    }
}

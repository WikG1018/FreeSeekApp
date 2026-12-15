package app.freeseek.chat;

import static org.junit.Assert.*;

import android.os.Looper;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.webkit.JavaScriptReplyProxy;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.MessageHandler;
import com.getcapacitor.PluginCall;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class BridgeLifetimeTest {
    private static PluginCall call(MessageHandler handler, String id) {
        return new PluginCall(handler, "Fixture", id, "test", new JSObject());
    }

    @Test public void backgroundIsLiveButQueuedAndLateRepliesCannotReachDestroyedViews() throws Exception {
        var test = InstrumentationRegistry.getInstrumentation();
        var instance = new AtomicReference<Bridge>();
        var live = Bridge.class.getDeclaredField("msgHandler");
        live.setAccessible(true);
        var closed = MessageHandler.class.getDeclaredField("closed");
        closed.setAccessible(true);
        var proxy = MessageHandler.class.getDeclaredField("javaScriptReplyProxy");
        proxy.setAccessible(true);
        var close = MessageHandler.class.getDeclaredMethod("close");
        close.setAccessible(true);
        try (var scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> instance.set(activity.getBridge()));
            var bridge = instance.get();
            var actual = (MessageHandler) live.get(bridge);
            scenario.moveToState(Lifecycle.State.CREATED);
            assertFalse("Backgrounding must not close the chat", closed.getBoolean(actual));

            // Never replace the running page's real reply channel.
            var calls = new AtomicInteger();
            var legacyCalls = new AtomicInteger();
            var thread = new AtomicReference<Looper>();
            var view = new AtomicReference<WebView>();
            var handler = new AtomicReference<MessageHandler>();
            var constructor = MessageHandler.class.getConstructor(
                Bridge.class, WebView.class, Class.forName("org.apache.cordova.PluginManager"));
            test.runOnMainSync(() -> {
                view.set(new WebView(bridge.getActivity()) {
                    @Override public void evaluateJavascript(String script, ValueCallback<String> callback) {
                        legacyCalls.incrementAndGet();
                    }
                });
                try { handler.set(constructor.newInstance(bridge, view.get(), null)); }
                catch (ReflectiveOperationException e) { throw new AssertionError(e); }
            });
            var channel = handler.get();
            try {
                var fake = new JavaScriptReplyProxy() {
                    @Override public void postMessage(String payload) {
                        thread.set(Looper.myLooper());
                        calls.incrementAndGet();
                    }
                    @Override public void postMessage(byte[] payload) { calls.incrementAndGet(); }
                };
                test.runOnMainSync(() -> {
                    try { proxy.set(channel, fake); }
                    catch (IllegalAccessException e) { throw new AssertionError(e); }
                });
                call(channel, "live").resolve();
                test.runOnMainSync(() -> {});
                assertSame(Looper.getMainLooper(), thread.get());
                assertEquals(1, calls.get());
                test.runOnMainSync(() -> {
                    call(channel, "queued").resolve();
                    try { close.invoke(channel); }
                    catch (ReflectiveOperationException e) { throw new AssertionError(e); }
                });
                call(channel, "late").resolve();
                test.runOnMainSync(() -> {});
                assertNull(proxy.get(channel));
                assertEquals(1, calls.get());
                assertEquals(0, legacyCalls.get());
            } finally {
                test.runOnMainSync(() -> view.get().destroy());
            }
            scenario.moveToState(Lifecycle.State.DESTROYED);
            assertTrue("Activity teardown must close its bridge", closed.getBoolean(actual));
            assertNull(proxy.get(actual));
        }
    }
}

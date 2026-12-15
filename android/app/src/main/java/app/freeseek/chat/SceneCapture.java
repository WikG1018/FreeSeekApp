package app.freeseek.chat;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.webkit.WebView;
import java.io.ByteArrayOutputStream;
import org.json.JSONArray;
import org.json.JSONObject;

/** Only draws the isolated document. No activity, screen capture, shared storage or WebView bridge. */
final class SceneCapture {
    private final WebView page;
    private final Handler handler;
    private final ResultReceiver receiver;
    private final Runnable success, failed;
    private final java.util.function.BooleanSupplier active;
    private final JSONObject config;
    private final boolean video;
    private final int count, interval;
    private long start;
    private int total;

    SceneCapture(WebView page, Handler handler, ResultReceiver receiver, JSONObject config,
                 java.util.function.BooleanSupplier active, Runnable success, Runnable failed) {
        this.active = active;
        this.page = page;
        this.handler = handler;
        this.receiver = receiver;
        this.config = config;
        this.success = success;
        this.failed = failed;
        video = config.optBoolean("video");
        count = video ? Math.min(8, Math.max(1, config.optInt("seconds"))) * 15
            : Math.min(4, Math.max(1, config.optInt("frames")));
        interval = video ? 0 : 420;
    }

    void run() {
        JSONArray commands = config.optJSONArray("actions");
        action(commands == null ? new JSONArray() : commands, 0);
    }

    private void action(JSONArray steps, int index) {
        if (!active.getAsBoolean()) return;
        if (index == steps.length()) {
            start = SystemClock.uptimeMillis();
            take(0);
            return;
        }
        JSONObject step = steps.optJSONObject(index);
        if (index >= 6 || step == null) { failed.run(); return; }
        int x = step.optInt("x", -1), y = step.optInt("y", -1);
        String mode = step.optString("kind");
        if ("scroll".equals(mode)) {
            page.scrollBy(0, Math.max(-2000, Math.min(2000, step.optInt("dy"))));
            handler.postDelayed(() -> action(steps, index + 1), 200);
            return;
        }
        if (x < 0 || y < 0 || x >= page.getWidth() || y >= page.getHeight()) { failed.run(); return; }
        String operation;
        if ("tap".equals(mode)) {
            operation = "el.click();return true;";
        } else if ("type".equals(mode)) {
            String value = step.optString("value");
            if (value.length() > 160) { failed.run(); return; }
            operation = "if(!el.matches('textarea,input:not([type]),input[type=text],input[type=search]'))return false;"
                + "el.value=" + JSONObject.quote(value) + ";el.dispatchEvent(new Event('input',{bubbles:true}));"
                + "el.dispatchEvent(new Event('change',{bubbles:true}));return true;";
        } else { failed.run(); return; }
        page.evaluateJavascript("(function(){const el=document.elementFromPoint(" + x + "*innerWidth/"
            + page.getWidth() + "," + y + "*innerHeight/" + page.getHeight() + ");if(!el)return false;"
            + operation + "})()", result -> {
            if (!active.getAsBoolean()) return;
            if ("true".equals(result)) handler.postDelayed(() -> action(steps, index + 1), 220);
            else failed.run();
        });
    }

    @SuppressWarnings("deprecation")
    private void take(int index) {
        if (!active.getAsBoolean()) return;
        Bitmap bitmap = null;
        try {
            bitmap = Bitmap.createBitmap(page.getWidth(), page.getHeight(), Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            canvas.drawColor(Color.WHITE);
            page.draw(canvas);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!bitmap.compress(video ? Bitmap.CompressFormat.WEBP : Bitmap.CompressFormat.JPEG,
                    video ? 80 : 83, bytes) || bytes.size() > 320_000 || (total += bytes.size()) > 8_000_000) {
                failed.run();
                return;
            }
            Bundle frame = new Bundle();
            frame.putByteArray("frame", bytes.toByteArray());
            frame.putInt("index", index);
            receiver.send(1, frame);
            if (index + 1 >= count) {
                success.run();
            } else {
                long next = start + (video ? (index + 1) * 1000L / 15 : (index + 1) * interval);
                handler.postAtTime(() -> take(index + 1), next);
            }
        } catch (RuntimeException | OutOfMemoryError error) {
            failed.run();
        } finally {
            if (bitmap != null) bitmap.recycle();
        }
    }
}

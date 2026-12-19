package app.freeseek.chat;

import android.accessibilityservice.AccessibilityService;
import android.graphics.Bitmap;
import android.os.Handler;
import android.util.Base64;
import androidx.annotation.RequiresApi;
import java.io.ByteArrayOutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.BiConsumer;

/** One approved window only. Never substitute a capture of the entire display. */
@RequiresApi(34)
final class PhoneVision {
    private static final ExecutorService worker = Executors.newSingleThreadExecutor();
    private PhoneVision() {}

    static void read(AccessibilityService service, int window, Handler main,
                     BiConsumer<String, Boolean> receive) {
        service.takeScreenshotOfWindow(window, worker, new AccessibilityService.TakeScreenshotCallback() {
            @Override public void onSuccess(AccessibilityService.ScreenshotResult result) {
                String jpeg = null;
                try (var buffer = result.getHardwareBuffer()) {
                    Bitmap raw = Bitmap.wrapHardwareBuffer(buffer, result.getColorSpace());
                    if (raw != null) {
                        try { jpeg = encode(raw); } finally { raw.recycle(); }
                    }
                } catch (RuntimeException | OutOfMemoryError unavailable) { /* No image persisted. */ }
                String encoded = jpeg;
                main.post(() -> receive.accept(encoded, false));
            }

            @Override public void onFailure(int code) {
                boolean secure = code == AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW;
                main.post(() -> receive.accept(null, secure));
            }
        });
    }

    private static String encode(Bitmap image) {
        int width = image.getWidth(), height = image.getHeight();
        float scale = Math.min(1f, 1024f / Math.max(width, height));
        Bitmap small = Bitmap.createScaledBitmap(image, Math.max(1, Math.round(width * scale)),
            Math.max(1, Math.round(height * scale)), true);
        try {
            var bytes = new ByteArrayOutputStream();
            if (!small.compress(Bitmap.CompressFormat.JPEG, 80, bytes) || bytes.size() > 512 * 1024) return null;
            return Base64.encodeToString(bytes.toByteArray(), Base64.NO_WRAP);
        } finally { if (small != image) small.recycle(); }
    }
}

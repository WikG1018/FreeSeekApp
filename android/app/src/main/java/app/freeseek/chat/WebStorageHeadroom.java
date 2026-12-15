package app.freeseek.chat;

import android.os.StatFs;
import com.getcapacitor.JSObject;
import java.io.File;

/** Free space on the WebView data volume, independent of the site's advertised quota. */
final class WebStorageHeadroom {
    final long available;
    final long total;
    final long pressure;
    final long reserve;

    WebStorageHeadroom(long available, long total) {
        if (available < 0 || total <= 0 || available > total) throw new IllegalArgumentException("Invalid disk stats");
        this.available = available;
        this.total = total;
        // Chromium's default should_remain_available, not a guaranteed eviction threshold.
        // Keep another 25% of that headroom for normal fluctuations and upcoming writes.
        pressure = Math.min(2L * 1024 * 1024 * 1024, total / 10);
        reserve = pressure + pressure / 4;
    }

    static WebStorageHeadroom read(File directory) {
        StatFs stats = new StatFs(directory.getAbsolutePath());
        return new WebStorageHeadroom(stats.getAvailableBytes(), stats.getTotalBytes());
    }

    boolean allowsBackgroundWrite(long additionalBytes) {
        return additionalBytes >= 0 && additionalBytes <= available - reserve;
    }

    JSObject details() {
        return new JSObject().put("storageFreeBytes", available).put("storageTotalBytes", total)
            .put("pressureBytes", pressure).put("reserveBytes", reserve);
    }
}

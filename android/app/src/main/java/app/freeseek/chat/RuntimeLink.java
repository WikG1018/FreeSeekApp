package app.freeseek.chat;

import android.content.ContentProviderClient;
import android.os.Bundle;
import android.os.RemoteException;
import android.os.SystemClock;
import java.io.IOException;
import java.util.function.Supplier;

/** One signed companion, on the serial device-runtime worker. No job data in diagnostics. */
final class RuntimeLink implements AutoCloseable {
    // Give a cold process time to start without making an already live one wait.
    private static final int[] RETRY_MS = { 180, 400, 800, 1300, 1800 };
    private final Supplier<ContentProviderClient> acquire;
    private final Report report;
    private ContentProviderClient client;

    interface Report {
        void record(String stage, String result, int attempts, long elapsedMs);
    }

    static final class Failure extends IOException {
        final String stage;
        Failure(String reason, String stage, Exception cause) {
            super(reason, cause);
            this.stage = stage;
        }
    }

    RuntimeLink(Supplier<ContentProviderClient> acquire, Report report) {
        this.acquire = acquire;
        this.report = report;
    }

    ContentProviderClient connected() throws IOException {
        if (client == null) throw new Failure("runtime-provider-unavailable", "connection", null);
        return client;
    }

    Bundle invoke(String method, String id) throws Failure {
        long start = SystemClock.elapsedRealtime();
        boolean read = "status".equals(method) || "info".equals(method);
        for (int attempt = 0; ; attempt++) {
            String stage = "connect-" + method;
            boolean called = false;
            Failure failure;
            try {
                if (client == null) client = acquire.get();
                if (client == null) {
                    failure = new Failure("runtime-provider-unavailable", stage, null);
                } else {
                    called = true;
                    stage = "call-" + method;
                    Bundle result = client.call(method, id, null);
                    if (result != null) {
                        if (attempt != 0 || method.equals("info")) {
                            report.record(stage, attempt == 0 ? "connected" : "recovered", attempt + 1,
                                SystemClock.elapsedRealtime() - start);
                        }
                        return result;
                    }
                    failure = new Failure("runtime-interrupted", stage, null);
                }
            } catch (SecurityException denied) {
                close();
                throw new Failure("runtime-provider-denied", stage, denied);
            } catch (IllegalArgumentException invalid) {
                close();
                if (called) throw new Failure("runtime-invalid-request", stage, invalid);
                failure = new Failure("runtime-provider-unavailable", stage, invalid);
            } catch (RemoteException dead) {
                failure = new Failure("runtime-interrupted", stage, dead);
            }
            close();
            long elapsed = SystemClock.elapsedRealtime() - start;
            // A transaction may have executed even if its reply was lost.
            // Never replay submit, cancel or ack. Only reconnect for reads.
            if (!read || attempt >= RETRY_MS.length || elapsed + RETRY_MS[attempt] > 6000 ||
                    Thread.currentThread().isInterrupted()) {
                report.record(stage, failure.getMessage(), attempt + 1, elapsed);
                throw failure;
            }
            if (attempt == 0) report.record(stage, "retrying", 1, elapsed);
            SystemClock.sleep(RETRY_MS[attempt]);
        }
    }

    @Override public void close() {
        if (client != null) {
            client.close();
            client = null;
        }
    }
}

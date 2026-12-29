package app.freeseek.chat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Independent, bounded library snapshots. Chunk rows stay below CursorWindow limits. */
@CapacitorPlugin(name = "AssistantDatabase")
public final class AssistantDatabasePlugin extends Plugin {
    private static final ExecutorService IO = Executors.newSingleThreadExecutor();
    private AssistantSqlStore store;
    private boolean closed;

    @Override protected void handleOnDestroy() {
        IO.execute(() -> {
            closed = true;
            if (store != null) store.close();
        });
    }

    @PluginMethod public void snapshot(PluginCall call) {
        IO.execute(() -> {
            try {
                if (closed) throw new IllegalStateException();
                if (store == null) store = new AssistantSqlStore(getContext());
                call.resolve(store.snapshot(call.getInt("revision", -1), call.getString("value")));
            } catch (Exception error) {
                DiagnosticsLog.error(getContext(), "storage", "assistant.snapshot-failed", error);
                call.reject("Assistant storage unavailable", "DATABASE");
            }
        });
    }
}

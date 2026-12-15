package app.freeseek.chat;

import android.database.sqlite.SQLiteConstraintException;
import android.database.sqlite.SQLiteFullException;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.concurrent.ScheduledThreadPoolExecutor;

@CapacitorPlugin(name = "ChatDatabase")
public final class ChatDatabasePlugin extends Plugin {
    private static final ScheduledThreadPoolExecutor IO = new ScheduledThreadPoolExecutor(1);
    static { IO.setRemoveOnCancelPolicy(true); }
    private ChatSqlStore store;
    private boolean stopped;

    @Override protected void handleOnDestroy() {
        IO.execute(() -> {
            stopped = true;
            if (store != null) store.close();
        });
    }

    @PluginMethod public void request(PluginCall call) {
        IO.execute(() -> {
            try {
                if (stopped) throw new IllegalStateException("Closed chat store");
                if (store == null) store = new ChatSqlStore(getContext().getApplicationContext(), IO);
                call.resolve(store.dispatch(call.getString("tx", ""), call.getData()));
            } catch (ChatSqlStore.Busy busy) {
                call.reject("Chat database is busy", "BUSY");
            } catch (android.database.sqlite.SQLiteDatabaseLockedException |
                     android.database.sqlite.SQLiteTableLockedException locked) {
                call.reject("Chat database temporarily locked", "BUSY");
            } catch (Exception error) {
                String code = error instanceof SQLiteFullException ? "NO_SPACE" :
                    error instanceof SQLiteConstraintException ? "CONSTRAINT" : "DATABASE";
                // SQLite exceptions can contain private row contents or filesystem paths.
                call.reject("Chat database operation failed", code);
            }
        });
    }
}

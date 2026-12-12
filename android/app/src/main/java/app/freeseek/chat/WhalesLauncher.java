package app.freeseek.chat;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.JSObject;

/**
 * Android finishes an activity launched through an alias when the alias is disabled,
 * even with DONT_KILL_APP. Keep both switchable components out of the live chat.
 */
public class WhalesLauncher extends Activity {
    @Override public final void onCreate(Bundle state) {
        super.onCreate(state);
        DiagnosticsLog.record(this, "app", "launcher.opened",
            new JSObject().put("classic", this instanceof ClassicLauncher));
        // Always use an explicit, clean intent. Only TaskNotifications can route to a session.
        startActivity(new Intent(this, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION));
        finish();
    }
}

package app.freeseek.chat;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import com.getcapacitor.JSObject;

/**
 * The launcher and the chat must share a task. On an ordinary icon tap Android then
 * brings the task to the front without creating this activity again. Only the entry
 * component is switchable: disabling an alias of the live chat can finish the chat.
 */
public class WhalesLauncher extends Activity {
    @Override public final void onCreate(Bundle state) {
        super.onCreate(state);
        DiagnosticsLog.record(this, "app", "launcher.opened", new JSObject()
            .put("classic", this instanceof ClassicLauncher).put("taskRoot", isTaskRoot()));
        // A previous activity may be finishing. Let singleTask find or create the chat
        // with a clean intent rather than assuming a non-root entry has a live chat.
        startActivity(new Intent(this, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION));
        finish();
    }
}

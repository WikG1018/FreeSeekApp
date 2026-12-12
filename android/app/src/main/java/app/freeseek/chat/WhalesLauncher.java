package app.freeseek.chat;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import androidx.core.splashscreen.SplashScreen;

/**
 * Android finishes an activity launched through an alias when the alias is disabled,
 * even with DONT_KILL_APP. Keep both switchable components out of the live chat.
 */
public class WhalesLauncher extends Activity {
    @Override public final void onCreate(Bundle state) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        super.onCreate(state);
        splash.setKeepOnScreenCondition(() -> true);
        // Always use an explicit, clean intent. Only TaskNotifications can route to a session.
        startActivity(new Intent(this, MainActivity.class)
            .setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION));
        // Before Android 12, finishing now can briefly reveal the launcher wallpaper.
        // noHistory removes this activity once the chat window has actually covered it.
        if (android.os.Build.VERSION.SDK_INT >= 31) finish();
    }
}

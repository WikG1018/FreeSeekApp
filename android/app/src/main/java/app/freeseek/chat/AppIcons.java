package app.freeseek.chat;

import android.app.Activity;
import android.app.ActivityManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.graphics.BitmapFactory;
import android.os.Build;
import java.util.Arrays;

/** The enabled launcher is authoritative, including after a WebView storage reset. */
final class AppIcons {
    private static final int DEFAULT = PackageManager.COMPONENT_ENABLED_STATE_DEFAULT;
    private static final int ENABLED = PackageManager.COMPONENT_ENABLED_STATE_ENABLED;
    private static final int DISABLED = PackageManager.COMPONENT_ENABLED_STATE_DISABLED;
    private static final int KEEP_RUNNING = PackageManager.DONT_KILL_APP;
    private static Boolean cached;

    private static ComponentName launcher(Context context, boolean classic) {
        return new ComponentName(context, classic ? ClassicLauncher.class : WhalesLauncher.class);
    }

    static synchronized boolean classic(Context context) {
        if (cached != null) return cached;
        try {
            PackageManager pm = context.getPackageManager();
            boolean classic = pm.getComponentEnabledSetting(launcher(context, true)) == ENABLED;
            // On older systems the process may have stopped between the two launcher writes.
            if (classic && pm.getComponentEnabledSetting(launcher(context, false)) != DISABLED) {
                pm.setComponentEnabledSetting(launcher(context, true), DEFAULT, KEEP_RUNNING);
                classic = false;
            }
            cached = classic;
            return classic;
        } catch (RuntimeException ignored) {
            // An unavailable launcher service must not prevent startup or background replies.
            return false;
        }
    }

    static synchronized void select(Activity activity, boolean classic) {
        PackageManager pm = activity.getPackageManager();
        ComponentName next = launcher(activity, classic);
        ComponentName previous = launcher(activity, !classic);
        int nextState = classic ? ENABLED : DEFAULT;
        int previousState = classic ? DISABLED : DEFAULT;
        if (Build.VERSION.SDK_INT >= 33) {
            pm.setComponentEnabledSettings(Arrays.asList(
                new PackageManager.ComponentEnabledSetting(next, nextState, KEEP_RUNNING),
                new PackageManager.ComponentEnabledSetting(previous, previousState, KEEP_RUNNING)));
        } else {
            // Install the new entry before hiding the old one. Never disable the app itself.
            int original = pm.getComponentEnabledSetting(next);
            pm.setComponentEnabledSetting(next, nextState, KEEP_RUNNING);
            try {
                pm.setComponentEnabledSetting(previous, previousState, KEEP_RUNNING);
            } catch (RuntimeException failure) {
                pm.setComponentEnabledSetting(next, original, KEEP_RUNNING);
                throw failure;
            }
        }
        cached = classic;
        updateRecents(activity);
    }

    static int notification(Context context) {
        return classic(context) ? R.drawable.freeseek_classic_notification : R.drawable.freeseek_notification_mark;
    }

    @SuppressWarnings("deprecation")
    static void updateRecents(Activity activity) {
        int launcher = classic(activity) ? R.mipmap.ic_classic : R.mipmap.ic_launcher;
        String name = activity.getString(R.string.app_name);
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                activity.setTaskDescription(new ActivityManager.TaskDescription.Builder()
                    .setLabel(name).setIcon(launcher)
                    .setBackgroundColor(StartupSplash.background(activity)).build());
            } else if (Build.VERSION.SDK_INT >= 28) {
                activity.setTaskDescription(new ActivityManager.TaskDescription(name, launcher, 0));
            } else {
                int png = classic(activity) ? R.mipmap.ic_classic_foreground : R.mipmap.ic_launcher_foreground;
                activity.setTaskDescription(new ActivityManager.TaskDescription(name,
                    BitmapFactory.decodeResource(activity.getResources(), png)));
            }
        } catch (RuntimeException ignored) {
            // Some launchers own the recents artwork.
        }
    }
}

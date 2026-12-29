package app.freeseek.chat;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;

/** Presents the current phase of user-started work without sharing conversation content. */
final class LiveTaskProgress {
    private static final String PREFERENCES = "freeseek-notification-preferences";
    private static final String ENABLED = "live-progress";
    private static final String REPLY = "reply";
    private static final String GOAL = "goal";
    static final long REFRESH_INTERVAL_MS = 750L;

    enum Phase {
        WAITING(R.string.fs_waiting, R.string.fs_live_waiting),
        THINKING(R.string.fs_thinking, R.string.fs_live_thinking),
        ATTACHMENTS(R.string.fs_attachments, R.string.fs_live_attachments),
        COMPRESSING(R.string.fs_compressing, R.string.fs_live_compressing),
        SEARCHING(R.string.fs_searching, R.string.fs_live_searching),
        READING(R.string.fs_reading, R.string.fs_live_reading),
        WORKING(R.string.fs_working, R.string.fs_live_working),
        SAVING(R.string.fs_saving, R.string.fs_live_saving),
        WRITING(R.string.fs_writing, R.string.fs_live_writing);

        final int chip, detail;

        Phase(int chip, int detail) {
            this.chip = chip;
            this.detail = detail;
        }

        static Phase fromWire(String key) {
            if (key == null) return null;
            return switch (key) {
                case "waiting" -> WAITING;
                case "thinking" -> THINKING;
                case "attachments" -> ATTACHMENTS;
                case "compressing" -> COMPRESSING;
                case "searching" -> SEARCHING;
                case "reading" -> READING;
                case "working", "tool-input" -> WORKING;
                case "saving" -> SAVING;
                case "writing" -> WRITING;
                default -> null;
            };
        }
    }

    record State(Phase phase, int step, int total) {
        static State of(Phase phase, int step, int total) {
            boolean hasStep = step > 0 && step <= total && total <= 999;
            return new State(phase, hasStep ? step : 0, hasStep ? total : 0);
        }

        State withPhase(Phase next) { return new State(next, step, total); }

        String chip(android.content.res.Resources ui) {
            return step > 0 ? step + "/" + total : ui.getString(phase.chip);
        }

        String detail(android.content.res.Resources ui) {
            String action = ui.getString(phase.detail);
            return step == 0 ? action : ui.getString(R.string.fs_live_steps, step, total, action);
        }
    }

    static final State WAITING = State.of(Phase.WAITING, 0, 0);
    static final State WORKING = State.of(Phase.WORKING, 0, 0);

    private LiveTaskProgress() {}

    static boolean supported() {
        return Build.VERSION.SDK_INT >= 36 && Build.VERSION.SDK_INT_FULL >= Build.VERSION_CODES_FULL.BAKLAVA_1;
    }

    static boolean enabled(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE).getBoolean(ENABLED, true);
    }

    static boolean saveEnabled(Context context, boolean enabled) {
        SharedPreferences preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
        boolean previous = preferences.getBoolean(ENABLED, true);
        if (previous == enabled || preferences.edit().putBoolean(ENABLED, enabled).commit()) return true;
        preferences.edit().putBoolean(ENABLED, previous).apply();
        return false;
    }

    static boolean permitted(Context context) {
        if (!supported() || !TaskNotifications.permitted(context)) return false;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        try { return manager != null && manager.canPostPromotedNotifications(); }
        catch (SecurityException unavailable) { return false; }
    }

    static boolean canShow(Context context) {
        return supported() && enabled(context) && permitted(context);
    }

    static void refreshNotifications() {
        BackgroundReplyService.presentationChanged();
        AgentGoalService.presentationChanged();
    }

    static void decorate(Context context, Notification.Builder builder, State state,
                         android.content.res.Resources ui, String workId, boolean goal) {
        if (!supported()) return;
        String owner = goal ? GOAL : REPLY;
        Intent dismiss = new Intent(context, DismissReceiver.class)
            .setData(Uri.parse("freeseek-progress:" + owner + ":" + workId))
            .putExtra("owner", owner)
            .putExtra("work", workId);
        builder.setContentText(state.detail(ui))
            .setStyle(new Notification.ProgressStyle().setProgressIndeterminate(true))
            .setShortCriticalText(state.chip(ui))
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .setRequestPromotedOngoing(true)
            .setDeleteIntent(PendingIntent.getBroadcast(context, 0, dismiss, PendingIntent.FLAG_IMMUTABLE));
    }

    public static final class DismissReceiver extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String work = intent.getStringExtra("work");
            String owner = intent.getStringExtra("owner");
            if (REPLY.equals(owner)) BackgroundReplyService.dismissProgress(work);
            if (GOAL.equals(owner)) AgentGoalService.dismissProgress(work);
        }
    }
}

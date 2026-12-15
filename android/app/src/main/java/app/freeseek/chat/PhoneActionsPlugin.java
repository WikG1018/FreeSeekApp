package app.freeseek.chat;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.provider.AlarmClock;
import android.provider.CalendarContract;
import android.provider.Settings;
import android.view.WindowManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

/** User-approved handoff. The model cannot supply an Intent, package, URI scheme or flags. */
@CapacitorPlugin(name = "PhoneActions")
public final class PhoneActionsPlugin extends Plugin {
    private final Handler ui = new Handler(Looper.getMainLooper());
    private PluginCall pending;
    private AlertDialog prompt;
    private boolean running;
    private final Runnable timeout = () -> finish("cancelled");

    record Proposal(Intent intent, String title, String preview) {}

    private static String field(JSONObject args, String key, int limit) {
        String text = args.optString(key, "").trim();
        if (text.isEmpty() || text.length() > limit || text.matches("(?s).*[\\p{Cf}\\x00-\\x08\\x0b-\\x1f].*")) {
            throw new IllegalArgumentException();
        }
        return text;
    }

    static Proposal describe(JSONObject input, boolean zh) {
        String action = input.optString("action");
        switch (action) {
            case "open_app":
                return new Proposal(null, zh ? "选择要打开的应用" : "Choose an app to open",
                    field(input, "text", 60));
            case "map": {
                String place = field(input, "text", 200);
                return new Proposal(new Intent(Intent.ACTION_VIEW, Uri.parse("geo:0,0?q=" + Uri.encode(place))),
                    zh ? "在地图中搜索" : "Search in Maps", place);
            }
            case "dial": {
                String number = field(input, "text", 24);
                if (!number.matches("\\+?[0-9]{3,20}")) throw new IllegalArgumentException();
                return new Proposal(new Intent(Intent.ACTION_DIAL, Uri.fromParts("tel", number, null)),
                    zh ? "打开拨号盘" : "Open dialer", number);
            }
            case "share_text": {
                String text = field(input, "text", 2000);
                Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
                return new Proposal(Intent.createChooser(send, null), zh ? "选择应用分享文字" : "Share text via…", text);
            }
            case "calendar": {
                String title = field(input, "text", 100);
                long start = input.optLong("start_ms");
                int minutes = input.optInt("minutes", 60);
                if (start <= 0 || start > 4102444800000L || minutes < 1 || minutes > 1440) throw new IllegalArgumentException();
                Intent edit = new Intent(Intent.ACTION_INSERT, CalendarContract.Events.CONTENT_URI)
                    .putExtra(CalendarContract.EXTRA_EVENT_BEGIN_TIME, start)
                    .putExtra(CalendarContract.EXTRA_EVENT_END_TIME, start + 60_000L * minutes)
                    .putExtra(CalendarContract.Events.TITLE, title);
                return new Proposal(edit, zh ? "在日历中拟新建日程" : "Draft calendar event",
                    title + "\n" + java.text.DateFormat.getDateTimeInstance().format(new java.util.Date(start))
                    + " · " + minutes + (zh ? " 分钟" : " min"));
            }
            case "alarm": {
                int hour = input.optInt("hour", -1), minute = input.optInt("minute", -1);
                if (hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new IllegalArgumentException();
                return new Proposal(new Intent(AlarmClock.ACTION_SET_ALARM)
                    .putExtra(AlarmClock.EXTRA_HOUR, hour).putExtra(AlarmClock.EXTRA_MINUTES, minute)
                    .putExtra(AlarmClock.EXTRA_SKIP_UI, false), zh ? "设置闹钟" : "Set alarm",
                    String.format(Locale.ROOT, "%02d:%02d", hour, minute));
            }
            case "timer": {
                int seconds = input.optInt("seconds");
                if (seconds < 1 || seconds > 86400) throw new IllegalArgumentException();
                return new Proposal(new Intent(AlarmClock.ACTION_SET_TIMER)
                    .putExtra(AlarmClock.EXTRA_LENGTH, seconds).putExtra(AlarmClock.EXTRA_SKIP_UI, false),
                    zh ? "设置倒计时" : "Set timer", seconds + (zh ? " 秒" : " seconds"));
            }
            case "bluetooth":
                return new Proposal(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS), zh ? "打开蓝牙设置" : "Open Bluetooth settings", "");
            case "display":
                return new Proposal(new Intent(Settings.ACTION_DISPLAY_SETTINGS), zh ? "打开显示设置" : "Open display settings", "");
            case "sound":
                return new Proposal(new Intent(Settings.ACTION_SOUND_SETTINGS), zh ? "打开声音设置" : "Open sound settings", "");
            case "sms_draft": {
                String to = field(input, "number", 24);
                if (!to.matches("\\+?[0-9]{3,20}")) throw new IllegalArgumentException();
                String text = field(input, "text", 1000);
                return new Proposal(new Intent(Intent.ACTION_SENDTO, Uri.fromParts("smsto", to, null))
                    .putExtra("sms_body", text), zh ? "填写短信草稿" : "Draft a text message", to + "\n\n" + text);
            }
            case "wifi":
                return new Proposal(new Intent(Settings.ACTION_WIFI_SETTINGS), zh ? "打开 Wi-Fi 设置" : "Open Wi-Fi settings", "");
            default:
                throw new IllegalArgumentException();
        }
    }

    private void finish(String status) {
        PluginCall call = pending;
        pending = null;
        running = false;
        ui.removeCallbacks(timeout);
        if (prompt != null) { prompt.dismiss(); prompt = null; }
        if (call != null) call.resolve(new JSObject().put("status", status));
    }

    private boolean active() {
        var activity = getActivity();
        return activity != null && !activity.isFinishing() && !activity.isDestroyed() &&
            getBridge().getWebView().isShown() && activity.getLifecycle().getCurrentState()
                .isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED);
    }

    private void launch(Intent intent) {
        if (pending == null || !active()) { finish("cancelled"); return; }
        try {
            getActivity().startActivity(intent);
            finish("opened");
        } catch (RuntimeException error) { finish("unavailable"); }
    }

    private AlertDialog.Builder builder() {
        var activity = getActivity();
        int surface = AppearancePlugin.themeColor(activity, android.R.attr.windowBackground, R.color.freeseek_launch_surface);
        boolean night = android.graphics.Color.red(surface) < 128;
        return new AlertDialog.Builder(activity, night ? android.R.style.Theme_Material_Dialog_Alert
            : android.R.style.Theme_Material_Light_Dialog_Alert);
    }

    private void show(AlertDialog.Builder builder) {
        prompt = builder.setOnCancelListener(dialog -> finish("cancelled")).create();
        prompt.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        prompt.show();
        prompt.getWindow().getDecorView().setFilterTouchesWhenObscured(true);
        int ink = AppearancePlugin.themeColor(getActivity(), R.attr.freeseekLaunchInk, R.color.freeseek_launch_ink);
        int surface = AppearancePlugin.themeColor(getActivity(), android.R.attr.windowBackground, R.color.freeseek_launch_surface);
        var sheet = new android.graphics.drawable.GradientDrawable();
        sheet.setColor(surface);
        sheet.setCornerRadius(getContext().getResources().getDisplayMetrics().density * 22);
        prompt.getWindow().setBackgroundDrawable(sheet);
        prompt.getWindow().setLayout(Math.min((int) (420 * getContext().getResources().getDisplayMetrics().density),
            Math.round(getContext().getResources().getDisplayMetrics().widthPixels * .90f)), -2);
        for (int which : new int[]{AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE}) {
            var button = prompt.getButton(which);
            if (button != null) { button.setTextColor(ink); button.setAllCaps(false); }
        }
    }

    private boolean allowed() {
        return getContext().getSharedPreferences("phone-assist", 0).getBoolean("disclosed", false);
    }

    private void settle(PluginCall call) {
        call.resolve(new JSObject().put("ready", PhoneAssistService.current() != null)
            .put("consent", allowed()));
    }

    @PluginMethod public void assistStatus(PluginCall call) {
        ui.post(() -> settle(call));
    }

    @PluginMethod public void setAssist(PluginCall call) {
        ui.post(() -> {
            boolean enable = Boolean.TRUE.equals(call.getBoolean("enabled", false));
            if (enable && (!active() || pending != null || !getActivity().hasWindowFocus())) {
                call.reject("Open FreeSeek to enable this feature");
                return;
            }
            getContext().getSharedPreferences("phone-assist", 0).edit().putBoolean("disclosed", enable).apply();
            var service = PhoneAssistService.current();
            if (!enable) {
                stopPending();
                if (service != null) service.disableSelf();
            } else if (service == null) {
                try {
                    getActivity().startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
                } catch (RuntimeException ignored) {
                    call.reject("Accessibility settings unavailable");
                    return;
                }
            }
            settle(call);
        });
    }

    private void startFlow(PluginCall call, Intent intent, PhoneFlow flow, boolean zh) {
        if (pending != call || !active()) { finish("cancelled"); return; }
        var service = PhoneAssistService.current();
        if (service == null || !allowed()) { finish("permission"); return; }
        String job = call.getString("job", "");
        if (job.isEmpty()) { finish("invalid"); return; }
        ui.removeCallbacks(timeout);
        running = true;
        try {
            if (!service.start(job, intent.getComponent().getPackageName(), flow, zh,
                status -> { if (pending == call) finish(status); })) {
                if (pending == call) finish("unavailable");
                return;
            }
            getActivity().startActivity(intent);
            notifyListeners("assistStarted", new JSObject().put("job", job));
        } catch (RuntimeException unavailable) {
            service.cancel(job);
            if (pending == call) finish("unavailable");
        }
    }

    private void chooseApp(PluginCall call, String suggestion, PhoneFlow flow, boolean zh) {
        Activity activity = getActivity();
        var manager = activity.getPackageManager();
        Intent launcher = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
        // App names are only matched on this phone. Do the package work away from the UI thread.
        getBridge().execute(() -> {
            try {
                var home = manager.resolveActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0);
                var names = new java.util.IdentityHashMap<ResolveInfo, String>();
                List<ResolveInfo> apps = new ArrayList<>();
                for (var app : manager.queryIntentActivities(launcher, 0)) {
                    var item = app.activityInfo;
                    if (!item.exported || activity.getPackageName().equals(item.packageName)) continue;
                    String label = app.loadLabel(manager).toString().replaceAll("[\\p{Cc}\\p{Cf}]", "").trim();
                    if (flow != null && (PhoneFlow.restricted(item.packageName, label) ||
                        (home != null && item.packageName.equals(home.activityInfo.packageName)))) continue;
                    names.put(app, label);
                    apps.add(app);
                }
                String hint = suggestion.toLowerCase(Locale.ROOT);
                apps.sort(Comparator.comparingInt((ResolveInfo a) -> names.get(a).equalsIgnoreCase(hint) ? 0 :
                    names.get(a).toLowerCase(Locale.ROOT).contains(hint) ? 1 : 2)
                    .thenComparing(names::get, String.CASE_INSENSITIVE_ORDER));
                ui.post(() -> {
                    if (pending != call) return;
                    if (!active() || apps.isEmpty()) { finish("unavailable"); return; }
                    String[] labels = new String[apps.size()];
                    for (int i = 0; i < apps.size(); i++) {
                        ResolveInfo app = apps.get(i);
                        labels[i] = names.get(app) + "\n" + app.activityInfo.packageName;
                    }
                    try {
                        var picker = new PhonePicker(activity, suggestion, flow, zh, labels);
                        show(builder().setView(picker.layout)
                            .setNegativeButton(zh ? "取消" : "Cancel", (dialog, which) -> finish("cancelled"))
                            .setPositiveButton(flow != null ? (zh ? "开始这次任务" : "Start task") : (zh ? "打开应用" : "Open app"),
                                (dialog, which) -> {
                                    if (pending != call || picker.selected < 0) return;
                                    var item = apps.get(picker.selected).activityInfo;
                                    Intent intent = new Intent(launcher).setClassName(item.packageName, item.name);
                                    if (flow == null) launch(intent);
                                    else startFlow(call, intent, flow, zh);
                                }));
                        picker.attach(prompt.getButton(AlertDialog.BUTTON_POSITIVE));
                    } catch (RuntimeException failure) { finish("unavailable"); }
                });
            } catch (RuntimeException failure) {
                ui.post(() -> { if (pending == call) finish("unavailable"); });
            }
        });
    }

    @PluginMethod public void request(PluginCall call) {
        ui.post(() -> {
            if (pending != null || !active() || !getActivity().hasWindowFocus()) {
                call.resolve(new JSObject().put("status", "unavailable"));
                return;
            }
            pending = call;
            try {
                boolean zh = Boolean.TRUE.equals(call.getBoolean("chinese", false));
                String cancel = zh ? "取消" : "Cancel";
                ui.postDelayed(timeout, 120000);
                if (Boolean.TRUE.equals(call.getBoolean("assist", false))) {
                    if (!allowed() || PhoneAssistService.current() == null) { finish("permission"); return; }
                    var flow = PhoneFlow.parse(call.getObject("input"));
                    chooseApp(call, flow.app, flow, zh);
                    return;
                }
                Proposal item = describe(call.getObject("input"), zh);
                if (item.intent() == null) { chooseApp(call, item.preview(), null, zh); return; }
                show(builder().setTitle(item.title())
                    .setMessage(item.preview() + (item.preview().isEmpty() ? "" : "\n\n") +
                        (zh ? "由 Agent 提议。请核对本次操作，确认后交给系统处理。" :
                              "Requested by Agent. Check this action before handing it to Android."))
                    .setNegativeButton(cancel, (dialog, which) -> finish("cancelled"))
                    .setPositiveButton(zh ? "允许这一次" : "Allow once", (dialog, which) -> launch(item.intent())));
            } catch (RuntimeException error) { finish("invalid"); }
        });
    }

    private void stopPending() {
        var service = PhoneAssistService.current();
        if (running && pending != null && service != null) service.cancel(pending.getString("job", ""));
        if (pending != null) finish("cancelled");
    }

    @PluginMethod public void cancel(PluginCall call) {
        ui.post(() -> {
            if (pending != null && pending.getString("job", "").equals(call.getString("job"))) stopPending();
            call.resolve();
        });
    }

    @Override protected void handleOnPause() { if (!running) finish("cancelled"); }
    @Override protected void handleOnDestroy() { stopPending(); }
}

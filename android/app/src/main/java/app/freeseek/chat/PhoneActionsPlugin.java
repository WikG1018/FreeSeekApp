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
    private PhoneRoute route;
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
                return new Proposal(null, zh ? "打开应用" : "Open app",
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

    private void finish(String status) { finish(status, null); }

    private void finish(String status, org.json.JSONArray articles) {
        PluginCall call = pending;
        PhoneRoute completed = route;
        route = null;
        pending = null;
        running = false;
        ui.removeCallbacks(timeout);
        if (prompt != null) { prompt.dismiss(); prompt = null; }
        if (call != null) {
            DiagnosticsLog.record(getContext(), "chat", "phone.request.finished", new JSObject()
                .put("assist", call.getBoolean("assist", false)).put("status", status));
            var result = new JSObject().put("status", status);
            if (articles != null) result.put("articles", articles);
            if (completed != null && completed.multi() && completed.reports.length() == completed.stops.size() &&
                    PhoneRoute.advance(status)) result.put("reports", completed.reports);
            call.resolve(result);
        }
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

    private PhoneAccess access() { return new PhoneAccess(getContext()); }

    private boolean enabledInSystem() {
        try {
            var manager = getContext().getSystemService(android.view.accessibility.AccessibilityManager.class);
            for (var service : manager.getEnabledAccessibilityServiceList(
                    android.accessibilityservice.AccessibilityServiceInfo.FEEDBACK_ALL_MASK)) {
                var info = service.getResolveInfo().serviceInfo;
                if (getContext().getPackageName().equals(info.packageName) &&
                        PhoneAssistService.class.getName().equals(info.name)) return true;
            }
        } catch (RuntimeException ignored) { /* Connected service is still authoritative. */ }
        return false;
    }

    private void settle(PluginCall call) {
        var prefs = access();
        boolean ready = PhoneAssistService.current() != null;
        var state = new JSObject().put("ready", ready).put("systemEnabled", ready || enabledInSystem())
            .put("consent", prefs.consent()).put("automatic", prefs.automatic())
            .put("hasChats", prefs.hasChats()).put("vision", android.os.Build.VERSION.SDK_INT >= 34)
            .put("notices", androidx.core.app.NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
        DiagnosticsLog.record(getContext(), "settings", "phone.service.status", state);
        call.resolve(state);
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
            var service = PhoneAssistService.current();
            if (!enable) {
                access().consent(false);
                stopPending();
                if (service != null) {
                    try { service.disableSelf(); } catch (RuntimeException ignored) { /* Grant already cleared. */ }
                }
            } else if (service == null) {
                try {
                    getActivity().startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
                } catch (RuntimeException ignored) {
                    DiagnosticsLog.warn(getContext(), "settings", "phone.settings.unavailable", new JSObject());
                    try { getActivity().startActivity(new Intent(Settings.ACTION_SETTINGS)); }
                    catch (RuntimeException unavailable) { call.reject("Accessibility settings unavailable"); return; }
                }
            }
            if (enable) access().consent(true);
            settle(call);
        });
    }

    @PluginMethod public void setAutomatic(PluginCall call) {
        ui.post(() -> {
            boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
            if (enabled && (!active() || pending != null || !getActivity().hasWindowFocus()
                    || !access().consent() || PhoneAssistService.current() == null)) {
                call.reject("Open assistance settings first");
                return;
            }
            if (!enabled) stopPending();
            access().automatic(enabled);
            settle(call);
        });
    }

    @PluginMethod public void forgetAccess(PluginCall call) {
        ui.post(() -> {
            String chat = call.getString("chat");
            if (pending != null && (chat == null || chat.equals(pending.getString("chat")))) stopPending();
            access().forget(chat);
            call.resolve();
        });
    }

    @PluginMethod public void seeResult(PluginCall call) {
        ui.post(() -> {
            var service = PhoneAssistService.current();
            if (running && pending != null && service != null && pending.getString("job","").equals(call.getString("job"))) {
                service.decision(call.getString("job"), call.getInt("frame", -1), call.getString("choice", ""), call.getString("visual", ""));
            }
            call.resolve();
        });
    }

    private boolean useVision(PluginCall call) {
        return android.os.Build.VERSION.SDK_INT >= 34 && Boolean.TRUE.equals(call.getBoolean("vision", false));
    }

    private String readerScope(PluginCall call) {
        String scope = call.getString("readerScope", "");
        return scope.isEmpty() ? "" : (useVision(call) ? "with-images:" : "text:") + scope;
    }

    private void startFlow(PluginCall call, PhoneRoute approved, boolean zh) {
        if (pending != call || (!running && !active())) { finish("cancelled"); return; }
        var service = PhoneAssistService.current();
        if (service == null || !access().consent()) { finish("permission"); return; }
        var step = approved.stops.get(approved.index);
        PhoneFlow flow = step.flow();
        String chat = call.getString("chat", "");
        if (flow.readCount > 0 && !access().mayRead(chat, step.owner(), readerScope(call))) { finish("permission"); return; }
        String job = call.getString("job", "");
        if (job.isEmpty()) { finish("invalid"); return; }
        ui.removeCallbacks(timeout);
        running = true;
        route = approved;
        try {
            boolean vision = useVision(call) && (flow.readCount > 0 || !approved.reads());
            if (!service.start(job, chat, step.owner(), flow, zh,
                vision ? frame -> { if (pending == call) notifyListeners("assistFrame", frame); } : null,
                flow.readCount > 0 && Boolean.TRUE.equals(call.getBoolean("rank", false)) ?
                    frame -> { if (pending == call) notifyListeners("assistFrame", frame); } : null,
                (status, articles) -> {
                    if (pending != call) return;
                    if (!approved.multi() || !PhoneRoute.advance(status)) { finish(status, articles); return; }
                    approved.save(status, articles);
                    if (++approved.index < approved.stops.size()) {
                        startFlow(call, approved, zh);
                    } else if (approved.reads()) {
                        finish(approved.articles.length() == 0 ? "read-unavailable" :
                            approved.partial ? "read-partial" : "read", approved.articles);
                    } else finish("results");
                }, approved.index, approved.stops.size())) {
                if (pending == call) finish("unavailable");
                return;
            }
            if (approved.index == 0) {
                getActivity().startActivity(step.intent());
                notifyListeners("assistStarted", new JSObject().put("job", job));
            } else service.startActivity(step.intent());
        } catch (RuntimeException unavailable) {
            service.cancel(job);
            if (pending == call) finish("unavailable");
        }
    }

    private void resolveApp(PluginCall call, String suggestion, PhoneFlow flow, boolean zh) {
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
                    if (PhoneFlow.restricted(item.packageName, label) ||
                        (home != null && item.packageName.equals(home.activityInfo.packageName))) continue;
                    names.put(app, label);
                    apps.add(app);
                }
                String[] labels = new String[apps.size()], packages = new String[apps.size()];
                for (int i = 0; i < apps.size(); i++) {
                    labels[i] = names.get(apps.get(i));
                    packages[i] = apps.get(i).activityInfo.packageName;
                }
                int index = PhoneAccess.match(suggestion, labels, packages);
                var itinerary = new PhoneRoute();
                int resolved = flow == null ? index : itinerary.resolve(
                    PhoneRoute.requested(flow, call.getArray("others")), apps, labels, packages, launcher);
                ui.post(() -> {
                    if (pending != call) return;
                    if (!active()) { finish("cancelled"); return; }
                    if (resolved < 0) { finish(resolved == -2 ? "ambiguous-app" : "no-app"); return; }
                    var item = apps.get(index).activityInfo;
                    Intent intent = new Intent(launcher).setClassName(item.packageName, item.name);
                    String chat = call.getString("chat", "");
                    boolean assist = flow != null || access().consent();
                    boolean read = itinerary.reads();
                    String reader = readerScope(call);
                    boolean approved = flow != null ? itinerary.authorized(access(), chat, reader) : access().granted(chat, assist);
                    Runnable run = () -> {
                        if (pending != call || !active()) { if (pending == call) finish("cancelled"); return; }
                        if (flow != null) startFlow(call, itinerary, zh);
                        else launch(intent);
                    };
                    try {
                        DiagnosticsLog.record(getContext(), "chat", "phone.target.ready",
                            new JSObject().put("confirmedBefore", approved).put("assist", assist));
                        if (approved) {
                            if (!getActivity().hasWindowFocus()) { finish("unavailable"); return; }
                            run.run();
                            return;
                        }
                        String preview = flow != null ? itinerary.preview(zh) :
                            (zh ? "打开「" + labels[index] + "」" : "Open “" + labels[index] + "”") + "\n\n";
                        String scope = assist
                            ? (zh ? "此对话可打开你点名的应用、识别页面、跳过广告、关闭推广、搜索、翻页并按要求打开指定详情。可识图时，页面截图会发给当前模型。权限和登录由你处理。"
                                : "This chat can open apps you name, recognize screens, skip ads, dismiss promotions, search, scroll and open details on request. Screenshots go to the current vision model when supported. You handle sign-in and permissions.")
                            : (zh ? "本对话以后可以直接打开你点名的应用，不会操作里面的内容。"
                                : "This chat can open apps you name without asking again. It cannot interact inside them.");
                        if (read) {
                            String model = call.getString("readerLabel", "").replaceAll("[\\p{Cc}\\p{Cf}]", "");
                            if (reader.isEmpty() || model.isEmpty() || model.length() > 160) { finish("invalid"); return; }
                            String material = useVision(call) ? (zh ? "窗口截图、标题和摘录" : "window screenshots, titles and excerpts") :
                                (zh ? "标题和摘录" : "titles and excerpts");
                            scope = zh ? "会在上面列出的应用中搜索和翻页。阅读时会把" + material + "发给 " + model +
                                "，可能包含个人信息，使用模型会消耗额度。\n\n仅限本对话中列出的应用和该模型。可在跨应用协助里撤销。"
                                : "FreeSeek will search and scroll in the listed apps. Reading sends " + material + " to " + model +
                                " for selection and summary. This may include personal information and use your API quota.\n\nOnly for this chat, listed apps and model. Revoke in Cross-app assistance.";
                        }
                        show(builder().setTitle(read ? (zh ? "允许读取并整理内容？" : "Allow reading and summarizing?") :
                            (zh ? "允许这个对话操作手机？" : "Allow this chat to use your phone?"))
                            .setMessage(preview + scope)
                            .setNegativeButton(zh ? "取消" : "Cancel", (dialog, which) -> finish("cancelled"))
                            .setPositiveButton(zh ? "允许此对话" : "Allow this chat", (dialog, which) -> {
                                if (pending != call || !active()) return;
                                if (read) {
                                    for (var stop : itinerary.stops) {
                                        if (stop.flow().readCount > 0) access().allowRead(chat, stop.owner(), reader);
                                        else access().allowSearch(chat, stop.owner());
                                    }
                                } else access().grant(chat, assist);
                                run.run();
                            }));
                    } catch (RuntimeException failure) { finish("unavailable"); }
                });
            } catch (Exception failure) {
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
                    var flow = PhoneFlow.parse(call.getObject("input"));
                    connect(call, flow, zh, 0);
                    return;
                }
                Proposal item = describe(call.getObject("input"), zh);
                if (item.intent() == null) { resolveApp(call, item.preview(), null, zh); return; }
                show(builder().setTitle(item.title())
                    .setMessage(item.preview() + (item.preview().isEmpty() ? "" : "\n\n") +
                        (zh ? "由 Agent 提议。请核对本次操作，确认后交给系统处理。" :
                              "Requested by Agent. Check this action before handing it to Android."))
                    .setNegativeButton(cancel, (dialog, which) -> finish("cancelled"))
                    .setPositiveButton(zh ? "允许这一次" : "Allow once", (dialog, which) -> launch(item.intent())));
            } catch (RuntimeException error) { finish("invalid"); }
        });
    }

    private void connect(PluginCall call, PhoneFlow flow, boolean zh, int attempt) {
        if (pending != call) return;
        if (!access().consent()) { finish("permission"); return; }
        if (PhoneAssistService.current() != null) {
            resolveApp(call, flow.app, flow, zh);
        } else if (!enabledInSystem()) {
            finish("permission");
        } else if (attempt < 10) {
            ui.postDelayed(() -> connect(call, flow, zh, attempt + 1), 240);
        } else finish("disconnected");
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

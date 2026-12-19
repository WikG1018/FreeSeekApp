package app.freeseek.chat;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.KeyguardManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityWindowInfo;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.function.Consumer;
import com.getcapacitor.JSObject;

/** Single approved foreground task. Idle sessions subscribe to no events and inspect no windows. */
public final class PhoneAssistService extends AccessibilityService {
    private static PhoneAssistService connected;
    static PhoneAssistService current() { return connected; }
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Session session;
    private LinearLayout receipt;
    private static final String[] PERMISSIONS = {
        "com.android.permissioncontroller", "com.google.android.permissioncontroller",
        "com.android.packageinstaller", "com.google.android.packageinstaller", "com.lbe.security.miui"
    };
    public static final class StopReceiver extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            if (connected != null && intent != null) connected.cancel(intent.getStringExtra("job"));
        }
    }

    private static final class Session {
        final String job, chat, owner;
        final PhoneFlow flow;
        final boolean zh;
        final Consumer<String> done;
        final Consumer<JSObject> recognize;
        PendingIntent stop;
        String blocked, lastMessage, choice;
        long blockedAt, awayAt, thinkingAt, paused, launchAt;
        int permissionWindow = -1, frame, samples, capturedWindow, capturedSignature, reviewedStage, reviewedPage;
        boolean skipped, skipAttempted, visionFailed, waitingImage;
        int frames;
        final long started = SystemClock.elapsedRealtime();
        long readyAt = started + 450, changedAt = started;
        int window = -1, pages, stage, signature, beforeScroll, stable;
        boolean appeared, awaitingScroll, checkedEditor;
        long editorUntil;
        int editorField;
        final SearchAttempt search = new SearchAttempt();
        LinearLayout bar;
        TextView status;
        Session(String job, String chat, String owner, PhoneFlow flow, boolean zh,
                Consumer<JSObject> recognize, Consumer<String> done) {
            this.job = job;
            this.chat = chat;
            this.recognize = Build.VERSION.SDK_INT >= 34 ? recognize : null;
            this.launchAt = started;
            this.owner = owner;
            this.flow = flow;
            this.zh = zh;
            this.done = done;
            stage = flow.mode.equals("search") ? SEARCH : LOCATE;
        }
    }

    private static final int SEARCH = 1, FIELD = 2, FILLED = 3, SUBMITTED = 4, LOCATE = 5;

    /** Separate observation from submission so a live search never receives an
     * extra Enter. A rejected action is also one attempt, not a reason to retry. */
    static final class SearchAttempt {
        enum Step { WAIT, FOCUS, SUBMIT, CHECK_KEY, PROMPT, RESULTS, EMPTY, HANDOFF, UNVERIFIED }
        private PhoneScreen.Evidence before;
        private boolean focused, attempted;
        private long promptAt = -1;

        void begin(PhoneScreen page) {
            before = page.entered ? new PhoneScreen.Evidence(false, false, false, 0) : page.evidence();
        }

        Step next(PhoneScreen page, boolean submitted, long elapsed) {
            var now = page.evidence();
            if (now.empty() && !before.empty()) return Step.EMPTY;
            boolean heading = now.heading() && !before.heading();
            boolean matches = now.matches() != 0 && now.matches() != before.matches();
            boolean target = now.found() && !before.found();
            // Auto-search may leave the input in place. Do not treat an unrelated
            // recommendation or old empty-state banner as proof of completion.
            boolean leftEditor = !page.hasField();
            boolean resultPage = (submitted || leftEditor) && (matches || target);
            if (!now.empty() && (heading || resultPage || (matches && target))) return Step.RESULTS;
            if (submitted) return elapsed >= 12000 ? Step.UNVERIFIED : Step.WAIT;
            if (promptAt >= 0) return elapsed - promptAt >= 18000 ? Step.HANDOFF : Step.WAIT;
            if (elapsed >= 9000) return Step.UNVERIFIED;
            if (!page.entered || elapsed < 850) return Step.WAIT;
            if (attempted) return elapsed >= 2400 ? prompt(elapsed) : Step.WAIT;
            if (!page.hasButton() && page.needsFocus() && !focused && Build.VERSION.SDK_INT >= 30) {
                focused = true;
                return Step.FOCUS;
            }
            if (page.hasButton() || page.explicitSearch()) {
                attempted = true;
                return Step.SUBMIT;
            }
            // Give live results and delayed submit controls a chance to arrive.
            if (elapsed >= 2400) return prompt(elapsed);
            return Build.VERSION.SDK_INT >= 33 && page.plainEnter() ? Step.CHECK_KEY : Step.WAIT;
        }

        private Step prompt(long elapsed) {
            promptAt = elapsed;
            return Step.PROMPT;
        }

        long deadline(boolean submitted) {
            return submitted ? 12500 : promptAt >= 0 ? promptAt + 18500 : 9500;
        }
    }

    @Override protected void onServiceConnected() {
        super.onServiceConnected();
        try {
            scope(null);
            connected = this;
        } catch (RuntimeException unavailable) { disableSelf(); }
    }

    private void scope(String target) { scope(target, false); }

    private void scope(String target, boolean editor) {
        AccessibilityServiceInfo info = getServiceInfo();
        if (info == null) throw new IllegalStateException("Service unavailable");
        info.packageNames = new String[]{target == null ? getPackageName() : target};
        if (target != null) {
            // Only observe the appearance of OS permission windows. Their
            // contents are never inspected, captured or interacted with.
            info.packageNames = new String[1 + PERMISSIONS.length];
            info.packageNames[0] = target;
            System.arraycopy(PERMISSIONS, 0, info.packageNames, 1, PERMISSIONS.length);
        }
        info.eventTypes = target == null ? 0 : AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED;
        if (target == null) {
            info.flags &= ~(AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS);
        } else {
            info.flags |= AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        }
        if (Build.VERSION.SDK_INT >= 33) {
            if (editor && target != null) info.flags |= AccessibilityServiceInfo.FLAG_INPUT_METHOD_EDITOR;
            else info.flags &= ~AccessibilityServiceInfo.FLAG_INPUT_METHOD_EDITOR;
        }
        setServiceInfo(info);
    }

    boolean start(String job, String chat, String owner, PhoneFlow flow, boolean zh,
                  Consumer<JSObject> recognize, Consumer<String> done) {
        if (session != null || owner.equals(getPackageName()) || PhoneFlow.restricted(owner, "") || locked()) return false;
        removeReceipt();
        Session s = new Session(job, chat, owner, flow, zh, recognize, done);
        session = s;
        try {
            handler.removeCallbacksAndMessages(null);
            scope(owner);
            showStop(s);
            status(s, zh ? "正在打开应用" : "Opening app");
            diagnostic(s, "started", s.recognize == null ? "controls" : "screen");
            handler.postDelayed(this::tick, 180);
            return true;
        } catch (RuntimeException error) {
            finish("unavailable");
            return false;
        }
    }

    private boolean locked() {
        return !getSystemService(PowerManager.class).isInteractive()
            || getSystemService(KeyguardManager.class).isKeyguardLocked();
    }

    void cancel(String job) {
        if (session != null && session.job.equals(job)) finish("stopped");
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        Session s = session;
        if (s == null || event == null || event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED ||
                event.getWindowId() < 0) return;
        String owner = String.valueOf(event.getPackageName());
        if (!s.owner.equals(owner)) {
            for (String controller : PERMISSIONS) if (controller.equals(owner)) {
                String name = String.valueOf(event.getClassName()).toLowerCase(java.util.Locale.ROOT);
                if (owner.endsWith("permissioncontroller") || name.contains("permission")) {
                    s.permissionWindow = event.getWindowId();
                    s.stable = 0;
                }
                return;
            }
            return;
        }
        if (s.window != event.getWindowId()) {
            closeEditor(s);
            if (session != s) return;
            invalidate(s);
            s.window = event.getWindowId();
            s.readyAt = SystemClock.elapsedRealtime() + 360;
            s.stable = 0;
        }
    }

    private boolean active(Session s) {
        if (session != s || locked() || s.window < 0) return false;
        return focusedWindow() == s.window;
    }

    private int focusedWindow() {
        for (AccessibilityWindowInfo window : getWindows()) {
            if (window.isActive() && window.isFocused() &&
                    (window.getType() == AccessibilityWindowInfo.TYPE_APPLICATION ||
                     window.getType() == AccessibilityWindowInfo.TYPE_SYSTEM)) return window.getId();
        }
        return -1;
    }

    // Restricted system sheets can expose only a window rectangle. A smaller
    // window is a reason to pause, never permission to read or act in it.
    private boolean coveredByDialog(Session s, int id) {
        if (id < 0 || s.window < 0 || id == s.window) return false;
        for (AccessibilityWindowInfo window : getWindows()) {
            if (window.getId() != id || !window.isFocused() || !window.isActive()) continue;
            var rect = new android.graphics.Rect();
            window.getBoundsInScreen(rect);
            var screen = getResources().getDisplayMetrics();
            return !rect.isEmpty() && rect.height() < screen.heightPixels * .84
                && rect.width() <= screen.widthPixels && (Build.VERSION.SDK_INT < 26 || !window.isInPictureInPictureMode());
        }
        return false;
    }

    // Android can omit the window-change event for its protected permission
    // dialog. Use only the foreground owner and window ID as a fallback.
    // Do not traverse, perform actions on, or capture an unidentified window.
    @SuppressWarnings("deprecation")
    private int reconcileWindow(Session s, int focused, long now) {
        if (focused >= 0 && (focused == s.window || focused == s.permissionWindow)) return focused;
        var root = getRootInActiveWindow();
        if (root == null) return focused;
        try {
            int id = root.getWindowId();
            if (id < 0 || (focused >= 0 && id != focused)) return focused;
            String owner = String.valueOf(root.getPackageName());
            if (s.owner.equals(owner) && id != s.window && focused >= 0) {
                closeEditor(s);
                invalidate(s);
                s.window = id;
                s.readyAt = now + 360;
            } else if (!s.owner.equals(owner)) {
                for (String controller : PERMISSIONS) if (controller.equals(owner)) {
                    s.permissionWindow = id;
                    return id;
                }
            }
            return focused;
        } finally { root.recycle(); }
    }

    private void tick() {
        Session s = session;
        if (s == null) return;
        try {
            long now = SystemClock.elapsedRealtime();
            if (locked()) { finish("left"); return; }
            long limit = s.stage == FILLED || s.stage == SUBMITTED
                ? s.search.deadline(s.stage == SUBMITTED) : 9000;
            if (now - s.started >= 180_000 || (s.blocked != null && now - s.blockedAt >= 120_000)) {
                finish(s.blocked == null ? "timeout" : "handoff"); return;
            }
            if (s.editorUntil != 0 && now >= s.editorUntil) closeEditor(s);
            if (session != s) return;
            int window = focusedWindow();
            if (window >= 0 && (window == s.permissionWindow || coveredByDialog(s, window))) {
                pause(s, now, "permission");
            } else if (window < 0 || reconcileWindow(s, window, now) != s.window) {
                if (s.awayAt == 0) {
                    s.awayAt = now;
                    invalidate(s);
                }
                // The focus event for an app's next Activity can arrive after
                // its window. Do not inspect any other window in the meantime.
                if (now - s.awayAt > (s.appeared ? 650 : 9000)) {
                    diagnostic(s, "interrupted", window < 0 ? "no-focus" : "other-window");
                    finish(s.appeared ? "left" : "no-window"); return;
                }
            } else {
                s.awayAt = 0;
                if (!s.appeared) s.changedAt = s.launchAt = now;
                s.appeared = true;
                if (s.waitingImage && now - s.thinkingAt > 12_000) decision(s.job, s.frame, "unavailable");
                if (s.blocked == null && !s.waitingImage &&
                    (now - s.started - s.paused > 90_000 || now - s.changedAt > (s.stage == SEARCH ? 16_000 : limit))) {
                    finish("timeout"); return;
                }
                if (now >= s.readyAt) inspect(s, now);
            }
        } catch (RuntimeException error) {
            finish("unsupported");
        }
        if (session == s) handler.postDelayed(this::tick, s.blocked != null && s.samples == 0 ? 480 : 220);
    }

    private void inspect(Session s, long now) {
        var root = getRootInActiveWindow();
        if (root == null) {
            if (s.blocked == null && now - s.changedAt > 8000) pause(s, now, "unreadable");
            return;
        }
        if (root.getWindowId() != s.window || !s.owner.equals(String.valueOf(root.getPackageName()))) {
            String owner = String.valueOf(root.getPackageName());
            int id = root.getWindowId();
            root.recycle();
            for (String controller : PERMISSIONS) if (controller.equals(owner)) {
                s.permissionWindow = id;
                pause(s, now, "permission");
                return;
            }
            diagnostic(s, "interrupted", "window-changed");
            invalidate(s);
            return;
        }
        try (var page = new PhoneScreen(root, s.owner, s.flow)) {
            if (page.sensitive || page.incomplete) {
                String reason = page.sensitive ? page.barrier : "unreadable";
                pause(s, now, reason, !reason.equals(s.blocked) && page.nearPrompt(promptTop(), dp(108)));
                return;
            }
            if (s.blocked != null) { resume(s, page, now); return; }
            if (page.splash && !s.awaitingScroll && (s.stage == SEARCH || s.stage == LOCATE && s.pages == 0)
                    && now - s.launchAt < 15_000) {
                if (page.canSkip() && !s.skipAttempted && active(s)) {
                    s.skipAttempted = true;
                    s.skipped = page.skipAd();
                    diagnostic(s, "splash", s.skipped ? "skipped" : "wait");
                }
                status(s, s.zh ? (s.skipped ? "已点跳过，正在等首页" : "正在等开屏广告结束")
                    : (s.skipped ? "Skipped ad · Waiting for home" : "Waiting for the ad to end"));
                s.stable = 0;
                s.changedAt = now;
                s.readyAt = now + 350;
                return;
            }
            if (s.awaitingScroll) {
                if (page.pageSignature == s.beforeScroll) {
                    if (now - s.changedAt > 2300) finish("unchanged");
                    return;
                }
                s.pages++;
                s.awaitingScroll = false;
            }
            if (s.signature != page.signature || s.stable == 0) {
                s.signature = page.signature;
                s.stable = 1;
                return;
            }
            if (!active(s)) { finish("left"); return; }
            // Do not send a previous search to the model just to report that
            // it cannot be replaced.
            if (s.stage != LOCATE && page.occupied) { finish("occupied"); return; }
            if (recognizing(s, page, now)) return;
            if (s.stage == LOCATE) {
                locate(s, page, now);
                return;
            }
            if (page.ambiguous) { finish("unsupported"); return; }
            if (s.stage == SEARCH || s.stage == FIELD) {
                if (page.hasField()) {
                    // Bind before writing: filling a field can invalidate a late editor connection.
                    if (!page.entered && openEditor(s, page, now)) return;
                    if (!active(s)) { finish("left"); return; }
                    s.search.begin(page);
                    if (!page.entered && !page.fill(s.flow)) { finish("unsupported"); return; }
                    waitFor(s, now, FILLED, "正在核对搜索词", "Checking the search field");
                } else if (s.stage == SEARCH && page.hasButton()) {
                    if (!page.openSearch()) { finish("unsupported"); return; }
                    waitFor(s, now, FIELD, "正在打开搜索", "Opening search");
                } else if (now - s.changedAt > 10000) pause(s, now, "search");
                else status(s, s.zh ? "正在等搜索入口出现" : "Waiting for search");
                return;
            }
            var step = s.search.next(page, s.stage == SUBMITTED, now - s.changedAt);
            if (step != SearchAttempt.Step.WAIT && step != SearchAttempt.Step.CHECK_KEY) closeEditor(s);
            if (session != s) return;
            switch (step) {
                case FOCUS -> {
                    // Moving focus can replace the field or the entire page. Inspect again first.
                    page.focusSearch(s.flow);
                    s.stable = 0;
                }
                case SUBMIT -> {
                    boolean sent = page.hasButton() ? page.submitButton(s.flow) : page.imeSearch(s.flow);
                    if (sent) {
                        waitFor(s, now, SUBMITTED, "正在等搜索结果", "Waiting for results");
                    } else status(s, s.zh ? "正在核对搜索结果" : "Checking for results");
                }
                case CHECK_KEY -> checkSearchKey(s, page, now);
                case PROMPT -> status(s, s.zh ? "请点一下「搜索」，我会接着处理" : "Tap Search and I’ll continue");
                case EMPTY -> finish("empty");
                case RESULTS -> {
                    if (s.flow.target.isEmpty()) { finish("results"); return; }
                    s.stage = LOCATE;
                    s.changedAt = now;
                    locate(s, page, now);
                }
                case HANDOFF -> finish("manual-search");
                case UNVERIFIED -> finish("unverified");
                case WAIT -> { /* Await a stable result without repeating the action. */ }
            }
        }
    }

    // Only an approved foreground search with a generic Enter key needs this
    // short-lived capability. No input text, selection or key events are requested.
    private boolean openEditor(Session s, PhoneScreen page, long now) {
        if (Build.VERSION.SDK_INT < 33 || s.checkedEditor || !page.plainEnter()) return false;
        s.checkedEditor = true;
        s.editorField = page.fieldId();
        s.editorUntil = now + 1800;
        try {
            scope(s.owner, true);
            return true;
        } catch (RuntimeException unavailable) {
            closeEditor(s);
            return false;
        }
    }

    private void checkSearchKey(Session s, PhoneScreen page, long now) {
        if (Build.VERSION.SDK_INT < 33 || openEditor(s, page, now) || s.editorUntil == 0) return;
        var input = getInputMethod();
        if (input == null || !input.getCurrentInputStarted()) return;
        try {
            var connection = input.getCurrentInputConnection();
            if (connection == null || s.editorField != page.fieldId() ||
                    !page.matchesEditor(input.getCurrentInputEditorInfo(), s.flow) || !active(s)) return;
            s.search.attempted = true;
            connection.performEditorAction(EditorInfo.IME_ACTION_SEARCH);
            waitFor(s, now, SUBMITTED, "正在等搜索结果", "Waiting for results");
        } finally {
            closeEditor(s);
        }
    }

    private void closeEditor(Session s) {
        if (s.editorUntil == 0) return;
        s.editorUntil = 0;
        try { scope(s.owner); }
        catch (RuntimeException disconnected) {
            finish("unavailable");
            disableSelf();
        }
    }

    private void locate(Session s, PhoneScreen page, long now) {
        if (page.found) { finish("found"); return; }
        if (s.pages >= s.flow.pages) {
            finish(s.flow.target.isEmpty() ? "scrolled" : "not-found");
            return;
        }
        if (!page.canScroll()) {
            if (now - s.changedAt > 2000) finish(s.flow.target.isEmpty() ? "end" : "not-found");
            return;
        }
        if (!page.turn(s.flow)) { finish("unchanged"); return; }
        s.beforeScroll = page.pageSignature;
        s.awaitingScroll = true;
        String count = (s.pages + 1) + "/" + s.flow.pages;
        waitFor(s, now, LOCATE, "正在翻页 " + count, "Scrolling " + count);
    }

    private void waitFor(Session s, long now, int stage, String zh, String en) {
        s.stage = stage;
        s.changedAt = now;
        s.stable = 0;
        s.readyAt = now + 390;
        status(s, s.zh ? zh : en);
    }

    private void diagnostic(Session s, String event, String reason) {
        // Only closed enums, counters and timings. No package, query, screenshot, model text or view labels.
        DiagnosticsLog.record(this, "chat", "phone.assist." + event, new JSObject()
            .put("stage", s.stage).put("reason", reason).put("mode", s.flow.mode)
            .put("pages", s.pages).put("frames", s.frames).put("skipped", s.skipped)
            .put("elapsedMs", SystemClock.elapsedRealtime() - s.started));
    }

    private void status(Session s, String message) {
        if (session != s || message.equals(s.lastMessage)) return;
        s.lastMessage = message;
        s.status.setText(message);
        String chip = s.blocked != null ? (s.zh ? "已暂停" : "Paused")
            : s.waitingImage ? (s.zh ? "识别中" : "Reading")
            : s.awaitingScroll ? (s.zh ? "翻页中" : "Scroll")
            : s.stage == FILLED || s.stage == SUBMITTED ? (s.zh ? "搜索中" : "Search")
            : (s.zh ? "操作中" : "Active");
        BackgroundReplyService.phoneProgress(s.chat, s.job, message, chip, s.stop);
    }

    private void invalidate(Session s) {
        if (s.waitingImage) {
            long elapsed = SystemClock.elapsedRealtime() - s.thinkingAt;
            s.changedAt += elapsed;
            s.paused += elapsed;
        }
        s.frame++;
        s.samples = 0;
        s.choice = null;
        s.waitingImage = false;
        s.reviewedStage = 0;
        s.stable = 0;
    }

    private void pause(Session s, long now, String reason) {
        pause(s, now, reason, false);
    }

    private void pause(Session s, long now, String reason, boolean atBottom) {
        s.samples = 0;
        s.awayAt = 0;
        if (reason.equals(s.blocked)) return;
        closeEditor(s);
        if (session != s) return;
        invalidate(s);
        if (s.blocked == null) s.blockedAt = now;
        s.blocked = reason;
        diagnostic(s, "paused", reason);
        String action = switch (reason) {
            case "permission" -> s.zh ? "请你处理系统弹窗" : "Please handle the system prompt";
            case "search" -> s.zh ? "请帮我打开搜索框" : "Please open the search field";
            case "verification" -> s.zh ? "请你完成验证或返回" : "Please verify or go back";
            case "password", "private-field" -> s.zh ? "请你完成登录或验证" : "Please sign in or verify";
            default -> s.zh ? "这里需要你操作" : "Please handle this screen";
        };
        // Reuse the Stop overlay as a non-modal prompt. Never take focus from
        // a system dialog or place an action over its bottom confirmation area.
        var params = (WindowManager.LayoutParams) s.bar.getLayoutParams();
        params.gravity = (atBottom ? Gravity.BOTTOM : Gravity.TOP) | Gravity.CENTER_HORIZONTAL;
        params.y = atBottom ? dp(62) : promptTop();
        params.width = Math.min(dp(342), getResources().getDisplayMetrics().widthPixels - dp(24));
        s.status.setMaxLines(4);
        s.status.setAccessibilityLiveRegion(android.view.View.ACCESSIBILITY_LIVE_REGION_POLITE);
        String message = action + (s.zh ? "\n已暂停，处理完会自动继续" : "\nPaused · Resumes automatically");
        status(s, message);
        var popup = new android.text.SpannableString(message);
        popup.setSpan(new android.text.style.StyleSpan(android.graphics.Typeface.BOLD), 0, action.length(), 0);
        popup.setSpan(new android.text.style.RelativeSizeSpan(.9f), action.length(), message.length(), 0);
        popup.setSpan(new android.text.style.ForegroundColorSpan(0xffd3def2), action.length(), message.length(), 0);
        s.status.setText(popup);
        // A prompt must not make the user's own controls inaccessible.
        s.status.setOnClickListener(v -> {
            if (session != s || s.blocked == null) return;
            boolean top = (params.gravity & Gravity.VERTICAL_GRAVITY_MASK) == Gravity.TOP;
            params.gravity = (top ? Gravity.BOTTOM : Gravity.TOP) | Gravity.CENTER_HORIZONTAL;
            params.y = top ? dp(62) : promptTop();
            try { getSystemService(WindowManager.class).updateViewLayout(s.bar, params); }
            catch (RuntimeException unavailable) { finish("stopped"); }
        });
        getSystemService(WindowManager.class).updateViewLayout(s.bar, params);
    }

    private void resume(Session s, PhoneScreen page, long now) {
        if ("search".equals(s.blocked) && !page.hasButton() && !page.hasField()) return;
        if (("secure".equals(s.blocked) || "handoff".equals(s.blocked))
                && s.window == s.capturedWindow && page.signature == s.capturedSignature) return;
        if (s.samples == 0 || page.signature != s.signature) {
            s.signature = page.signature;
            s.samples = 1;
            return;
        }
        if (!active(s)) return;
        long duration = now - s.blockedAt;
        s.paused += duration;
        s.launchAt += duration;
        // Keep the exact stage, including whether Search was already submitted.
        s.changedAt += duration;
        if (s.stage == SEARCH || s.stage == FIELD) s.changedAt = now;
        s.blocked = null;
        s.stable = 0;
        s.readyAt = now + 200;
        var params = (WindowManager.LayoutParams) s.bar.getLayoutParams();
        params.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = dp(62);
        params.width = Math.min(dp(290), getResources().getDisplayMetrics().widthPixels - dp(24));
        s.status.setOnClickListener(null);
        s.status.setClickable(false);
        s.status.setMaxLines(2);
        status(s, s.zh ? "已返回应用，继续操作" : "Back in the app · Resuming");
        getSystemService(WindowManager.class).updateViewLayout(s.bar, params);
        diagnostic(s, "resumed", "stable");
    }

    void decision(String job, int frame, String value) {
        Session s = session;
        if (s == null || !s.job.equals(job) || !s.waitingImage || s.frame != frame) return;
        long elapsed = SystemClock.elapsedRealtime() - s.thinkingAt;
        s.changedAt += elapsed;
        s.paused += elapsed;
        s.waitingImage = false;
        s.choice = switch (value) {
            case "search", "scroll", "found", "results", "empty", "wait", "handoff" -> value;
            default -> "unavailable";
        };
        diagnostic(s, "recognition", s.choice);
    }

    private boolean recognizing(Session s, PhoneScreen page, long now) {
        if (s.recognize == null || Build.VERSION.SDK_INT < 34 || s.visionFailed) return false;
        if (s.waitingImage) return true;
        if (s.choice != null) {
            String choice = s.choice;
            s.choice = null;
            if (s.window != s.capturedWindow || s.capturedSignature != page.signature) {
                s.stable = 0;
                return true;
            }
            if (choice.equals("handoff")) { pause(s, now, "handoff"); return true; }
            if (choice.equals("wait") && s.frames < 10) {
                s.readyAt = now + 1100;
                status(s, s.zh ? "正在等页面加载" : "Waiting for the screen");
                return true;
            }
            if (choice.equals("unavailable")) {
                s.visionFailed = true;
                status(s, s.zh ? "改用本机控件识别" : "Using local controls");
                return false;
            }
            s.reviewedStage = s.stage;
            s.reviewedPage = s.pages;
            boolean afterQuery = s.stage == SUBMITTED || s.stage == FILLED && !page.entered;
            if (choice.equals("found") && !s.flow.target.isEmpty() && (s.stage == LOCATE || afterQuery)) {
                finish("found"); return true;
            }
            if (afterQuery && !page.suggestions && choice.equals("empty")) { finish("empty"); return true; }
            if (afterQuery && !page.suggestions && choice.equals("results")) {
                if (s.flow.target.isEmpty()) { finish("results"); return true; }
                waitFor(s, now, LOCATE, "正在查找指定内容", "Locating the requested text");
                return true;
            }
            // A model may choose the next step, never its coordinates, payload,
            // destination or authority. Re-check every action on this fresh tree.
            if (s.stage == LOCATE && !choice.equals("scroll") && !page.found) {
                pause(s, now, "handoff"); return true;
            }
            if ((s.stage == SEARCH || s.stage == FIELD) && !choice.equals("search")) {
                pause(s, now, "handoff"); return true;
            }
            status(s, s.zh ? "已识别页面，正在操作" : "Screen checked · Continuing");
            return false;
        }
        if ((s.reviewedStage == s.stage && s.reviewedPage == s.pages) || s.frames >= 10 ||
                (s.stage == FILLED && page.entered) || (s.stage == SUBMITTED && now - s.changedAt < 700)) return false;
        if (s.stage == SEARCH && !page.hasButton() && !page.hasField() && now - s.changedAt < 1600) return true;
        if (s.stage == LOCATE && (page.found || s.pages >= s.flow.pages)) return false;
        int frame = ++s.frame;
        s.frames++;
        s.capturedWindow = s.window;
        s.capturedSignature = page.signature;
        s.thinkingAt = now;
        s.waitingImage = true;
        status(s, s.zh ? "正在识别当前页面" : "Reading the current screen");
        try {
            PhoneVision.read(this, s.window, handler, (jpeg, secure) -> {
                if (session != s || s.frame != frame || !s.waitingImage) return;
                try {
                    if (secure) { pause(s, SystemClock.elapsedRealtime(), "secure"); return; }
                    if (jpeg == null) { decision(s.job, frame, "unavailable"); return; }
                    if (!active(s) || s.window != s.capturedWindow) { invalidate(s); return; }
                    var root = getRootInActiveWindow();
                    if (root == null) { invalidate(s); return; }
                    try (var fresh = new PhoneScreen(root, s.owner, s.flow)) {
                        if (fresh.sensitive || fresh.incomplete || fresh.splash || (s.stage != LOCATE && fresh.occupied)
                                || fresh.signature != s.capturedSignature
                                || root.getWindowId() != s.window || !active(s)) { invalidate(s); return; }
                        s.recognize.accept(new JSObject().put("job", s.job).put("frame", frame).put("image", jpeg)
                            .put("stage", s.stage == LOCATE ? "locate" : s.stage >= FILLED ? "results" : "search"));
                    }
                } catch (RuntimeException failure) { decision(s.job, frame, "unavailable"); }
            });
        } catch (RuntimeException failure) { decision(s.job, frame, "unavailable"); }
        return true;
    }

    private int dp(int value) { return Math.round(getResources().getDisplayMetrics().density * value); }

    private int promptTop() {
        if (Build.VERSION.SDK_INT < 30) return dp(44);
        var insets = getSystemService(WindowManager.class).getCurrentWindowMetrics().getWindowInsets();
        int system = android.view.WindowInsets.Type.statusBars() | android.view.WindowInsets.Type.displayCutout();
        return Math.max(dp(36), insets.getInsetsIgnoringVisibility(system).top + dp(12));
    }

    private void showStop(Session s) {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(16), dp(4), dp(6), dp(4));
        GradientDrawable surface = new GradientDrawable();
        surface.setColor(0xff1e2739);
        surface.setCornerRadius(dp(26));
        bar.setBackground(surface);
        bar.setElevation(dp(4));
        bar.setFilterTouchesWhenObscured(true);
        TextView status = new TextView(this);
        status.setTextColor(0xffffffff);
        status.setTextSize(14);
        status.setText(s.zh ? "正在打开应用" : "Opening app");
        status.setMaxLines(2);
        bar.addView(status, new LinearLayout.LayoutParams(0, -2, 1));
        Button stop = new Button(this, null, android.R.attr.borderlessButtonStyle);
        stop.setText(s.zh ? "停止" : "Stop");
        stop.setTextColor(0xffb4cdff);
        stop.setAllCaps(false);
        stop.setMinHeight(dp(48));
        stop.setOnClickListener(v -> { if (session == s) finish("stopped"); });
        bar.addView(stop);
        int width = Math.min(dp(290), getResources().getDisplayMetrics().widthPixels - dp(24));
        var params = new WindowManager.LayoutParams(width, -2, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = dp(62);
        params.setTitle("FreeSeek");
        getSystemService(WindowManager.class).addView(bar, params);
        s.bar = bar;
        s.status = status;
        var cancel = new Intent(this, StopReceiver.class).setData(android.net.Uri.parse("freeseek-phone:" + s.job))
            .putExtra("job", s.job);
        s.stop = PendingIntent.getBroadcast(this, 0, cancel, PendingIntent.FLAG_IMMUTABLE);
    }

    private void finish(String reason) {
        Session s = session;
        if (s == null) return;
        session = null;
        BackgroundReplyService.phoneProgress(s.chat, s.job, null, null, null);
        if (s.stop != null) s.stop.cancel();
        diagnostic(s, "finished", reason);
        handler.removeCallbacksAndMessages(null);
        try { scope(null); } catch (RuntimeException ignored) { /* disconnected */ }
        if (s.appeared && s.bar != null && !"left".equals(reason) && !"stopped".equals(reason) && connected == this && !locked()) {
            String message = switch (reason) {
                case "found" -> s.zh ? "已找到，页面停在这里" : "Found on this page";
                case "results" -> s.zh ? "已打开搜索结果" : "Search results opened";
                case "empty" -> s.zh ? "没有搜索结果" : "No results";
                case "scrolled" -> s.zh ? "翻页完成" : "Finished scrolling";
                case "not-found" -> s.zh ? "翻看范围内没有找到" : "Not found within the approved pages";
                case "manual-search" -> s.zh ? "没看到搜索结果，请在应用里继续" : "No result detected. Continue in the app.";
                case "occupied" -> s.zh ? "保留了搜索框里的原文，请你接手" : "Existing search preserved. Continue manually.";
                case "handoff" -> s.zh ? "等待时间已到，已停止操作" : "No longer waiting. Task stopped.";
                default -> s.zh ? "已停止，请你查看当前页面" : "Stopped. Check this screen.";
            };
            receipt = s.bar;
            try {
                // Android can suppress background toasts. Keep the result where the user saw the
                // Stop button, without intercepting any further touch or inspecting the window.
                var params = (WindowManager.LayoutParams) receipt.getLayoutParams();
                params.flags |= WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE;
                receipt.removeViewAt(1);
                receipt.setMinimumHeight(dp(56));
                receipt.setPadding(dp(12), dp(4), dp(12), dp(4));
                s.status.setGravity(Gravity.CENTER);
                s.status.setMaxLines(3);
                s.status.setText("FreeSeek · " + message);
                getSystemService(WindowManager.class).updateViewLayout(receipt, params);
                handler.postDelayed(this::removeReceipt, 1700);
            } catch (RuntimeException unavailable) { removeReceipt(); }
        } else {
            receipt = s.bar;
            removeReceipt();
        }
        s.done.accept(reason);
    }

    private void removeReceipt() {
        if (receipt == null) return;
        try { getSystemService(WindowManager.class).removeViewImmediate(receipt); }
        catch (RuntimeException ignored) { /* removed by the system */ }
        receipt = null;
    }

    @Override public void onInterrupt() { finish("stopped"); }
    @Override public boolean onUnbind(android.content.Intent intent) {
        if (connected == this) connected = null;
        finish("stopped");
        removeReceipt();
        return super.onUnbind(intent);
    }
    @Override public void onDestroy() {
        if (connected == this) connected = null;
        finish("stopped");
        removeReceipt();
        super.onDestroy();
    }
}

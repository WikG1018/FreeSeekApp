package app.freeseek.chat;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.KeyguardManager;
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

/** Single approved foreground task. Idle sessions subscribe to no events and inspect no windows. */
public final class PhoneAssistService extends AccessibilityService {
    private static PhoneAssistService connected;
    static PhoneAssistService current() { return connected; }
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Session session;
    private LinearLayout receipt;

    private static final class Session {
        final String job, owner;
        final PhoneFlow flow;
        final boolean zh;
        final Consumer<String> done;
        final long started = SystemClock.elapsedRealtime();
        long readyAt = started + 450, changedAt = started;
        int window = -1, pages, stage, signature, beforeScroll, stable;
        boolean appeared, awaitingScroll, checkedEditor;
        long editorUntil;
        int editorField;
        final SearchAttempt search = new SearchAttempt();
        LinearLayout bar;
        TextView status;
        Session(String job, String owner, PhoneFlow flow, boolean zh, Consumer<String> done) {
            this.job = job;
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

    boolean start(String job, String owner, PhoneFlow flow, boolean zh, Consumer<String> done) {
        if (session != null || owner.equals(getPackageName()) || PhoneFlow.restricted(owner, "") || locked()) return false;
        removeReceipt();
        Session s = new Session(job, owner, flow, zh, done);
        session = s;
        try {
            handler.removeCallbacksAndMessages(null);
            scope(owner);
            showStop(s);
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
                !s.owner.equals(String.valueOf(event.getPackageName())) || event.getWindowId() < 0) return;
        if (s.window != event.getWindowId()) {
            closeEditor(s);
            s.window = event.getWindowId();
            s.readyAt = SystemClock.elapsedRealtime() + 360;
            s.stable = 0;
        }
    }

    private boolean active(Session s) {
        if (session != s || locked() || s.window < 0) return false;
        boolean selected = false;
        for (AccessibilityWindowInfo window : getWindows()) {
            if (window.getType() == AccessibilityWindowInfo.TYPE_APPLICATION && window.isActive() && window.isFocused()) {
                selected = window.getId() == s.window;
            }
        }
        return selected;
    }

    private void tick() {
        Session s = session;
        if (s == null) return;
        try {
            long now = SystemClock.elapsedRealtime();
            if (locked()) { finish("left"); return; }
            long limit = s.stage == FILLED || s.stage == SUBMITTED
                ? s.search.deadline(s.stage == SUBMITTED) : 9000;
            if (now - s.started >= 45_000 || now - s.changedAt > limit) { finish("timeout"); return; }
            if (s.editorUntil != 0 && now >= s.editorUntil) closeEditor(s);
            if (!active(s)) {
                if (s.appeared || now - s.started >= 6500) { finish(s.appeared ? "left" : "no-window"); return; }
            } else {
                s.appeared = true;
                if (now >= s.readyAt) inspect(s, now);
            }
        } catch (RuntimeException error) {
            finish("unsupported");
        }
        if (session == s) handler.postDelayed(this::tick, 220);
    }

    private void inspect(Session s, long now) {
        var root = getRootInActiveWindow();
        if (root == null) {
            if (now - s.changedAt > 4000) finish("unsupported");
            return;
        }
        if (root.getWindowId() != s.window || !s.owner.equals(String.valueOf(root.getPackageName()))) {
            root.recycle();
            finish("left");
            return;
        }
        try (var page = new PhoneScreen(root, s.owner, s.flow)) {
            if (page.sensitive) { finish("sensitive"); return; }
            if (page.incomplete) { finish("unsupported"); return; }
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
            if (s.stage == LOCATE) {
                locate(s, page, now);
                return;
            }
            if (page.ambiguous || page.occupied) { finish(page.occupied ? "occupied" : "unsupported"); return; }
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
                } else if (now - s.changedAt > 4500) finish("no-search");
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
                    } else s.status.setText(s.zh ? "正在核对搜索结果" : "Checking for results");
                }
                case CHECK_KEY -> checkSearchKey(s, page, now);
                case PROMPT -> s.status.setText(s.zh ? "请点一下「搜索」，我会接着处理" : "Tap Search and I’ll continue");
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
        s.status.setText(s.zh ? zh : en);
    }

    private int dp(int value) { return Math.round(getResources().getDisplayMetrics().density * value); }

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
    }

    private void finish(String reason) {
        Session s = session;
        if (s == null) return;
        session = null;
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
                case "sensitive" -> s.zh ? "操作已结束，请你接手" : "Private step. Continue manually.";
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

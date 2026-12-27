package app.freeseek.chat;

import app.freeseek.chat.PhoneTargets.Kind;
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
import java.lang.ref.WeakReference;
import java.util.function.Consumer;
import java.util.function.BiConsumer;
import org.json.JSONArray;
import com.getcapacitor.JSObject;

/** Single approved foreground task. Idle sessions subscribe to no events and inspect no windows. */
public final class PhoneAssistService extends AccessibilityService {
    // Android owns the service. Never retain its window or receipt after detachment.
    private static volatile WeakReference<PhoneAssistService> connected = new WeakReference<>(null);
    static PhoneAssistService current() { return connected.get(); }
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Session session;
    private LinearLayout receipt;
    private static final String[] PERMISSIONS = {
        "com.android.permissioncontroller", "com.google.android.permissioncontroller",
        "com.android.packageinstaller", "com.google.android.packageinstaller", "com.lbe.security.miui"
    };
    public static final class StopReceiver extends BroadcastReceiver {
        @Override public void onReceive(Context context, Intent intent) {
            var service = current();
            if (service != null && intent != null) service.stopFromNotice(intent.getStringExtra("job"));
        }
    }

    private static final class Session {
        final String job, chat, owner;
        final PhoneFlow flow;
        final boolean zh;
        final BiConsumer<String, JSONArray> done;
        final PhoneReading reading;
        final Consumer<JSObject> ranker;
        PhonePilot pilot;
        int decisions, decisionFailures;
        String visual = "";
        final Consumer<JSObject> recognize;
        PendingIntent stop;
        String blocked, lastMessage, choice, pendingImage;
        boolean frameSent;
        int appIndex, appCount = 1;
        long blockedAt, awayAt, thinkingAt, paused, launchAt, permissionAt;
        int permissionWindow = -1, frame, samples, capturedWindow, capturedSignature, reviewedStage, reviewedPage;
        boolean skipped, skipAttempted, waitingImage, dismissed, manual, searchRetried, scrollRetried;
        int visionErrors, captureErrors, picked = -1, reviewedSignature, failures, lastDismiss, lastEntry = -1;
        long retryVisionAt, failedAt, manualAt, dismissedAt;
        Button toggle;
        PhoneScreen scan;
        PhoneNavigation navigation = new PhoneNavigation();
        int frames;
        final long started = SystemClock.elapsedRealtime();
        long readyAt = started + 450, changedAt = started;
        int window = -1, pages, stage, signature, beforeScroll, stable;
        boolean appeared, awaitingScroll, checkedEditor, allowUserProgress;
        int dismissals;
        long editorUntil;
        int editorField;
        final SearchAttempt search = new SearchAttempt();
        LinearLayout bar;
        TextView status;
        Session(String job, String chat, String owner, PhoneFlow flow, boolean zh,
                Consumer<JSObject> recognize, Consumer<JSObject> ranker, BiConsumer<String, JSONArray> done) {
            this.reading = flow.readCount == 0 ? null : new PhoneReading(flow);
            this.ranker = ranker;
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

    private static final int SEARCH = 1, FIELD = 2, FILLED = 3, SUBMITTED = 4, LOCATE = 5, DETAIL = 6, RETURN = 7;

    /** Separate observation from submission so a live search never receives an
     * extra Enter. A rejected action is also one attempt, not a reason to retry. */
    static final class SearchAttempt {
        enum Step { WAIT, FOCUS, SUBMIT, CHECK_KEY, PROMPT, RESULTS, EMPTY, HANDOFF, UNVERIFIED }
        private PhoneScreen.Evidence before;
        private boolean focused, attempted, loading, alreadyEntered;
        private long promptAt = -1;

        void begin(PhoneScreen page) {
            before = page.evidence();
            alreadyEntered = page.entered;
        }

        Step next(PhoneScreen page, boolean submitted, long elapsed) {
            var now = page.evidence();
            // Never submit while the app itself is already searching. An exact
            // stale banner, a suggestion and a typed query are not evidence.
            if (now.empty() && !before.empty() && !page.suggestions && !page.loading) return Step.EMPTY;
            boolean heading = now.heading() && !before.heading();
            boolean matches = now.matches() != 0 && now.matches() != before.matches();
            boolean target = now.found() && !before.found();
            // Auto-search may leave the input in place. Do not treat an unrelated
            // recommendation or old empty-state banner as proof of completion.
            boolean leftEditor = !page.hasField();
            boolean resultPage = (submitted || leftEditor) && (matches || target);
            boolean live = page.entered && now.filteredSince(before);
            boolean visible = alreadyEntered && page.entered && (now.found() || page.reading != null) && now.matchingTitles() != 0;
            if (!now.empty() && (heading || (!page.suggestions && (resultPage || (matches && target) || live || visible))))
                return Step.RESULTS;
            if (page.loading && (submitted || page.entered) && promptAt < 0) loading = true;
            if (loading) return elapsed >= 15000 ? Step.UNVERIFIED : Step.WAIT;
            if (submitted) return elapsed >= 12000 ? Step.UNVERIFIED : Step.WAIT;
            // Once the user has been invited to submit, never race their tap.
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
            if (elapsed >= 4200) return prompt(elapsed);
            if (elapsed >= 2400) return Step.WAIT;
            return Build.VERSION.SDK_INT >= 33 && page.plainEnter() ? Step.CHECK_KEY : Step.WAIT;
        }

        private Step prompt(long elapsed) {
            promptAt = elapsed;
            return Step.PROMPT;
        }

        long deadline(boolean submitted) {
            return loading ? 15500 : submitted ? 12500 : promptAt >= 0 ? promptAt + 18500 : 9500;
        }
    }

    @Override protected void onServiceConnected() {
        super.onServiceConnected();
        try {
            scope(null);
            connected = new WeakReference<>(this);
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
        if (flow.readCount != 0) return false;
        return start(job, chat, owner, flow, zh, recognize, null, (status, ignored) -> done.accept(status));
    }

    boolean start(String job, String chat, String owner, PhoneFlow flow, boolean zh,
                  Consumer<JSObject> recognize, Consumer<JSObject> ranker, BiConsumer<String, JSONArray> done) {
        return start(job, chat, owner, flow, zh, recognize, ranker, done, 0, 1);
    }

    boolean start(String job, String chat, String owner, PhoneFlow flow, boolean zh,
                  Consumer<JSObject> recognize, Consumer<JSObject> ranker, BiConsumer<String, JSONArray> done,
                  int index, int count) {
        if (session != null || owner.equals(getPackageName()) || PhoneFlow.restricted(owner, "") || locked()) return false;
        removeReceipt();
        Session s = new Session(job, chat, owner, flow, zh, recognize, ranker, done);
        s.appIndex = index;
        s.appCount = count;
        // Late replies from a previous app cannot be applied to the next one.
        s.frame = index * 100_000;
        if (s.reading != null) s.reading.budget(32000 / count);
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

    private void stopFromNotice(String job) {
        Session s = session;
        if (s == null || !s.job.equals(job)) return;
        diagnostic(s, "stop", "notification");
        finish("stopped");
    }

    void cancel(String job) {
        if (session != null && session.job.equals(job)) finish("stopped");
    }

    @Override public void onAccessibilityEvent(AccessibilityEvent event) {
        Session s = session;
        if (s == null || event == null ||
                event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return;
        String owner = String.valueOf(event.getPackageName());
        if (!s.owner.equals(owner)) {
            for (String controller : PERMISSIONS) if (controller.equals(owner)) {
                String name = String.valueOf(event.getClassName()).toLowerCase(java.util.Locale.ROOT);
                if (owner.endsWith("permissioncontroller") || name.contains("permission")) {
                    // A protected system window may have no accessible id. Suspend
                    // immediately, even if its window list update has not arrived.
                    s.permissionAt = SystemClock.elapsedRealtime();
                    if (event.getWindowId() >= 0) s.permissionWindow = event.getWindowId();
                    if (!s.manual) {
                        try { pause(s, s.permissionAt, "permission"); }
                        catch (RuntimeException unavailable) { finish("stopped"); }
                    }
                }
                return;
            }
            return;
        }
        if (event.getWindowId() >= 0 && s.window != event.getWindowId()) {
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

    // Some Android permission controllers omit the accessibility window id or
    // briefly expose a focused but inactive window. This fallback may only pause.
    // Never traverse the tree, record labels, capture pixels or dispatch input here.
    private boolean permissionOwner() {
        var root = getRootInActiveWindow();
        if (root == null) return false;
        try {
            String owner = String.valueOf(root.getPackageName());
            for (String controller : PERMISSIONS) if (controller.equals(owner)) return true;
            return false;
        } finally {
            root.recycle();
        }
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
    private boolean identifiedOtherApp(Session s, int focused, long now) {
        var root = getRootInActiveWindow();
        if (root == null) return false;
        try {
            int id = root.getWindowId();
            if (id < 0 || id != focused) return false;
            String owner = String.valueOf(root.getPackageName());
            if (s.owner.equals(owner)) {
                closeEditor(s);
                invalidate(s);
                s.window = id;
                s.readyAt = now + 360;
                return false;
            }
            for (String controller : PERMISSIONS) if (controller.equals(owner)) {
                s.permissionWindow = id;
                return false;
            }
            return root.getPackageName() != null;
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
            if (now - s.started >= (s.reading != null ? 900_000 : 180_000) || (s.blocked != null && now - s.blockedAt >= 120_000)) {
                finish(s.blocked == null ? "timeout" : "handoff"); return;
            }
            if (s.editorUntil != 0 && now >= s.editorUntil) closeEditor(s);
            if (session != s) return;
            int window = focusedWindow();
            // Resolve ownership first. A same-app sheet can have exactly the
            // dimensions of a system prompt, yet contain only a dismissible update.
            boolean otherApp = window >= 0 && window != s.window && window != s.permissionWindow &&
                identifiedOtherApp(s, window, now);
            if (session != s) return;
            if (s.manual) {
                // Losing focus while the user is in control (keyboard or system
                // sheet) is not proof they switched apps. Never scan or act here.
                if (!otherApp) s.awayAt = 0;
                else if (s.awayAt == 0) s.awayAt = now;
                else if (now - s.awayAt > 1200) { finish("left"); return; }
            } else if (!otherApp && ((window >= 0 && (window == s.permissionWindow || coveredByDialog(s, window))) ||
                    (s.permissionAt != 0 && now - s.permissionAt < 450) ||
                    (window < 0 && ("permission".equals(s.blocked) || permissionOwner())))) {
                pause(s, now, "permission");
            } else if (window < 0 || window != s.window) {
                if (s.awayAt == 0) {
                    s.awayAt = now;
                    invalidate(s);
                }
                // The focus event for an app's next Activity can arrive after
                // its window. Do not inspect any other window in the meantime.
                if (now - s.awayAt > (s.appeared ? (window < 0 ? 1500 : 650) : 9000)) {
                    diagnostic(s, "interrupted", window < 0 ? "no-focus" : "other-window");
                    finish(s.appeared ? "left" : "no-window"); return;
                }
            } else {
                s.awayAt = 0;
                if (!s.appeared) s.changedAt = s.launchAt = now;
                s.appeared = true;
                if (s.waitingImage && now - s.thinkingAt > (s.pilot == null ? 12_000 : 24_000)) {
                    decision(s.job, s.frame, s.frameSent ? "unavailable" : "capture-timeout");
                }
                if (s.blocked == null && !s.waitingImage &&
                    (now - s.started - s.paused > (s.reading != null ? 300_000 : 90_000) || now - s.changedAt > (s.stage == SEARCH ? 16_000 : limit))) {
                    finish("timeout"); return;
                }
                if (now >= s.readyAt) inspect(s, now);
            }
        } catch (RuntimeException error) {
            finish("unsupported");
        }
        if (session == s) handler.postDelayed(this::tick, s.scan != null ? 12 : s.blocked != null && s.samples == 0 ? 480 : 220);
    }

    private void inspect(Session s, long now) {
        if (s.scan == null) {
            var root = getRootInActiveWindow();
            if (root == null) {
                unreadable(s, now, "no-root");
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
                invalidate(s);
                return;
            }
            var inspecting = s.reading != null && s.stage == DETAIL ? s.flow.forTitle(s.reading.title) : s.flow;
            s.scan = new PhoneScreen(root, s.owner, inspecting, true, s.stage == DETAIL);
        }
        if (!s.scan.scan(SystemClock.uptimeMillis() + 14)) return;
        try (var page = s.scan) {
            s.scan = null;
            if (page.sensitive) {
                pause(s, now, page.barrier, !page.barrier.equals(s.blocked) && page.nearPrompt(promptTop(), dp(108)));
                return;
            }
            if (page.incomplete) { unreadable(s, now, page.incompleteReason); return; }
            s.failedAt = 0;
            s.failures = 0;
            if (!active(s)) { invalidate(s); return; }
            if (s.blocked != null) { resume(s, page, now); return; }
            if (page.targets.policy) { pause(s, now, "policy"); return; }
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
            if (page.targets.canDismiss() && s.stage != DETAIL) {
                if (s.dismissals >= 2) { pause(s, now, "promotion"); return; }
                if (!s.dismissed || s.lastDismiss != page.signature) {
                    s.dismissed = true;
                    s.dismissals++;
                    s.lastDismiss = page.signature;
                    s.dismissedAt = now;
                    invalidate(s);
                    if (active(s) && page.targets.click(Kind.LATER, 0)) {
                        diagnostic(s, "dismiss", "promotion");
                        status(s, s.zh ? "已关闭推广，正在检查页面" : "Checking the page after dismissing the offer");
                    }
                } else if (now - s.dismissedAt > 2600) pause(s, now, "promotion");
                return;
            }
            if (s.awaitingScroll) {
                if (s.reading != null && !s.reading.isList(page)) {
                    if (now - s.changedAt > 3000) finishReading(s);
                    return;
                }
                if (page.pageSignature == s.beforeScroll) {
                    if (now - s.changedAt > 2300) {
                        if (!s.scrollRetried && page.canScroll() && active(s) && page.turn(s.flow)) {
                            s.scrollRetried = true;
                            diagnostic(s, "retry", "scroll");
                            waitFor(s, now, LOCATE, "页面没动，正在重新翻页", "Trying to scroll again");
                        } else finish("unchanged");
                    }
                    return;
                }
                s.pages++;
                s.scrollRetried = false;
                s.awaitingScroll = false;
            }
            if (s.signature != page.signature || s.stable == 0) {
                s.signature = page.signature;
                s.stable = 1;
                return;
            }
            if (!active(s)) { finish("left"); return; }
            if (s.pilot != null && (s.pilot.window != s.window || s.pilot.signature != page.signature)) {
                invalidate(s);
                return;
            }
            if (s.reading != null && s.reading.pending(page, now)) return;
            if (s.stage == DETAIL) { verifyDetail(s, page, now); return; }
            if (s.stage == RETURN) {
                if (!s.reading.returnedToList(page)) {
                    if (now - s.changedAt > 4500) finishReading(s);
                    return;
                }
                waitFor(s, now, LOCATE, "已回到列表，正在找下一篇", "Back in results · Finding the next item");
                return;
            }
            if (s.reading != null && s.stage == LOCATE) { readNext(s, page, now); return; }
            if (s.allowUserProgress && (s.stage == SEARCH || s.stage == FIELD)) {
                // The user can finish the search during a handoff. A generic
                // "results" label without the requested term is not sufficient.
                if (page.evidence().heading() && page.results && !page.suggestions &&
                        (page.evidence().matches() != 0 || page.found || page.entered)) {
                    s.allowUserProgress = false;
                    if (s.flow.target.isEmpty() && s.reading == null) { finish("results"); return; }
                    waitFor(s, now, LOCATE, "正在查找指定内容", "Locating the item");
                    return;
                }
                if (page.hasField()) s.allowUserProgress = false;
            }
            // Do not send a previous search to the model just to report that
            // it cannot be replaced.
            if (s.stage != LOCATE && page.occupied) { finish("occupied"); return; }
            if (recognizing(s, page, now)) return;
            if (s.stage == LOCATE) {
                locate(s, page, now);
                return;
            }
            if (page.ambiguous && (page.hasField() || s.picked < 0)) {
                if (now - s.changedAt > 3500) pause(s, now, "ambiguous");
                return;
            }
            if (s.stage == SEARCH || s.stage == FIELD) {
                if (page.hasField()) {
                    // Bind before writing: filling a field can invalidate a late editor connection.
                    if (!page.entered && openEditor(s, page, now)) return;
                    if (!active(s)) { finish("left"); return; }
                    s.search.begin(page);
                    if (!page.entered && !page.fill(s.flow)) { finish("unsupported"); return; }
                    waitFor(s, now, FILLED, "正在核对搜索词", "Checking the search field");
                } else if (s.stage == SEARCH && (page.hasButton() || page.targets.count(Kind.SEARCH) > 0)) {
                    int chosen = s.picked;
                    s.picked = -1;
                    boolean ok = chosen >= 0 ? page.targets.click(Kind.SEARCH, chosen) :
                        page.hasButton() ? page.openSearch() :
                        page.targets.count(Kind.SEARCH) == 1 && page.targets.click(Kind.SEARCH, 0);
                    if (ok) {
                        s.lastEntry = page.signature;
                        waitFor(s, now, FIELD, "正在打开搜索", "Opening search");
                    } else if (now - s.changedAt > 3500) pause(s, now, "search");
                } else if (s.stage == FIELD && now - s.changedAt > 2400 &&
                        !s.searchRetried && page.targets.count(Kind.SEARCH) == 1) {
                    s.searchRetried = true;
                    diagnostic(s, "retry", s.lastEntry == page.signature ? "search-same" : "search-new");
                    if (active(s) && page.targets.click(Kind.SEARCH, 0))
                        waitFor(s, now, FIELD, "正在重新打开搜索", "Trying the search entry again");
                } else if (now - s.changedAt > 7000) pause(s, now, "search");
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
                    if (s.reading != null) {
                        waitFor(s, now, LOCATE, "正在筛选搜索结果", "Checking matching results");
                        return;
                    }
                    if (s.flow.target.isEmpty()) { finish("results"); return; }
                    s.stage = LOCATE;
                    s.changedAt = now;
                    locate(s, page, now);
                }
                case HANDOFF -> finish("manual-search");
                case UNVERIFIED -> finish("unverified");
                case WAIT -> {
                    if (page.loading) status(s, s.zh ? "正在等搜索结果" : "Waiting for results");
                }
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
        if (page.found && !s.flow.openDetail) { finish("found"); return; }
        if (s.flow.openDetail && (page.targets.exactText || page.targets.openedTitle())) {
            if (page.targets.openedTitle() && !page.hasField() && !page.suggestions) {
                if (!s.flow.expand || page.targets.collapsed) {
                    finish(s.flow.expand ? "expanded" : "detail");
                    return;
                }
                s.navigation.alreadyOpen(now);
                waitFor(s, now, DETAIL, "正在查看正文", "Checking the article");
                return;
            }
            int number = page.targets.count(Kind.DETAIL);
            s.picked = -1;
            if ((page.suggestions && !page.evidence().heading()) || number != 1) {
                if (now - s.changedAt > 2500) pause(s, now, "detail");
                return;
            }
            if (active(s) && page.targets.click(Kind.DETAIL, 0)) {
                s.navigation.begin(page, now);
                waitFor(s, now, DETAIL, "正在核对打开的内容", "Checking the opened item");
            } else if (now - s.changedAt > 2500) finish("detail-unverified");
            return;
        }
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

    private void finishReading(Session s) {
        finish(s.reading.enough() ? "read" : s.reading.size() > 0 ? "read-partial" : "read-unavailable");
    }

    // A model response is bound to one complete, stable inspection. Re-scan after
    // capture and again after inference. Keep the deterministic path if offline.
    private String choose(Session s, PhoneScreen page, long now, boolean detail, java.util.List<String> candidates) {
        var task = s.reading;
        if (s.pilot != null) {
            var pilot = s.pilot;
            if (!pilot.matches(page, s.window, detail, candidates)) { invalidate(s); return null; }
            if (s.waitingImage) {
                if (!s.frameSent && s.pendingImage != null && active(s)) {
                    if (!s.pendingImage.isEmpty()) {
                        if (!page.readingImageAllowed()) { invalidate(s); return null; }
                        pilot.sentImage = true;
                        pilot.observation.put("image", s.pendingImage);
                    }
                    s.pendingImage = null;
                    s.frameSent = true;
                    s.ranker.accept(pilot.observation);

                }
                return null;
            }
            String choice = s.choice;
            s.choice = null;
            s.pilot = null;
            s.visual = pilot.visual;
            if (choice == null || "unavailable".equals(choice)) {
                s.decisionFailures++;
                return "local";
            }
            s.decisionFailures = 0;
            if ("handoff".equals(choice)) { pause(s, now, "handoff"); return null; }
            if ("wait".equals(choice)) {
                task.waits++;
                task.feedback = "waited";
                s.readyAt = now + 850;
                s.stable = 0;
                status(s, s.zh ? "正在等页面加载" : "Waiting for the page");
                return null;
            }
            task.waits = 0;
            return choice;
        }
        s.visual = "";
        if (s.ranker == null || s.decisionFailures >= 2 || s.decisions >= Math.min(80, 14 + 5 * s.flow.readCount))
            return "local";
        var pilot = new PhonePilot(s.flow, task, page, s.window, s.pages, detail, candidates);
        s.decisions++;
        s.pilot = pilot;
        s.waitingImage = true;
        s.frameSent = false;
        s.capturedWindow = s.window;
        s.capturedSignature = page.signature;
        s.thinkingAt = now;
        int frame = ++s.frame;
        pilot.observation.put("job", s.job).put("frame", frame);
        String count = task.size() + "/" + s.flow.readCount;
        status(s, s.zh ? (detail ? "正在核对文章内容 · " : "正在筛选相关内容 · ") + count
            : (detail ? "Checking article · " : "Choosing results · ") + count);
        if (s.recognize != null && Build.VERSION.SDK_INT >= 34 && page.readingImageAllowed() && s.captureErrors < 2) {
            s.frames++;
            try {
                PhoneVision.read(this, s.window, handler, (jpeg, secure) -> {
                    if (session != s || s.pilot != pilot || !s.waitingImage || s.frame != frame) return;
                    if (secure) { pause(s, SystemClock.elapsedRealtime(), "secure"); return; }
                    if (!active(s)) { invalidate(s); return; }
                    if (s.scan != null) { s.scan.close(); s.scan = null; }
                    if (jpeg == null) s.captureErrors++;
                    else s.captureErrors = 0;
                    s.pendingImage = jpeg == null ? "" : jpeg;
                });
            } catch (RuntimeException unavailable) { s.pendingImage = ""; s.captureErrors++; }
        } else s.pendingImage = "";
        return null;
    }

    private void readNext(Session s, PhoneScreen page, long now) {
        var task = s.reading;
        if (task.enough() || task.exhausted()) { finishReading(s); return; }
        if (!task.isList(page)) {
            if (s.pilot != null) invalidate(s);
            if (now - s.changedAt > 3300) finishReading(s);
            return;
        }
        var candidates = task.options(page);
        String choice = choose(s, page, now, false, candidates);
        if (choice == null || !active(s)) return;
        if (choice.equals("finish")) { finishReading(s); return; }
        if (choice.startsWith("tab")) {
            if (page.targets.click(Kind.TAB, choice.charAt(3) - '1')) {
                task.changed(choice, page, now);
                waitFor(s, now, LOCATE, "正在切换栏目，核对新结果", "Checking the new results tab");
            } else { task.feedback = "tab-failed"; s.stable = 0; }
            return;
        }
        if (choice.equals("skip")) {
            task.skip(candidates);
            task.feedback = "skipped";
        }
        String selected = choice.startsWith("pick") ? candidates.get(choice.charAt(4) - '1') :
            choice.equals("local") ? task.localChoice(candidates) : "";
        if (!selected.isEmpty()) {
            if (task.recordNotePreview(page, selected)) {
                if (task.enough()) { finishReading(s); return; }
                task.feedback = "preview";
                String count = task.size() + "/" + s.flow.readCount;
                waitFor(s, now, LOCATE, "已读到笔记预览 " + count, "Read note previews " + count);
                return;
            }
            if (active(s) && page.targets.openTitle(selected)) {
                task.begin(page, selected);
                s.navigation = new PhoneNavigation();
                s.navigation.begin(page, now);
                String progress = (task.size() + 1) + "/" + s.flow.readCount;
                waitFor(s, now, DETAIL, "正在核对正文 " + progress, "Verifying text " + progress);
            } else {
                task.skip(java.util.Collections.singletonList(selected));
                task.feedback = "open-failed";
                s.stable = 0;
            }
            return;
        }
        if (!task.canScrollResults(page, s.pages)) {
            if (s.ranker != null || now - s.changedAt > 1700) finishReading(s);
            return;
        }
        if (!active(s) || !page.turn(s.flow)) { finishReading(s); return; }
        task.scrolled(page);
        task.feedback = "next-page";
        s.beforeScroll = page.pageSignature;
        s.awaitingScroll = true;
        waitFor(s, now, LOCATE, "正在翻页查找更多内容", "Looking for more results");
    }

    private void readDetail(Session s, PhoneScreen page, long now, PhoneNavigation.Step step) {
        var task = s.reading;
        if (step == PhoneNavigation.Step.WAIT) return;
        if (step != PhoneNavigation.Step.DONE && step != PhoneNavigation.Step.BACK) {
            finishReading(s);
            return;
        }
        boolean read = false;
        if (step == PhoneNavigation.Step.DONE) {
            if (page.targets.openedNote() || !page.safeExcerpt()) { finishReading(s); return; }
            if (page.reading.excerpt().isEmpty() && !page.reading.hasGraphic && now - s.changedAt < 2400) return;
            String choice = choose(s, page, now, true, java.util.Collections.emptyList());
            if (choice == null || !active(s)) return;
            if (choice.equals("expand") && page.targets.click(Kind.EXPAND, 0)) {
                task.changed(choice, page, now);
                waitFor(s, now, DETAIL, "正在展开正文", "Expanding the article");
                return;
            }
            if (!choice.equals("skip")) {
                task.collect(page, s.visual);
                if (choice.equals("more") && page.turn(s.flow)) {
                    task.changed(choice, page, now);
                    waitFor(s, now, DETAIL, "正在往下读，查找缺少的信息", "Reading further for missing details");
                    return;
                }
                read = task.record();
            }
        }
        diagnostic(s, "article", read ? "verified" : "skipped");
        task.feedback = read ? "kept" : step == PhoneNavigation.Step.BACK ? "wrong-page" : "insufficient";
        if (task.enough() || task.exhausted() || page.targets.count(Kind.BACK) != 1 ||
                !page.safeExcerpt() || !active(s) || !page.targets.click(Kind.BACK, 0)) {
            finishReading(s);
            return;
        }
        String progress = task.size() + "/" + s.flow.readCount;
        waitFor(s, now, RETURN, read ? "已读取 " + progress + "，正在返回列表" : "这篇没读到，正在返回列表",
            read ? "Read " + progress + " · Returning to results" : "No verified text · Returning to results");
    }

    private void verifyDetail(Session s, PhoneScreen page, long now) {
        var step = s.navigation.inspect(page, s.flow.expand, now);
        if (s.reading != null) { readDetail(s, page, now, step); return; }
        switch (step) {
            case DONE -> finish("detail");
            case EXPANDED -> finish("expanded");
            case UNKNOWN -> finish("detail-unverified");
            case NOT_EXPANDED -> finish("expand-unverified");
            case EXPAND, BACK -> {
                boolean back = step == PhoneNavigation.Step.BACK;
                if (active(s) && page.targets.click(back ? Kind.BACK : Kind.EXPAND, 0)) {
                    s.navigation.acted(step, page, now);
                    diagnostic(s, "navigation", back ? "return" : "expand");
                    waitFor(s, now, DETAIL, back ? "打开的内容不符，正在返回列表" : "正在展开正文",
                        back ? "Wrong item, returning to results" : "Expanding text");
                } else finish(back ? "detail-unverified" : "expand-unverified");
            }
            case WAIT -> { }
        }
    }

    private void unreadable(Session s, long now, String reason) {
        invalidate(s);
        if (s.failedAt == 0) {
            s.failedAt = now;
            diagnostic(s, "rescan", reason);
        }
        if (now - s.failedAt > 5000) { finish("unreadable"); return; }
        s.readyAt = now + Math.min(850, ++s.failures * 160);
        if (s.blocked == null) status(s, s.zh ? "页面正在变化，稍后再看" : "Waiting for the page to settle");
    }

    private void waitFor(Session s, long now, int stage, String zh, String en) {
        s.picked = -1;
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
        if (s.appCount > 1) message = (s.appIndex + 1) + "/" + s.appCount + " · " + message;
        if (session != s || message.equals(s.lastMessage)) return;
        s.lastMessage = message;
        s.status.setText(message);
        String chip = s.manual || s.blocked != null ? (s.zh ? "已暂停" : "Paused")
            : s.waitingImage ? (s.zh ? "识别中" : "Reading")
            : s.awaitingScroll ? (s.zh ? "翻页中" : "Scroll")
            : s.stage == FILLED || s.stage == SUBMITTED ? (s.zh ? "搜索中" : "Search")
            : (s.zh ? "操作中" : "Active");
        BackgroundReplyService.phoneProgress(s.chat, s.job, message, chip, s.stop);
    }

    private void invalidate(Session s) {
        if (s.scan != null) { s.scan.close(); s.scan = null; }
        s.picked = -1;
        s.pendingImage = null;
        var receiver = s.pilot != null ? s.ranker : s.recognize;
        s.pilot = null;
        s.visual = "";
        if (s.frameSent && s.waitingImage && receiver != null) {
            try {
                receiver.accept(new JSObject().put("job", s.job).put("frame", s.frame + 1).put("stage", "cancel"));
            } catch (RuntimeException ignored) { /* The web view might already have detached. */ }
        }
        s.frameSent = false;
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
        s.toggle.setVisibility(android.view.View.GONE);
        diagnostic(s, "paused", reason);
        String action = switch (reason) {
            case "permission" -> s.zh ? "请你处理系统弹窗" : "Please handle the system prompt";
            case "search", "ambiguous" -> s.zh ? "请点开要用的搜索框" : "Open the search field to use";
            case "policy" -> s.zh ? "请你查看并选择是否同意" : "Please review the terms yourself";
            case "promotion" -> s.zh ? "请关闭挡住页面的弹窗" : "Please close the pop-up";
            case "detail" -> s.zh ? "请打开你想看的那一项" : "Open the result you meant";
            case "secure", "protected" -> s.zh ? "当前页面受保护，请你操作" : "This screen is protected";
            case "private-control" -> s.zh ? "请你处理当前操作或返回" : "Complete this step yourself or go back";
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
        if (page.targets.policy || ("promotion".equals(s.blocked) && page.targets.canDismiss())) return;
        if (("search".equals(s.blocked) || "ambiguous".equals(s.blocked)) &&
            !(page.evidence().heading() && page.results && !page.suggestions && (page.evidence().matches() != 0 || page.found || page.entered)) &&
            (!page.hasField() || page.ambiguous)) return;
        if ("detail".equals(s.blocked) && !(page.targets.openedTitle() && !page.hasField())) return;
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
        s.navigation.extend(duration);
        // Keep the exact stage, including whether Search was already submitted.
        s.changedAt += duration;
        if (s.stage == SEARCH || s.stage == FIELD) s.changedAt = now;
        s.allowUserProgress = true;
        s.permissionWindow = -1;
        s.permissionAt = 0;
        s.blocked = null;
        s.toggle.setVisibility(android.view.View.VISIBLE);
        s.stable = 0;
        s.readyAt = now + 200;
        var params = (WindowManager.LayoutParams) s.bar.getLayoutParams();
        params.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = dp(62);
        params.width = Math.min(dp(342), getResources().getDisplayMetrics().widthPixels - dp(24));
        s.status.setOnClickListener(null);
        s.status.setClickable(false);
        s.status.setMaxLines(2);
        status(s, s.zh ? "已返回应用，继续操作" : "Back in the app · Resuming");
        getSystemService(WindowManager.class).updateViewLayout(s.bar, params);
        diagnostic(s, "resumed", "stable");
    }

    void decision(String job, int frame, String value) { decision(job, frame, value, ""); }

    void decision(String job, int frame, String value, String visualText) {
        Session s = session;
        if (s == null || !s.job.equals(job) || !s.waitingImage || s.frame != frame) return;
        long elapsed = SystemClock.elapsedRealtime() - s.thinkingAt;
        s.changedAt += elapsed;
        s.paused += elapsed;
        s.waitingImage = false;
        s.navigation.extend(elapsed);
        s.choice = s.pilot != null ? s.pilot.accept(value, visualText) : switch (value) {
            case "search", "scroll", "found", "results", "empty", "wait", "handoff",
                 "capture-timeout", "capture-failed",
                 "pick1", "pick2", "pick3", "pick4", "pick5", "pick6" -> value;
            default -> "unavailable";
        };
        s.frameSent = false;
        s.pendingImage = null;
        if (s.scan != null) { s.scan.close(); s.scan = null; }
        diagnostic(s, "recognition", s.choice.startsWith("pick") || s.choice.startsWith("tab") ? "selected" : s.choice);
    }

    private boolean recognizing(Session s, PhoneScreen page, long now) {
        if (s.recognize == null || Build.VERSION.SDK_INT < 34) return false;
        if (s.reading != null && (!page.readingImageAllowed() || s.stage != SEARCH)) return false;
        // Two identically named items require a human choice. The model has
        // no evidence of which one the user meant and may not choose at random.
        Kind kind = s.stage == SEARCH && !page.hasField() ? Kind.SEARCH : null;
        int count = kind == null ? 0 : page.targets.count(kind);
        if (s.waitingImage || s.choice != null) {
            if (s.window != s.capturedWindow || s.capturedSignature != page.signature || !page.imageAllowed()) {
                invalidate(s);
                return true;
            }
            if (s.waitingImage) {
                // A new full scan must agree with the capture. Never forward a
                // pending image while waiting for a person or inspecting a sheet.
                if (s.pendingImage != null && active(s)) {
                    var event = new JSObject().put("job", s.job).put("frame", s.frame).put("image", s.pendingImage)
                        .put("stage", s.stage == LOCATE ? "locate" : s.stage >= FILLED ? "results" : "search");
                    if (count > 0) event.put("candidates", page.targets.boxes(kind));
                    s.pendingImage = null;
                    s.frameSent = true;
                    s.recognize.accept(event);
                }
                return true;
            }
            String choice = s.choice;
            s.choice = null;
            if (choice.equals("handoff")) { pause(s, now, "handoff"); return true; }
            if (choice.equals("unavailable") || choice.startsWith("capture-")) {
                // Failing to obtain an Android window image is not an API failure.
                // Do not spend the model retry before it received a usable frame.
                boolean capture = choice.startsWith("capture-");
                if (capture) s.captureErrors++;
                else s.visionErrors++;
                s.retryVisionAt = now + (capture ? 650 : 1300);
                status(s, s.zh ? "正在用手机识别控件" : "Checking controls on this device");
                // Retry once for ambiguous targets. Simple local work can continue immediately.
                return s.visionErrors < 2 && s.captureErrors < 2 && count > 1;
            }
            s.visionErrors = 0;
            if (choice.equals("wait") && s.frames < 10) {
                s.readyAt = now + 1100;
                status(s, s.zh ? "正在等页面加载" : "Waiting for the screen");
                return true;
            }
            s.reviewedStage = s.stage;
            s.reviewedPage = s.pages;
            s.reviewedSignature = page.signature;
            if (choice.startsWith("pick")) {
                int index = choice.charAt(4) - '1';
                if (index >= 0 && index < count) s.picked = index;
            }
            boolean afterQuery = s.stage == SUBMITTED || s.stage == FILLED && !page.entered;
            if (choice.equals("found") && !s.flow.openDetail && !page.suggestions &&
                    !s.flow.target.isEmpty() && (s.stage == LOCATE || afterQuery)) {
                finish("found"); return true;
            }
            if (afterQuery && !page.suggestions && choice.equals("empty")) { finish("empty"); return true; }
            if (afterQuery && !page.suggestions && choice.equals("results")) {
                if (s.flow.target.isEmpty() && s.reading == null) { finish("results"); return true; }
                waitFor(s, now, LOCATE, "正在查找指定内容", "Locating the requested text");
                return true;
            }
            // An unexpected classification does not grant an action or imply a private screen.
            return false;
        }
        if (!page.imageAllowed() || s.visionErrors >= 2 || s.captureErrors >= 2 || s.frames >= 10 ||
                (s.reviewedStage == s.stage && s.reviewedPage == s.pages && s.reviewedSignature == page.signature)) return false;
        if (s.stage == SEARCH && (page.hasField() || (count <= 1 && page.hasButton() && !page.ambiguous))) return false;
        if (s.stage == FIELD || (s.stage >= FILLED && page.loading) || (s.stage == FILLED && page.entered) ||
                (s.stage == SUBMITTED && (now - s.changedAt < 700 || page.results || page.empty))) return false;
        if (s.stage == SEARCH && count == 0 && now - s.changedAt < 1600) return true;
        if (s.stage == LOCATE && (s.flow.openDetail || s.flow.target.isEmpty() || page.found || s.pages >= s.flow.pages)) return false;
        if (now < s.retryVisionAt) return count > 1;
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
                    if (jpeg == null) { decision(s.job, frame, "capture-failed"); return; }
                    s.captureErrors = 0;
                    if (!active(s) || s.window != s.capturedWindow) { invalidate(s); return; }
                    if (s.scan != null) { s.scan.close(); s.scan = null; }
                    s.pendingImage = jpeg;
                } catch (RuntimeException failure) { decision(s.job, frame, "capture-failed"); }
            });
        } catch (RuntimeException failure) { decision(s.job, frame, "capture-failed"); }
        return true;
    }

    private int dp(int value) { return Math.round(getResources().getDisplayMetrics().density * value); }

    private int promptTop() {
        if (Build.VERSION.SDK_INT < 30) return dp(44);
        var insets = getSystemService(WindowManager.class).getCurrentWindowMetrics().getWindowInsets();
        int system = android.view.WindowInsets.Type.statusBars() | android.view.WindowInsets.Type.displayCutout();
        return Math.max(dp(36), insets.getInsetsIgnoringVisibility(system).top + dp(12));
    }

    // A deliberate manual pause is independent of a sign-in handoff. A change
    // of page must never restart the task while the user is in control.
    void toggleManual() {
        Session s = session;
        if (s == null || s.blocked != null) return;
        long now = SystemClock.elapsedRealtime();
        if (!s.manual) {
            closeEditor(s);
            if (session != s) return;
            invalidate(s);
            s.manual = true;
            s.manualAt = now;
            s.toggle.setText(s.zh ? "继续" : "Resume");
            status(s, s.zh ? "已暂停，你可以操作" : "Paused for you");
            diagnostic(s, "paused", "user");
        } else {
            if (locked()) { finish("left"); return; }
            int window = focusedWindow();
            if (window >= 0 && window != s.window && identifiedOtherApp(s, window, now)) {
                finish("left"); return;
            }
            if (session != s || !active(s)) return;
            long duration = now - s.manualAt;
            s.awayAt = 0;
            s.paused += duration;
            s.changedAt += duration;
            s.navigation.extend(duration);
            s.allowUserProgress = true;
            s.manual = false;
            s.readyAt = now + 260;
            s.toggle.setText(s.zh ? "暂停" : "Pause");
            status(s, s.zh ? "正在核对当前进度" : "Checking progress");
            diagnostic(s, "resumed", "user");
        }
    }

    private Button control(String label) {
        Button b = new Button(this, null, android.R.attr.borderlessButtonStyle);
        b.setText(label);
        b.setTextSize(14);
        b.setTextColor(0xffb4cdff);
        b.setAllCaps(false);
        b.setMinWidth(dp(48));
        b.setMinimumWidth(dp(48));
        b.setPadding(dp(7), 0, dp(7), 0);
        b.setMinHeight(dp(48));
        return b;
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
        s.toggle = control(s.zh ? "暂停" : "Pause");
        s.toggle.setOnClickListener(v -> { if (session == s) toggleManual(); });
        bar.addView(s.toggle);
        Button stop = control(s.zh ? "停止" : "Stop");
        stop.setTextColor(0xffffb9b5);
        stop.setOnClickListener(v -> { if (session == s) finish("stopped"); });
        bar.addView(stop);
        int width = Math.min(dp(342), getResources().getDisplayMetrics().widthPixels - dp(24));
        var params = new WindowManager.LayoutParams(width, -2, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        params.y = dp(62);
        params.setTitle("FreeSeek");
        getSystemService(WindowManager.class).addView(bar, params);
        s.bar = bar;
        s.status = status;
        // A user tap must not queue behind background work such as boot broadcasts.
        var cancel = new Intent(this, StopReceiver.class)
            .addFlags(Intent.FLAG_RECEIVER_FOREGROUND)
            .setData(android.net.Uri.parse("freeseek-phone:" + s.job))
            .putExtra("job", s.job);
        s.stop = PendingIntent.getBroadcast(this, 0, cancel, PendingIntent.FLAG_IMMUTABLE);
    }

    private void finish(String reason) {
        Session s = session;
        if (s == null) return;
        if (s.reading != null && (reason.equals("timeout") || reason.equals("unchanged") || reason.equals("unreadable"))
                && s.blocked == null && s.reading.size() > 0 && active(s)) reason = "read-partial";
        // A new launch is never allowed after the user switched away, locked or stopped.
        if (s.appIndex + 1 < s.appCount && PhoneRoute.advance(reason) && (!active(s) || s.blocked != null || s.manual))
            reason = "left";
        session = null;
        invalidate(s);
        BackgroundReplyService.phoneProgress(s.chat, s.job, null, null, null);
        if (s.stop != null) s.stop.cancel();
        diagnostic(s, "finished", reason);
        handler.removeCallbacksAndMessages(null);
        try { scope(null); } catch (RuntimeException ignored) { /* disconnected */ }
        if (s.appeared && s.bar != null && (s.appIndex + 1 == s.appCount || !PhoneRoute.advance(reason)) && !"left".equals(reason) && !"stopped".equals(reason) && current() == this && !locked()) {
            String message = switch (reason) {
                case "read", "read-partial" -> {
                    String count = s.reading.size() + "/" + s.flow.readCount;
                    yield s.zh ? "已读到 " + count + " 条" + (s.reading.hasPreviews ? "（含预览）" : "正文片段") + "，回到对话查看" :
                        "Read " + count + (s.reading.hasPreviews ? " (includes previews)" : " excerpts") + " · See the chat";
                }
                case "read-unavailable" -> s.zh ? "没读到可核对的正文" : "No verified text to read";
                case "detail" -> s.zh ? "已打开指定详情" : "Opened the requested item";
                case "expanded" -> s.zh ? "已展开全文" : "Expanded the text";
                case "detail-unverified" -> s.zh ? "未确认打开指定内容，已停止" : "Item not verified. Stopped.";
                case "expand-unverified" -> s.zh ? "已打开详情，未确认展开全文" : "Item opened. Text expansion not verified.";
                case "unreadable" -> s.zh ? "暂时看不清页面，已停止" : "Screen unavailable. Stopped.";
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
                receipt.removeViews(1, receipt.getChildCount() - 1);
                receipt.setMinimumHeight(dp(56));
                receipt.setPadding(dp(12), dp(4), dp(12), dp(4));
                s.status.setGravity(Gravity.CENTER);
                s.status.setMaxLines(3);
                s.status.setText(getString(R.string.phone_assist_receipt, getString(R.string.app_name), message));
                getSystemService(WindowManager.class).updateViewLayout(receipt, params);
                handler.postDelayed(this::removeReceipt, 1700);
            } catch (RuntimeException unavailable) { removeReceipt(); }
        } else {
            receipt = s.bar;
            removeReceipt();
        }
        s.done.accept(reason, reason.equals("read") || reason.equals("read-partial") ? s.reading.excerpts : null);
    }

    private void removeReceipt() {
        if (receipt == null) return;
        try { getSystemService(WindowManager.class).removeViewImmediate(receipt); }
        catch (RuntimeException ignored) { /* removed by the system */ }
        receipt = null;
    }

    @Override public void onInterrupt() { finish("stopped"); }
    private void detach() {
        var reference = connected;
        if (reference.get() == this) reference.clear();
        finish("stopped");
        handler.removeCallbacksAndMessages(null);
        removeReceipt();
    }
    @Override public boolean onUnbind(android.content.Intent intent) {
        detach();
        return super.onUnbind(intent);
    }
    @Override public void onDestroy() {
        detach();
        super.onDestroy();
    }
}

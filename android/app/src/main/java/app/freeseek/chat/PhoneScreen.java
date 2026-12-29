package app.freeseek.chat;

import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.EditorInfo;
import java.util.ArrayList;
import java.util.Locale;
import java.util.regex.Pattern;

/** An in-memory inspection of one visible, selected application window. Only explicitly approved read requests can return verified excerpts. */
final class PhoneScreen implements AutoCloseable {
    private final ArrayList<AccessibilityNodeInfo> nodes = new ArrayList<>();
    private final ArrayList<AccessibilityNodeInfo> parents = new ArrayList<>();
    private final java.util.BitSet inList = new java.util.BitSet();
    private static final Pattern SEARCH_LOADING = Pattern.compile(
        "(?i)^(?:正在搜索|搜索中|正在查找|正在加载(?:结果)?|加载中|searching|loading(?: results)?)[. …。]*$");
    boolean loading;
    private int titles, matchingTitles;
    private AccessibilityNodeInfo field, searchButton, scrollable, skip;
    boolean splash;
    private boolean duplicateSkip;
    private AccessibilityNodeInfo adBadge;
    String barrier;
    private final Rect barrierBounds = new Rect();
    private final Rect bounds = new Rect();
    private static final Pattern SKIP = Pattern.compile(
        "(?i)^(?:(?:广告|廣告|ad)\\s*)?(?:[0-9]{1,2}\\s*(?:s|秒)?\\s*\\|?\\s*)?(?:跳过(?:广告)?|跳過(?:廣告)?|skip(?: ad)?)" +
        "(?:\\s*\\|?\\s*[(（]?[0-9]{1,2}\\s*(?:s|秒)?[)）]?)?$");
    private static final Pattern PERMISSION = Pattern.compile(
        "(?i)^(?:权限申请|权限请求|权限说明|请求权限|仅在使用(?:该|此)?应用时允许|仅这一次|允许本次使用|while using the app|only this time|permission request)$");
    private static final Pattern SKIP_ICON = Pattern.compile("(?i)^(?:btn_|iv_)?(?:skip_ad|ad_skip|splash_skip|skip_splash)(?:_btn|_button)?$");
    private static final Pattern EXPLANATION = Pattern.compile(
        "(?i)^(?:请登录后(?:查看更多|查看全部|查看完整内容)|请登录后再试|如何保护(?:密码|验证码)|如何防范验证码诈骗|sign in to see more)[。.!！]?$");
    private static final Pattern AD_BADGE = Pattern.compile("(?i)^(?:广告|廣告|赞助广告|ad|advertisement)$");
    private static final Pattern PAYMENT = Pattern.compile("(?i)^(?:支付|付款|转账|转账金额|支付金额|收款人|确认订单|pay|payment|transfer money|recipient bank)$");
    private static final Pattern VERIFICATION = Pattern.compile(
        "(?i)密码|口令|验证码|动态码|人脸识别|指纹验证|登录|安全验证|身份验证|\\b(password|passcode|otp|verification code|sign in|log in)\\b");
    private static final Pattern SECRET = Pattern.compile(
        "(?i)密码|口令|验证码|动态码|银行卡|身份验证|安全验证|人脸识别|指纹验证|确认支付|确认付款|收银台|确认购买|确认下单|确认授权|授权登录|请.{0,4}登录|\\b(passcode|password|otp|pin|verification code|credit card|confirm purchase|sign in to|log in to|checkout|pay now)\\b");
    boolean sensitive, incomplete, occupied, entered, found, results, empty, ambiguous, suggestions;
    private int editors;
    int signature = 1, pageSignature = 1;
    private boolean resultHeading;
    private int querySignature;
    private long scrollArea;
    private String searchFieldIdentity = "";
    private final String owner;
    private final int window;

    private static String str(CharSequence value) {
        if (value == null || value.length() > 1024) return "";
        return value.toString().trim();
    }

    private static boolean has(AccessibilityNodeInfo node, int id) {
        for (var action : node.getActionList()) if (action.getId() == id) return true;
        return false;
    }

    static boolean search(String label) {
        return label.equalsIgnoreCase("search") || label.equalsIgnoreCase("find")
            || label.equals("搜索") || label.equals("搜一搜") || label.equals("查找")
            || label.equals("搜尋") || label.equals("搜索按钮") || label.equalsIgnoreCase("search button");
    }

    private static boolean loginLink(String label) {
        return switch (label.toLowerCase(Locale.ROOT)) {
            case "登录", "登入", "去登录", "立即登录", "登录/注册", "注册/登录",
                 "login", "log in", "sign in", "sign-in" -> true;
            default -> false;
        };
    }

    private static boolean safeTextType(int type) {
        int variation = type & InputType.TYPE_MASK_VARIATION;
        return (type & InputType.TYPE_MASK_CLASS) == InputType.TYPE_CLASS_TEXT &&
            (variation == InputType.TYPE_TEXT_VARIATION_NORMAL ||
             variation == InputType.TYPE_TEXT_VARIATION_FILTER ||
             variation == InputType.TYPE_TEXT_VARIATION_WEB_EDIT_TEXT);
    }

    final PhoneTargets targets;
    final PhoneReading.Scan reading;
    private boolean unsafeReading;
    boolean safeReadingList() {
        return !unsafeReading && editors == (entered ? 1 : 0) && !targets.selecting() && !ambiguous;
    }

    boolean safeExcerpt() {
        return !unsafeReading && editors == 0 && !incomplete && !sensitive && !splash &&
            !loading && !suggestions && !targets.selecting() && !targets.termsLink && !targets.promotion;
    }
    boolean canOpenTitle(String title) { return targets.canOpenTitle(title); }

    private final PhoneFlow flow;
    private int cursor, childIndex = -1;
    private boolean suppressImage, possiblePinAction;
    private final boolean verifyingDetail;
    String incompleteReason = "stale";

    PhoneScreen(AccessibilityNodeInfo root, String owner, PhoneFlow flow) {
        this(root, owner, flow, false, false);
    }

    PhoneScreen(AccessibilityNodeInfo root, String owner, PhoneFlow flow, boolean deferred, boolean verifyingDetail) {
        this.verifyingDetail = verifyingDetail;
        reading = flow.readCount > 0 ? new PhoneReading.Scan() : null;
        this.owner = owner;
        this.flow = flow;
        this.window = root.getWindowId();
        this.targets = new PhoneTargets(owner, window, bounds, flow.target);
        nodes.add(root);
        parents.add(null);
        root.getBoundsInScreen(bounds);
        if (!deferred) scan(Long.MAX_VALUE);
    }

    // Yield between batches instead of treating a large feed as a private screen.
    // No actions, model calls or screenshots until the entire scan is complete.
    boolean scan(long until) {
        try {
            int work = 0;
            while (cursor < nodes.size() && !sensitive && !incomplete) {
                if (until != Long.MAX_VALUE && ++work > 1 &&
                        (work > 192 || android.os.SystemClock.uptimeMillis() >= until)) return false;
                AccessibilityNodeInfo node = nodes.get(cursor);
                if (childIndex < 0) {
                    if (!owner.contentEquals(str(node.getPackageName())) || node.getWindowId() != window) {
                        incompleteReason = "window";
                        incomplete = true;
                        break;
                    }
                    if (!flow.query.isEmpty() && PhoneResultCard.isList(node)) inList.set(cursor);
                    if (node.isVisibleToUser()) inspect(node, flow);
                    childIndex = 0;
                } else if (childIndex < node.getChildCount()) {
                    if (nodes.size() >= 1600) {
                        incompleteReason = "complex";
                        incomplete = true;
                        break;
                    }
                    var child = node.getChild(childIndex++);
                    if (child != null) {
                        if (inList.get(cursor)) inList.set(nodes.size());
                        nodes.add(child);
                        parents.add(node);
                    } else incomplete = true;
                } else {
                    cursor++;
                    childIndex = -1;
                }
            }
            // "Pin" is also an editor toolbar command. A matching opened note
            // with only its title and body can be acknowledged locally. Never
            // interact with this control, or treat any PIN field as a command.
            if (possiblePinAction && !sensitive && !incomplete && (!targets.openedNote() || editors != 2)) {
                sensitive = true;
                barrier = "verification";
            }
            signature = 31 * signature + targets.signature;
            if (reading != null) signature = 31 * signature + reading.signature();
            signature = 31 * signature + (entered ? 1 : 0) + (occupied ? 2 : 0);
            if (field != null) signature = 31 * signature + field.hashCode();
        } catch (RuntimeException stale) {
            incomplete = true;
        }
        return true;
    }

    boolean readingImageAllowed() {
        return reading != null && imageAllowed() && !reading.redacted &&
            (verifyingDetail ? safeExcerpt() && targets.openedTitle() : safeReadingList());
    }

    boolean imageAllowed() {
        return !sensitive && !incomplete && !suppressImage && !occupied && !splash &&
            !targets.termsLink && !targets.promotion && nodes.size() <= 300;
    }

    private static String fieldIdentity(AccessibilityNodeInfo field) {
        String hint = Build.VERSION.SDK_INT >= 26 ? str(field.getHintText()) : "";
        String id = str(field.getViewIdResourceName());
        return (str(field.getContentDescription()) + " " + hint + " " +
            id.substring(id.lastIndexOf('/') + 1)).toLowerCase(Locale.ROOT);
    }

    boolean nearPrompt(int top, int height) {
        return !barrierBounds.isEmpty() && barrierBounds.top < top + height && barrierBounds.bottom > top;
    }

    private void block(AccessibilityNodeInfo node, String reason) {
        node.getBoundsInScreen(barrierBounds);
        sensitive = true;
        barrier = reason;
    }

    static boolean skipLabel(String text) { return SKIP.matcher(text).matches(); }

    private boolean skipIcon(AccessibilityNodeInfo node) {
        return SKIP_ICON.matcher(PhoneTargets.id(node)).matches();
    }

    private boolean skipButton(AccessibilityNodeInfo node, String text, String desc) {
        if (!node.isEnabled() || node.isEditable() || node.isCheckable() || !node.isClickable() ||
            !has(node, AccessibilityNodeInfo.ACTION_CLICK) || has(node, AccessibilityNodeInfo.ACTION_SET_TEXT)
            || (!skipLabel(text) && !skipLabel(desc) && !skipIcon(node)) || (!text.isEmpty() && !skipLabel(text))
            || (!desc.isEmpty() && !skipLabel(desc))) return false;
        Rect button = new Rect();
        node.getBoundsInScreen(button);
        if (button.isEmpty() || !bounds.contains(button) || button.width() > bounds.width() * .44 ||
                button.height() > bounds.height() * .18) return false;
        return true;
    }

    private boolean isAd() {
        if (adBadge != null && current(adBadge) && !adBadge.isClickable() &&
                (AD_BADGE.matcher(str(adBadge.getText())).matches() || AD_BADGE.matcher(str(adBadge.getContentDescription())).matches())) return true;
        String id = str(skip.getViewIdResourceName()).toLowerCase(Locale.ROOT);
        String text = str(skip.getText()), desc = str(skip.getContentDescription());
        String words = (text + desc).toLowerCase(Locale.ROOT);
        // Bare "Skip" may be onboarding. Require an ad marker, countdown or splash ID.
        return words.contains("广告") || words.contains("廣告") || words.contains("ad") ||
            words.matches(".*[0-9].*") || id.contains("splash") || id.contains("skip_ad") || id.contains("ad_skip");
    }

    private void inspect(AccessibilityNodeInfo node, PhoneFlow flow) {
        if (node.isPassword() || (Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive())) {
            block(node, node.isPassword() ? "password" : "protected");
            return;
        }
        String desc = str(node.getContentDescription());
        String hint = Build.VERSION.SDK_INT >= 26 ? str(node.getHintText()) : "";
        // Only a standalone login link is inert. A clickable payment/OTP prompt, a
        // private field or an otherwise sensitive control must still halt the workflow.
        String label = node.isEditable() ? "" : str(node.getText());
        // Benign explanatory copy can coexist with search. It is never sent to vision.
        if (!node.isClickable() && !node.isCheckable() && !node.isEditable() && !has(node, AccessibilityNodeInfo.ACTION_SET_TEXT)
                && hint.isEmpty() && desc.isEmpty() && EXPLANATION.matcher(label).matches()) {
            suppressImage = true;
            return;
        }
        boolean login = node.isClickable() && !node.isEditable() && !node.isCheckable()
            && !has(node, AccessibilityNodeInfo.ACTION_SET_TEXT) && hint.isEmpty()
            && (loginLink(label) || loginLink(desc))
            && (label.isEmpty() || loginLink(label)) && (desc.isEmpty() || loginLink(desc));
        if (login) return;
        if (PERMISSION.matcher(label).matches() || PERMISSION.matcher(desc).matches()) {
            block(node, "permission");
            return;
        }
        if (verifyingDetail && flow.openDetail && !flow.expand && node.isClickable() && !node.isEditable() &&
                !node.isCheckable() && label.isEmpty() && hint.isEmpty() && desc.equals("Pin") &&
                !has(node, AccessibilityNodeInfo.ACTION_SET_TEXT)) {
            possiblePinAction = true;
            suppressImage = true;
            return;
        }
        String safeDesc = PhoneFlow.safetyText(desc);
        String safeLabel = PhoneFlow.safetyText(label);
        String safeHint = PhoneFlow.safetyText(hint);
        if (SECRET.matcher(safeDesc).find() || SECRET.matcher(safeLabel).find() || PhoneFlow.privateLabel(safeHint)
            || PAYMENT.matcher(safeLabel).matches() || PAYMENT.matcher(safeDesc).matches()
            || ((node.isEditable() || node.isCheckable() || node.isClickable() || has(node, AccessibilityNodeInfo.ACTION_SET_TEXT))
                && (PhoneFlow.privateLabel(safeDesc) || PhoneFlow.privateLabel(safeLabel)))) {
            block(node, VERIFICATION.matcher(safeLabel).find() || VERIFICATION.matcher(safeDesc).find()
                || VERIFICATION.matcher(safeHint).find() ? "verification" : "private-control");
            return;
        }
        if (reading != null) {
            if (has(node, AccessibilityNodeInfo.ACTION_SET_TEXT) && !node.isEditable()) unsafeReading = true;
            reading.observe(node, inList.get(cursor), verifyingDetail);
            // Include scroll position and content bounds in stale-response checks.
            if (node.isScrollable() || node.getClassName() != null && node.getClassName().toString().endsWith("ImageView")) {
                Rect rect = new Rect();
                node.getBoundsInScreen(rect);
                signature = 31 * signature + rect.hashCode();
            }
        }
        targets.observe(node, parents.get(cursor), label, desc, flow, inList.get(cursor) && !verifyingDetail);
        if (node.isEditable()) {
            editors++;
            if (node.getInputType() != 0 && !safeTextType(node.getInputType())) {
                block(node, "private-field");
                return;
            }
            if (node.getText() != null && node.getText().length() > 0 &&
                !(Build.VERSION.SDK_INT >= 26 && node.isShowingHintText()) &&
                !(reading != null && !verifyingDetail && flow.query.contentEquals(node.getText()))) suppressImage = true;
            if (flow.openDetail) targets.observeEditor(node);
            if (!flow.mode.equals("search") || !node.isEnabled() || !safeTextType(node.getInputType()) ||
                    !has(node, AccessibilityNodeInfo.ACTION_SET_TEXT)) return;
            String marker = fieldIdentity(node);
            if (!marker.contains("搜索") && !marker.contains("查找") && !marker.contains("search")
                    && !marker.contains("搜一搜") && !marker.contains("搜尋")) return;
            if (field != null) { ambiguous = true; return; }
            field = node;
            searchFieldIdentity = marker;
            CharSequence current = node.getText();
            boolean showingHint = Build.VERSION.SDK_INT >= 26 && node.isShowingHintText();
            if (!showingHint && current != null && current.length() > 0) {
                entered = flow.query.contentEquals(current);
                occupied = !entered;
            }
            return;
        }
        if (has(node, AccessibilityNodeInfo.ACTION_SET_TEXT)) return;
        if (skipLabel(label) || skipLabel(desc) || skipIcon(node)) {
            splash = true;
            if (skipButton(node, label, desc)) {
                if (skip == null) skip = node;
                else duplicateSkip = true;
            }
            return;
        }
        if (!node.isClickable() && (AD_BADGE.matcher(label).matches() || AD_BADGE.matcher(desc).matches())) adBadge = node;
        if (label.isEmpty()) label = desc;
        if (!label.isEmpty()) {
            signature = 31 * signature + label.hashCode();
            if (scrollable != null) pageSignature = 31 * pageSignature + label.hashCode();
            boolean suggestion = flow.mode.equals("search") && suggestion(label);
            if (suggestion) suggestions = true;
            boolean submit = flow.mode.equals("search") && submitLabel(label, flow.query);
            if (!flow.query.isEmpty() && !suggestion && !submit) {
                if (!node.isClickable() && SEARCH_LOADING.matcher(label).matches()) loading = true;
                if (inList.get(cursor) && PhoneResultCard.titleNode(node)) {
                    titles++;
                    if (contains(label, flow.query)) matchingTitles = 31 * matchingTitles + label.hashCode();
                }
            }
            if (!suggestion && !submit && !flow.target.isEmpty() && contains(label, flow.target)) found = true;
            if (!flow.query.isEmpty()) {
                if (label.equals("搜索结果") || label.equalsIgnoreCase("Search results") ||
                        label.equals("搜尋結果") || label.equals("查找结果") ||
                        label.equals("“" + flow.query + "”的搜索结果") ||
                        label.equals("搜索结果：" + flow.query) ||
                        label.equalsIgnoreCase("Search results for " + flow.query)) {
                    resultHeading = true;
                } else if (contains(label, flow.query) && !label.equalsIgnoreCase(flow.query)) {
                    if (!suggestion && !submit) querySignature = 31 * querySignature + label.hashCode();
                }
                results = resultHeading || querySignature != 0;
            }
            if (label.matches("(?i)^(暂无搜索结果|没有搜索结果|未找到结果|未找到相关内容|暂无结果|没有找到相关结果|無搜尋結果|no results( found)?)[。.！!]?$")) empty = true;
        }
        if (!node.isEnabled()) return;
        if (flow.mode.equals("search") && node.isClickable() && buttonLabel(label, desc, flow)
                && !node.isCheckable() &&
                has(node, AccessibilityNodeInfo.ACTION_CLICK)) {
            if (searchButton != null) ambiguous = true;
            else searchButton = node;
        }
        int direction = flow.up ? AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD : AccessibilityNodeInfo.ACTION_SCROLL_FORWARD;
        if (node.isScrollable() && has(node, direction)) {
            Rect bounds = new Rect();
            node.getBoundsInScreen(bounds);
            long area = (long) bounds.width() * bounds.height();
            if (area > scrollArea && bounds.height() > 0 && bounds.height() * 3 >= bounds.width()) {
                scrollArea = area;
                scrollable = node;
            }
        }
    }

    private static boolean contains(String source, String term) {
        return source.toLowerCase(Locale.ROOT).contains(term.toLowerCase(Locale.ROOT));
    }

    private static boolean suggestion(String label) {
        return label.startsWith("搜索建议") || label.startsWith("猜你想搜") ||
            label.startsWith("搜索「") || label.startsWith("搜索“") ||
            label.startsWith("搜一搜 ") || label.startsWith("搜索 ") ||
            label.startsWith("Search for \"") || label.toLowerCase(Locale.ROOT).startsWith("search suggestion");
    }

    // Some apps show the approved query as a submit row instead of a keyboard key.
    // Never select a completion, a prefix match or a different suggested phrase.
    private static boolean submitLabel(String label, String query) {
        return search(label) || label.equals("搜索“" + query + "”") ||
            label.equals("搜索「" + query + "」") || label.equals("搜索 " + query) ||
            label.equals("搜一搜 " + query) || label.equals("Search for \"" + query + "\"");
    }

    private static boolean buttonLabel(String text, String desc, PhoneFlow flow) {
        return submitLabel(text.isEmpty() ? desc : text, flow.query) &&
            (desc.isEmpty() || submitLabel(desc, flow.query));
    }

    private boolean current(AccessibilityNodeInfo node) {
        return node != null && node.refresh() && node.getWindowId() == window &&
            owner.equals(str(node.getPackageName())) && node.isVisibleToUser() && node.isEnabled() &&
            !node.isPassword() && (Build.VERSION.SDK_INT < 34 || !node.isAccessibilityDataSensitive());
    }

    // Keep only the signals needed to tell newly arrived results from old labels.
    record Evidence(boolean empty, boolean heading, boolean found, int matches, int titles, int matchingTitles) {
        boolean filteredSince(Evidence prior) {
            return matchingTitles != 0 && (matchingTitles != prior.matchingTitles || titles < prior.titles);
        }
    }
    Evidence evidence() { return new Evidence(empty, resultHeading, found, querySignature, titles, matchingTitles); }

    boolean hasField() { return field != null; }
    boolean hasButton() { return searchButton != null; }
    boolean canScroll() { return scrollable != null; }
    boolean canSkip() { return !sensitive && !incomplete && skip != null && !duplicateSkip && current(skip)
        && skipButton(skip, str(skip.getText()), str(skip.getContentDescription())) && isAd(); }
    boolean skipAd() {
        return canSkip() && skip.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }

    boolean openSearch() {
        return clickSearch(null);
    }

    private boolean clickSearch(PhoneFlow flow) {
        if (sensitive || incomplete || ambiguous || !current(searchButton) || !searchButton.isClickable()
                || searchButton.isEditable() || searchButton.isCheckable() || has(searchButton, AccessibilityNodeInfo.ACTION_SET_TEXT)
                || (Build.VERSION.SDK_INT >= 26 && PhoneFlow.privateText(str(searchButton.getHintText())))) return false;
        String text = str(searchButton.getText()), desc = str(searchButton.getContentDescription());
        boolean exact = flow == null ? search(text.isEmpty() ? desc : text) && (desc.isEmpty() || search(desc))
            : buttonLabel(text, desc, flow);
        return exact
            && searchButton.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }

    boolean fill(PhoneFlow flow) {
        if (!validField()) return false;
        CharSequence existing = field.getText();
        if (existing != null && existing.length() > 0 && !(Build.VERSION.SDK_INT >= 26 && field.isShowingHintText())) return false;
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, flow.query);
        return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
    }

    private boolean validField() {
        return !sensitive && !incomplete && !ambiguous && current(field) && field.isEditable()
            && safeTextType(field.getInputType()) && searchFieldIdentity.equals(fieldIdentity(field));
    }

    private boolean stillEntered(PhoneFlow flow) {
        if (!entered || !validField() || (Build.VERSION.SDK_INT >= 26 && field.isShowingHintText())) return false;
        CharSequence text = field.getText();
        return text != null && flow.query.contentEquals(text);
    }

    boolean submitButton(PhoneFlow flow) {
        return stillEntered(flow) && clickSearch(flow);
    }

    boolean needsFocus() { return field != null && !field.isFocused(); }

    // Android's node hash represents its window and source view, not its text.
    int fieldId() { return field.hashCode(); }

    boolean explicitSearch() {
        if (Build.VERSION.SDK_INT < 30 || field == null || !field.isFocused()) return false;
        for (var action : field.getActionList()) {
            if (action.getId() == AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())
                return search(str(action.getLabel()));
        }
        return false;
    }

    boolean plainEnter() {
        if (Build.VERSION.SDK_INT < 33 || occupied || editors != 1 || hasButton() || !validField() || !field.isFocused()
                || (field.getInputType() & InputType.TYPE_TEXT_FLAG_MULTI_LINE) != 0) return false;
        for (var action : field.getActionList()) {
            if (action.getId() != AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId()) continue;
            String label = str(action.getLabel());
            return label.isEmpty() || label.equals("回车") || label.equals("回车键") ||
                label.equalsIgnoreCase("enter") || label.equalsIgnoreCase("return") || label.equals("↵");
        }
        return false;
    }

    boolean matchesEditor(EditorInfo editor, PhoneFlow flow) {
        return editor != null && owner.equals(editor.packageName) && safeTextType(editor.inputType) &&
            (editor.inputType & InputType.TYPE_TEXT_FLAG_MULTI_LINE) == 0 &&
            (editor.imeOptions & (EditorInfo.IME_MASK_ACTION | EditorInfo.IME_FLAG_NO_ENTER_ACTION)) == EditorInfo.IME_ACTION_SEARCH &&
            (editor.actionId == 0 || editor.actionId == EditorInfo.IME_ACTION_SEARCH) &&
            (editor.actionLabel == null || search(str(editor.actionLabel))) &&
            plainEnter() && stillEntered(flow) && editor.inputType == field.getInputType();
    }

    boolean focusSearch(PhoneFlow flow) {
        return stillEntered(flow) && !field.isFocused() && has(field, AccessibilityNodeInfo.ACTION_FOCUS)
            && field.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
    }

    /** IME Enter invokes the app's editor action, which may be Send. A hint or
     * field ID alone cannot identify it. Only submit an explicit Search action. */
    boolean imeSearch(PhoneFlow flow) {
        if (Build.VERSION.SDK_INT < 30 || !stillEntered(flow) || !field.isFocused()
                || (field.getInputType() & InputType.TYPE_TEXT_FLAG_MULTI_LINE) != 0) return false;
        int enter = AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId();
        for (var action : field.getActionList()) {
            if (action.getId() == enter && search(str(action.getLabel()))) return field.performAction(enter);
        }
        return false;
    }

    boolean turn(PhoneFlow flow) {
        return !sensitive && !incomplete && current(scrollable) && scrollable.isScrollable() && scrollable.performAction(flow.up
                ? AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD : AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
    }

    @SuppressWarnings("deprecation")
    @Override public void close() {
        for (var node : nodes) node.recycle();
        nodes.clear();
        parents.clear();
    }
}

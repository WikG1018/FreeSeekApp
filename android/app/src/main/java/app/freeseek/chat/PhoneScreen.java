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

/** An in-memory inspection of one visible, selected application window. No screen text leaves this class. */
final class PhoneScreen implements AutoCloseable {
    private final ArrayList<AccessibilityNodeInfo> nodes = new ArrayList<>();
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

    private static boolean search(String label) {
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

    PhoneScreen(AccessibilityNodeInfo root, String owner, PhoneFlow flow) {
        this.owner = owner;
        this.window = root.getWindowId();
        nodes.add(root);
        try {
            root.getBoundsInScreen(bounds);
            // Stay bounded even on a huge feed. Never operate after a partial inspection.
            for (int i = 0; i < nodes.size() && !sensitive && !incomplete; i++) {
                AccessibilityNodeInfo node = nodes.get(i);
                if (!owner.contentEquals(str(node.getPackageName())) || node.getWindowId() != window) {
                    incomplete = true;
                    break;
                }
                if (node.isVisibleToUser()) inspect(node, flow);
                if (node.getChildCount() + nodes.size() > 300) { incomplete = true; break; }
                for (int j = 0; j < node.getChildCount(); j++) {
                    var child = node.getChild(j);
                    if (child != null) nodes.add(child);
                }
            }
        } catch (RuntimeException stale) {
            incomplete = true;
        }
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

    private boolean skipButton(AccessibilityNodeInfo node, String text, String desc) {
        if (!node.isEnabled() || node.isEditable() || node.isCheckable() || !node.isClickable() ||
            !has(node, AccessibilityNodeInfo.ACTION_CLICK) || has(node, AccessibilityNodeInfo.ACTION_SET_TEXT)
            || (!skipLabel(text) && !skipLabel(desc)) || (!text.isEmpty() && !skipLabel(text))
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
        boolean login = node.isClickable() && !node.isEditable() && !node.isCheckable()
            && !has(node, AccessibilityNodeInfo.ACTION_SET_TEXT) && hint.isEmpty()
            && (loginLink(label) || loginLink(desc))
            && (label.isEmpty() || loginLink(label)) && (desc.isEmpty() || loginLink(desc));
        if (login) return;
        if (PERMISSION.matcher(label).matches() || PERMISSION.matcher(desc).matches()) {
            block(node, "permission");
            return;
        }
        if (SECRET.matcher(desc).find() || SECRET.matcher(label).find() || PhoneFlow.privateText(hint)
            || PAYMENT.matcher(label).matches() || PAYMENT.matcher(desc).matches()
            || ((node.isEditable() || node.isCheckable() || node.isClickable() || has(node, AccessibilityNodeInfo.ACTION_SET_TEXT))
                && (PhoneFlow.privateText(desc) || PhoneFlow.privateText(label)))) {
            block(node, VERIFICATION.matcher(label).find() || VERIFICATION.matcher(desc).find()
                || VERIFICATION.matcher(hint).find() ? "verification" : "private-control");
            return;
        }
        if (node.isEditable()) {
            editors++;
            if (node.getInputType() != 0 && !safeTextType(node.getInputType())) {
                block(node, "private-field");
                return;
            }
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
        if (skipLabel(label) || skipLabel(desc)) {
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
    record Evidence(boolean empty, boolean heading, boolean found, int matches) {}
    Evidence evidence() { return new Evidence(empty, resultHeading, found, querySignature); }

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
    }
}

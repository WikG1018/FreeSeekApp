package app.freeseek.chat;

import android.graphics.Rect;
import android.os.Build;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import org.json.JSONArray;

/** Ephemeral controls belonging to ONE inspected window. Only rectangles leave the device,
 * alongside the already authorized window image. No reusable coordinate actions. */
final class PhoneTargets {
    static final int MAX_CHOICES = 6;
    enum Kind { SEARCH, DETAIL, LATER, EXPAND, BACK, TAB }
    // Only navigation controls, never arbitrary text under the model's proposed position.
    private static final Pattern TOPIC = Pattern.compile(
        "(?i)^(综合|笔记|图文|攻略|文章|详情|作品|资讯|最新|地点|路线|全部|综合排序|相关度|推荐|图书|"
        + "all|posts|notes|articles|books|guides|places|directions|latest|relevance|news|photos|reviews)$");
    private final ArrayList<Item> tabs = new ArrayList<>();
    private static final Pattern EFFECT = Pattern.compile(
        "(?i)删除|移除|清空|取消|支付|付款|购买|下单|购物车|结算|开通|充值|领[取券]|红包|关注|赞赏|点赞|发送|回复|发帖|发布|分享|转发|私信|拨打|呼叫|提交|同意|拒绝|允许|订阅|安装|下载|保存|退出|注销|确认|立即|加入|兑换|报名|预约|投票|举报|设置|复制|添加|授权|启用|绑定|解除|签到|收藏|广告|推广|赞助|https?://"
        + "|\\b(delete|remove|clear|cancel|confirm|ok|buy|order|checkout|pay|apply|add|post|send|reply|share|call|dial|allow|agree|accept|subscribe|install|download|save|logout|follow|vote|like|sponsored|ad|submit|sign|grant|enable)\\b");
    private static final Pattern PROMO = Pattern.compile(
        "(?i)^(发现新版本|有新版本|版本更新|更新提示|新版本提示|限时优惠|活动推广|优惠活动|广告|update available|new version available|special offer)[!！]?$");
    private static final Pattern LATER = Pattern.compile(
        "(?i)^(暂不更新|稍后更新|下次再说|以后再说|稍后再说|暂不升级|关闭广告|关闭推广|not now|maybe later|update later|dismiss ad)$");
    private static final Pattern SEARCH_ID = Pattern.compile(
        "(?i)^(?:(?:iv|ic|btn|action|menu|icon|button|toolbar)_?)?(?:search|magnifier)(?:_?(?:button|btn|icon|entry|action|bar|view))?$");
    private static final Pattern SEARCH_ICON = Pattern.compile(
        "(?i)^(搜索图标|搜索入口|打开搜索|点击搜索|放大镜|搜一下|🔍|🔎|search icon|open search|tap to search)$");
    private static final Pattern AGREEMENT = Pattern.compile("(?i)^(?:同意(?:并继续)?|我已阅读并同意|接受|拒绝|不同意|agree|agree and continue|accept|decline)$");
    private static final Pattern HEADING_ID = Pattern.compile("(?i)^(?:detail|article|toolbar|page)_?title$");
    private static final Pattern EXPAND = Pattern.compile("(?i)^(展开全文|展开正文|显示全文|阅读全文|show full text|expand text|read full article)$");
    private static final Pattern CONTRACT = Pattern.compile("(?i)^(收起全文|收起正文|收起|collapse text|show less)$");
    private static final Pattern BACK = Pattern.compile("(?i)^(返回|返回上一级|返回列表|back|navigate up)$");
    private static final Pattern POLICY = Pattern.compile(
        "(?i)隐私政策|隐私协议|用户协议|服务条款|授权申请|使用协议|privacy policy|terms of (service|use)");
    private record Item(AccessibilityNodeInfo node, Rect rect, String text, String desc, String id,
                        AccessibilityNodeInfo wrapper, Integer card) {}
    private final ArrayList<Item> search = new ArrayList<>(), details = new ArrayList<>(),
        later = new ArrayList<>(), expand = new ArrayList<>(), back = new ArrayList<>();
    private final String owner;
    private final int window;
    private final Rect bounds;
    private final String target;
    boolean promotion, policy, title, otherTitle, collapsed, exactText, termsLink;
    private boolean agreement, noteTitle, noteBody, selecting;
    private int matchingLabels;

    static boolean safeRole(String id) {
        String role = id.replace('_', ' ').toLowerCase(Locale.ROOT);
        return !PhoneFlow.privateText(role) && !EFFECT.matcher(role).find();
    }

    // Verify an opened note locally. Never use its editable title as a field
    // to fill, and never send an editor or include its contents in the result.
    void observeEditor(AccessibilityNodeInfo node) {
        if (target.isEmpty()) return;
        String role = id(node);
        if (role.matches("(?i)^(?:enter|edit|note|article)_?title$") && node.getText() != null &&
                node.getText().length() <= 120 && !(Build.VERSION.SDK_INT >= 26 && node.isShowingHintText())) {
            noteTitle |= matchesTitle(node.getText().toString());
        }
        noteBody |= role.matches("(?i)^(?:enter|edit|note|article)_?(?:body|content)$");
    }

    boolean openedNote() { return noteTitle && noteBody && details.isEmpty(); }

    boolean openedTitle() {
        return (title && singleStaticTitle()) || openedNote();
    }

    boolean singleStaticTitle() {
        return !selecting && matchingLabels == 1 && details.isEmpty();
    }
    int signature = 1;

    PhoneTargets(String owner, int window, Rect bounds, String target) {
        this.owner = owner;
        this.window = window;
        this.bounds = bounds;
        this.target = target;
    }

    static boolean readable(String s) {
        return !s.trim().isEmpty() && !PhoneFlow.privateText(s) && !EFFECT.matcher(s).find() &&
            !POLICY.matcher(s).find() && !LATER.matcher(s).matches() && !BACK.matcher(s).matches() &&
            !EXPAND.matcher(s).matches() && !PhoneScreen.skipLabel(s);
    }

    static String id(AccessibilityNodeInfo node) {
        String name = node.getViewIdResourceName();
        return name == null ? "" : name.substring(name.lastIndexOf('/') + 1);
    }

    private boolean matchesTitle(String label) {
        if (target.isEmpty()) return false;
        String text = label.trim();
        return text.equalsIgnoreCase(target) || text.equals("《" + target + "》") ||
            text.equals("「" + target + "」");
    }

    @SuppressWarnings("deprecation")
    private static boolean clickable(AccessibilityNodeInfo node, int children) {
        return node.isEnabled() && node.isClickable() && !node.isCheckable() && !node.isEditable()
            && !node.isPassword() && node.getChildCount() == children
            && (Build.VERSION.SDK_INT < 34 || !node.isAccessibilityDataSensitive())
            && (node.getActions() & AccessibilityNodeInfo.ACTION_CLICK) != 0
            && (node.getActions() & AccessibilityNodeInfo.ACTION_SET_TEXT) == 0;
    }

    private boolean validWrapper(AccessibilityNodeInfo parent) {
        if (parent == null || parent.getWindowId() != window || !parent.isVisibleToUser()
                || !owner.contentEquals(String.valueOf(parent.getPackageName()))
                || parent.getText() != null || parent.getContentDescription() != null ||
                !clickable(parent, 1) || parent.isLongClickable()) return false;
        return safeRole(id(parent)) &&
            String.valueOf(parent.getClassName()).matches(".*(?:Layout|ViewGroup|View)$");
    }

    void observe(AccessibilityNodeInfo node, AccessibilityNodeInfo parent, String text, String desc, PhoneFlow flow, boolean inResults) {
        if (node.isEditable()) return;
        String label = text.isEmpty() ? desc : text;
        String id = id(node);
        // A radio tab filters results independently of list selection mode.
        if (flow.openDetail && ((node.isCheckable() && node.isChecked()
                && !"android.widget.RadioButton".contentEquals(String.valueOf(node.getClassName()))) ||
                id.equals("action_mode_bar") || id.equals("action_context_bar"))) selecting = true;
        termsLink |= POLICY.matcher(label).find() || POLICY.matcher(desc).find();
        agreement |= AGREEMENT.matcher(label).matches();
        // A footer link is not a consent dialog. Its presence still disallows image sharing.
        promotion |= !node.isClickable() && PROMO.matcher(label).matches();
        policy = termsLink && (agreement || promotion);
        if (node.isCheckable() || (label.isEmpty() && id.isEmpty())) return;
        boolean candidate = flow.readCount > 0 && inResults && PhoneResultCard.titleNode(node) &&
            label.length() >= 2 && label.length() <= 60 && readable(label);
        boolean match = matchesTitle(label);
        if (flow.openDetail) {
            exactText |= match;
            if (match) matchingLabels++;
            if ((Build.VERSION.SDK_INT >= 28 && node.isHeading()) ||
                    HEADING_ID.matcher(id).matches()) {
                title |= match;
                otherTitle |= !match && !label.isEmpty() && !label.equals("搜索结果") && !label.equalsIgnoreCase("search results");
            }
            collapsed |= CONTRACT.matcher(label).matches();
        }
        if (!text.isEmpty() && !desc.isEmpty() && !text.equalsIgnoreCase(desc)) return;
        // A label may be the sole child of a button, or the title of a
        // structured list item. Only the latter permits passive siblings.
        AccessibilityNodeInfo wrapper = null;
        Integer card = null;
        boolean searchEntry = SEARCH_ICON.matcher(label).matches() || PhoneScreen.search(label) ||
            (label.isEmpty() && SEARCH_ID.matcher(id).matches());
        if (!clickable(node, 0)) {
            if ((!match && !candidate && !searchEntry) || node.isClickable() || node.getChildCount() != 0 || !node.isEnabled()) return;
            if (validWrapper(parent)) wrapper = parent;
            else if ((match || candidate) && flow.openDetail && readable(label)) {
                card = PhoneResultCard.identify(node);
                if (card == null) return;
            } else return;
        }
        if ((node.getText() != null && node.getText().length() > 1024) ||
                (node.getContentDescription() != null && node.getContentDescription().length() > 1024)) return;
        Rect rect = new Rect();
        node.getBoundsInScreen(rect);
        if (rect.isEmpty() || !bounds.contains(rect)) return;
        if (!safeRole(id)) return;
        Item item = new Item(node, rect, text, desc, id, wrapper, card);
        if (candidate && !node.isLongClickable() && !searchEntry &&
                String.valueOf(node.getClassName()).endsWith("TextView")) {
            String key = PhoneAccess.normalized(label);
            if (articles.containsKey(key)) articles.put(key, null);
            else articles.put(key, item);
        }
        if (flow.readCount > 0 && TOPIC.matcher(label).matches() && !node.isSelected() && !node.isLongClickable() &&
                !node.isCheckable() && !inResults && !label.isEmpty() && !node.isEditable() &&
                (id.toLowerCase(Locale.ROOT).matches(".*(tab|category|channel|filter).*") ||
                    String.valueOf(node.getClassName()).endsWith("TabView"))) add(tabs, item);
        if (LATER.matcher(label).matches()) add(later, item);
        else if (flow.mode.equals("search") && searchEntry) add(search, item);
        else if (flow.openDetail && EXPAND.matcher(label).matches()) add(expand, item);
        else if (flow.openDetail && BACK.matcher(label).matches()) add(back, item);
        else if (flow.openDetail && match && readable(label) && !node.isLongClickable() &&
                !String.valueOf(node.getClassName()).matches(".*(?:Button|Switch|CheckBox|Toggle|RadioGroup)$")) add(details, item);
    }

    private void add(List<Item> list, Item item) {
        if (list.size() <= MAX_CHOICES) list.add(item);
        signature = 31 * signature + item.node.hashCode();
        if (item.card != null) signature = 31 * signature + item.card;
        if (item.wrapper != null) signature = 31 * signature + item.wrapper.hashCode();
        signature = 31 * signature + item.rect.hashCode();
        signature = 31 * signature + item.id.hashCode();
        signature = 31 * signature + item.text.hashCode();
        signature = 31 * signature + item.desc.hashCode();
    }

    private List<Item> candidates(Kind kind) {
        return switch (kind) {
            case SEARCH -> search;
            case DETAIL -> details;
            case LATER -> later;
            case EXPAND -> expand;
            case BACK -> back;
            case TAB -> tabs;
        };
    }

    int count(Kind kind) {
        if (kind == Kind.DETAIL && (matchingLabels != 1 || selecting)) return 0;
        int size = candidates(kind).size();
        return size > MAX_CHOICES || policy ? 0 : size;
    }

    private final java.util.Map<String, Item> articles = new java.util.HashMap<>();
    boolean selecting() { return selecting; }
    boolean canOpenTitle(String title) {
        return !selecting && !policy && articles.get(PhoneAccess.normalized(title)) != null;
    }
    // A saved note may open directly in an editor. A verified list preview
    // can be read without focusing (or ever extracting) the edit fields.
    @SuppressWarnings("deprecation")
    String notePreview(String title) {
        if (!canOpenTitle(title)) return "";
        Item item = articles.get(PhoneAccess.normalized(title));
        if (item.card == null || !item.node.refresh() || !title.contentEquals(String.valueOf(item.node.getText())) ||
                !item.card.equals(PhoneResultCard.identify(item.node))) return "";
        var parent = item.node.getParent();
        if (parent == null) return "";
        try {
            String preview = "";
            for (int i = 0; i < parent.getChildCount(); i++) {
                var child = parent.getChild(i);
                if (child == null) return "";
                try {
                    if (!id(child).equalsIgnoreCase("note")) continue;
                    if (!preview.isEmpty() || child.getText() == null || child.getText().length() > 1024 ||
                            !child.isVisibleToUser() || !owner.contentEquals(String.valueOf(child.getPackageName())) ||
                            child.getWindowId() != window || child.isEditable() || child.isPassword() ||
                            child.isClickable() || child.isCheckable() || child.isLongClickable() ||
                            (Build.VERSION.SDK_INT >= 34 && child.isAccessibilityDataSensitive())) return "";
                    preview = child.getText().toString().trim();
                } finally { child.recycle(); }
            }
            return preview;
        } finally { parent.recycle(); }
    }

    boolean openTitle(String title) {
        return canOpenTitle(title) && clickItem(articles.get(PhoneAccess.normalized(title)));
    }

    List<String> topics() {
        var items = new ArrayList<String>();
        for (int i = 0; i < count(Kind.TAB); i++) {
            var item = tabs.get(i);
            items.add(item.text.isEmpty() ? item.desc : item.text);
        }
        return items;
    }

    boolean canDismiss() { return promotion && count(Kind.LATER) == 1; }

    JSONArray boxes(Kind kind) {
        var array = new JSONArray();
        if (bounds.isEmpty()) return array;
        for (int i = 0; i < count(kind); i++) {
            Rect b = candidates(kind).get(i).rect;
            array.put(new JSONArray().put((b.left - bounds.left) * 1000 / bounds.width())
                .put((b.top - bounds.top) * 1000 / bounds.height())
                .put((b.right - bounds.left) * 1000 / bounds.width())
                .put((b.bottom - bounds.top) * 1000 / bounds.height()));
        }
        return array;
    }

    @SuppressWarnings("deprecation")
    boolean click(Kind kind, int index) {
        if (index < 0 || index >= count(kind) || (kind == Kind.LATER && !canDismiss())) return false;
        Item item = candidates(kind).get(index);
        if (kind == Kind.TAB && (!item.node.refresh() || item.node.isSelected() || item.node.isLongClickable())) return false;
        return clickItem(item);
    }

    @SuppressWarnings("deprecation")
    private boolean clickItem(Item item) {
        var node = item.node;
        if (!node.refresh() || !node.isEnabled() || node.isCheckable() || node.isEditable() ||
                node.isPassword() || (Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive()) ||
                !node.isVisibleToUser() || node.getWindowId() != window
                || !owner.contentEquals(String.valueOf(node.getPackageName())) || !id(node).equals(item.id)
                || !item.text.equals(node.getText() == null ? "" : node.getText().toString().trim())
                || !item.desc.equals(node.getContentDescription() == null ? "" : node.getContentDescription().toString().trim())) return false;
        var rect = new Rect();
        node.getBoundsInScreen(rect);
        if (!rect.equals(item.rect)) return false;
        if (item.card != null) return PhoneResultCard.open(node, item.card);
        if (item.wrapper == null) return clickable(node, 0) && node.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        if (node.isClickable() || node.getChildCount() != 0 || !item.wrapper.refresh() || !validWrapper(item.wrapper)) return false;
        var child = item.wrapper.getChild(0);
        if (child == null) return false;
        try {
            return child.equals(node) && item.wrapper.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        } finally {
            child.recycle();
        }
    }
}

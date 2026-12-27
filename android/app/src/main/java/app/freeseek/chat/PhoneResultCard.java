package app.freeseek.chat;

import android.graphics.Rect;
import android.os.Build;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.regex.Pattern;

/**
 * Some lists attach the click to a card, with its title and summary inside a
 * passive layout. Only the nearest plain item is eligible, never the whole list.
 * All references acquired by this probe are released before it returns.
 */
@SuppressWarnings("deprecation")
final class PhoneResultCard {
    private static final Pattern TITLE = Pattern.compile("(?i)^(?:(?:note|article|item|result|book|tv|card|post|news|feed)_?)?(?:title|headline)$");
    private static final Pattern LAYOUT = Pattern.compile(".*(?:LinearLayout|FrameLayout|RelativeLayout|ConstraintLayout|ViewGroup)$");
    private static final Pattern COLLECTION = Pattern.compile(".*(?:RecyclerView|ListView|GridView)$");

    static boolean titleNode(AccessibilityNodeInfo node) {
        return TITLE.matcher(PhoneTargets.id(node)).matches() ||
            (Build.VERSION.SDK_INT >= 28 && node.isHeading() &&
                String.valueOf(node.getClassName()).endsWith("TextView"));
    }
    static boolean isList(AccessibilityNodeInfo node) {
        return COLLECTION.matcher(String.valueOf(node.getClassName())).matches() ||
            (node.getCollectionInfo() != null && !node.isEditable() && !node.isCheckable());
    }

    private static boolean plain(AccessibilityNodeInfo node, AccessibilityNodeInfo title) {
        return node != null && node.getWindowId() == title.getWindowId() &&
            title.getPackageName().equals(node.getPackageName()) && node.isVisibleToUser() &&
            node.isEnabled() && !node.isEditable() && !node.isPassword() && !node.isScrollable() &&
            !node.isSelected() && !node.isChecked() &&
            (Build.VERSION.SDK_INT < 34 || !node.isAccessibilityDataSensitive()) &&
            (node.getActions() & AccessibilityNodeInfo.ACTION_SET_TEXT) == 0 &&
            PhoneTargets.safeRole(PhoneTargets.id(node));
    }

    private static boolean blank(CharSequence text) { return text == null || text.length() == 0; }

    private static boolean container(AccessibilityNodeInfo node, AccessibilityNodeInfo title) {
        return plain(node, title) && blank(node.getText()) && blank(node.getContentDescription()) &&
            node.getChildCount() >= 1 && node.getChildCount() <= 8;
    }

    private static boolean passiveContent(AccessibilityNodeInfo layout, AccessibilityNodeInfo title, boolean requirePreview) {
        int labels = 0;
        boolean found = false, preview = false;
        for (int i = 0; i < layout.getChildCount(); i++) {
            var child = layout.getChild(i);
            if (child == null) return false;
            try {
                if (!plain(child, title) || child.isClickable() || child.isLongClickable() ||
                        child.isCheckable() || child.getChildCount() != 0 ||
                        !String.valueOf(child.getClassName()).endsWith("TextView")) return false;
                if (titleNode(child)) labels++;
                if (child.equals(title)) found = true;
                else if (PhoneTargets.id(child).matches("(?i)^(?:note|preview|summary|excerpt|snippet|body)$")) preview = true;
                for (CharSequence value : new CharSequence[]{child.getText(), child.getContentDescription()}) {
                    if (!blank(value) && (value.length() > 1024 || !PhoneTargets.readable(value.toString()))) return false;
                }
            } finally { child.recycle(); }
        }
        return found && labels == 1 && (!requirePreview || preview);
    }

    // The same shape, title and enclosing item must survive a second inspection
    // at click time. A CardView can advertise contextual multi-selection. Only
    // allow that role for a plain note preview, outside selection mode.
    static Integer identify(AccessibilityNodeInfo title) { return resolve(title, null); }

    static boolean open(AccessibilityNodeInfo title, int expected) { return resolve(title, expected) != null; }

    private static Integer resolve(AccessibilityNodeInfo title, Integer expected) {
        if (!titleNode(title) || title.isClickable() || title.isLongClickable() ||
                title.getPackageName() == null) return null;
        var content = title.getParent();
        if (content == null) return null;
        AccessibilityNodeInfo row = null, list = null;
        try {
            if (!container(content, title)) return null;
            if (content.isClickable()) row = content;
            else {
                if (content.isCheckable() || content.isLongClickable() ||
                        !LAYOUT.matcher(String.valueOf(content.getClassName())).matches()) return null;
                row = content.getParent();
                if (!container(row, title) || row.getChildCount() != 1) return null;
            }
            String cls = String.valueOf(row.getClassName());
            boolean card = cls.endsWith(".CardView") || cls.endsWith(".MaterialCardView");
            if (!row.isClickable() || (row.getActions() & AccessibilityNodeInfo.ACTION_CLICK) == 0 ||
                    (!card && (!LAYOUT.matcher(cls).matches() || row.isCheckable() || row.isLongClickable()))) return null;
            if (row.isCheckable() && (!card || !row.isLongClickable() || content.getChildCount() < 2)) return null;
            if (!passiveContent(content, title, row.isCheckable())) return null;
            list = row.getParent();
            if (list == null || !isList(list) ||
                    list.getWindowId() != title.getWindowId() || !title.getPackageName().equals(list.getPackageName())) return null;
            var area = new Rect();
            var label = new Rect();
            row.getBoundsInScreen(area);
            title.getBoundsInScreen(label);
            if (area.isEmpty() || label.isEmpty() || !area.contains(label)) return null;
            int key = 31 * row.hashCode() + area.hashCode();
            if (expected != null && (key != expected || !row.performAction(AccessibilityNodeInfo.ACTION_CLICK))) return null;
            return key;
        } finally {
            if (list != null) list.recycle();
            if (row != null && row != content) row.recycle();
            content.recycle();
        }
    }
}

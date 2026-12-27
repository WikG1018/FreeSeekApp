package app.freeseek.chat;

import android.os.Build;
import android.view.accessibility.AccessibilityNodeInfo;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.regex.Pattern;
import org.json.JSONArray;

/** Task-local read-only evidence. No view objects, navigation recipes or raw screens survive a scan. */
final class PhoneReading {
    static final int MAX_EXCERPT = 16_000;
    private static final Pattern BODY = Pattern.compile(
        "(?i)^(?:(?:article|post|note|detail|book|news|story|tv)_?)?(?:body|content|paragraph|description|full_text|article_text|text2)$");
    private static final Pattern PRIVATE = Pattern.compile(
        "(?i)\\d(?:[ -]?\\d){9,}|@[^\\s@]{1,128}\\.|密钥|私钥|助记词|身份证|银行卡|收货地址|钱包|短信|私信|"
        + "api[ _-]?key|bearer\\s|access[ _-]?token|\\bsk-[a-z0-9_-]{8}|[\\p{Cf}\\p{Cc}&&[^\\n\\t\\r]]");
    private static boolean allowed(String value) {
        return !value.isEmpty() && !PhoneFlow.privateText(value) && !PRIVATE.matcher(value).find();
    }

    /** A list caption is never evidence that an article was read. Ignore toolbars, input
     * fields, editors, comments, controls, list rows and invisible accessibility nodes. */
    static final class Scan {
        private final LinkedHashMap<String, String> titles = new LinkedHashMap<>();
        private final ArrayList<String> body = new ArrayList<>();
        private boolean blocked;
        boolean redacted, clipped, hasGraphic;
        private int characters;
        void observe(AccessibilityNodeInfo node, boolean list, boolean detail) {
            if (node.getContentDescription() != null && (node.getContentDescription().length() > 1024 ||
                    !node.getContentDescription().toString().isEmpty() && !allowed(node.getContentDescription().toString()))) redacted = true;
            if (!node.isEditable() && node.getText() != null && node.getText().length() > 0 &&
                    (node.getText().length() > 65536 || !allowed(node.getText().toString()))) redacted = true;
            if (detail && !node.isClickable() && String.valueOf(node.getClassName()).endsWith("ImageView")) {
                var rect = new android.graphics.Rect();
                node.getBoundsInScreen(rect);
                hasGraphic |= rect.width() >= 160 && rect.height() >= 120;
            }
            if (node.isEditable() || node.isPassword() || node.isCheckable() ||
                    (Build.VERSION.SDK_INT >= 34 && node.isAccessibilityDataSensitive()) ||
                    node.getChildCount() != 0 || node.getText() == null ||
                    !String.valueOf(node.getClassName()).endsWith("TextView")) return;
            String id = PhoneTargets.id(node);
            if (!detail) {
                if (!list || !PhoneResultCard.titleNode(node) || node.getText().length() > 60 ||
                        node.isLongClickable() || !node.isEnabled()) return;
                String title = node.getText().toString().trim();
                if (title.length() < 2 || !allowed(title) || !PhoneTargets.readable(title) ||
                        title.contains("\n") || title.contains("\r")) return;
                String key = PhoneAccess.normalized(title);
                if (titles.containsKey(key)) titles.put(key, ""); // ambiguous
                else titles.put(key, title);
                return;
            }
            if (list || node.isClickable() || !BODY.matcher(id).matches()) return;
            if (node.getText().length() > 65_536) { blocked = true; return; }
            String text = node.getText().toString().trim();
            if (text.isEmpty()) return;
            if (!allowed(text)) { blocked = true; return; }
            if (body.contains(text)) return;
            int available = MAX_EXCERPT - characters;
            if (available <= 0) { clipped = true; return; }
            if (text.length() > available) {
                text = prefix(text, available);
                clipped = true;
            }
            characters += text.length() + 1;
            body.add(text);
        }

        String excerpt() { return blocked ? "" : String.join("\n", body); }
        int signature() { return 31 * titles.hashCode() + (blocked ? -1 : body.hashCode()) + (redacted ? 7 : 0); }
    }

    private static String prefix(String text, int limit) {
        int end = Math.min(text.length(), Math.max(limit, 0));
        if (end > 0 && Character.isHighSurrogate(text.charAt(end - 1))) end--;
        return text.substring(0, end);
    }

    private final PhoneFlow request;
    private final HashSet<String> visitedTabs = new HashSet<>();
    private final HashSet<Integer> traversed = new HashSet<>();
    private final java.util.LinkedHashSet<String> passages = new java.util.LinkedHashSet<>();
    private int pageChars;
    private boolean visual, clipped;
    int detailScrolls, waits;
    String feedback = "start";
    int remaining;
    boolean expanded;
    void budget(int chars) { remaining = chars; }
    boolean changing;
    int previous;
    long actedAt;

    boolean canScrollResults(PhoneScreen page, int pages) {
        return pages < request.pages && page.canScroll() && !traversed.contains(page.signature);
    }
    void scrolled(PhoneScreen page) { traversed.add(page.signature); }
    boolean canTryTab(String name) { return !visitedTabs.contains(name); }
    void changed(String action, PhoneScreen page, long now) {
        feedback = action;
        if (action.equals("expand")) expanded = true;
        if (action.equals("more")) detailScrolls++;
        if (action.startsWith("tab")) visitedTabs.add(page.targets.topics().get(action.charAt(3) - '1'));
        changing = true;
        previous = page.signature;
        actedAt = now;
        waits = 0;
    }
    boolean pending(PhoneScreen page, long now) {
        if (!changing) return false;
        if (previous == page.signature && now - actedAt < 1800) return true;
        feedback += previous == page.signature ? "-unchanged" : "-changed";
        changing = false;
        return false;
    }
    JSONArray prior() {
        var history = new JSONArray();
        for (int i = 0; i < size(); i++) {
            var item = excerpts.optJSONObject(i);
            history.put(new JSObject().put("title", item.optString("title"))
                .put("excerpt", prefix(item.optString("excerpt"), 300)));
        }
        return history;
    }
    String collected() { return String.join("\n", passages); }

    void collect(PhoneScreen page, String visualText) {
        if (!page.safeExcerpt() || page.targets.openedNote() || !page.targets.openedTitle()) return;
        append(page.reading.excerpt());
        clipped |= page.reading.clipped;
        if (!visualText.isEmpty() && allowed(visualText) && visualText.length() <= 1800 && !page.reading.redacted) {
            visual = true;
            append(visualText);
        }
    }

    private void append(String text) {
        if (text.isEmpty() || text.equalsIgnoreCase(title) || passages.contains(text)) return;
        int limit = Math.min(remaining, MAX_EXCERPT) - pageChars;
        if (text.length() > limit) clipped = true;
        String chunk = prefix(text, limit);
        if (!chunk.isEmpty() && passages.add(chunk)) pageChars += chunk.length() + 1;
    }

    final JSONArray excerpts = new JSONArray();
    private final HashSet<String> tried = new HashSet<>();
    private final HashSet<String> bodies = new HashSet<>();
    private int attempts;
    boolean hasPreviews;
    private List<String> origin = java.util.Collections.emptyList();
    String title = "";
    int size() { return excerpts.length(); }
    boolean enough() { return size() >= request.readCount; }
    boolean exhausted() { return remaining < 1 || attempts >= request.readCount * 3 + 2 || !request.target.isEmpty() && !tried.isEmpty(); }
    PhoneReading(PhoneFlow request) { this.request = request; remaining = 32000; }

    private List<String> titles(PhoneScreen page) {
        return new ArrayList<>(page.reading.titles.values());
    }

    boolean isList(PhoneScreen page) {
        if (page.hasField() && !page.entered || page.suggestions || page.loading || page.occupied ||
                page.empty || page.targets.policy || page.targets.promotion || page.targets.termsLink ||
                page.splash || page.sensitive || page.incomplete || !page.safeReadingList()) return false;
        return page.evidence().heading() || page.entered ||
            (!page.hasField() && page.evidence().matchingTitles() != 0 && page.results);
    }

    // Require a verified result page and overlap with the previous list after Back.
    boolean returnedToList(PhoneScreen page) {
        if (!isList(page)) return false;
        for (String value : titles(page)) if (!value.isEmpty() && origin.contains(value)) {
            return true;
        }
        return false;
    }

    List<String> options(PhoneScreen page) {
        var options = new ArrayList<String>();
        if (!isList(page)) return options;
        for (String candidate : titles(page)) {
            if (candidate.isEmpty() || tried.contains(PhoneAccess.normalized(candidate))) continue;
            // A live filter can leave unrelated private notes beside matching notes.
            if (!page.evidence().heading() && request.target.isEmpty() &&
                    !PhoneAccess.normalized(candidate).contains(PhoneAccess.normalized(request.query))) continue;
            if (!request.target.isEmpty() && !request.target.equalsIgnoreCase(candidate)) continue;
            if (!page.canOpenTitle(candidate)) continue;
            options.add(candidate);
            if (options.size() == 6) break;
        }
        return options;
    }

    String localChoice(List<String> candidates) {
        for (String value : candidates) {
            if (!request.target.isEmpty() || PhoneAccess.normalized(value).contains(PhoneAccess.normalized(request.query)))
                return value;
        }
        return "";
    }

    void skip(List<String> candidates) {
        for (String value : candidates) tried.add(PhoneAccess.normalized(value));
    }

    void begin(PhoneScreen page, String candidate) {
        attempts++;
        passages.clear();
        expanded = visual = clipped = changing = false;
        pageChars = detailScrolls = waits = 0;
        feedback = "opened";
        title = candidate;
        origin = titles(page);
        tried.add(PhoneAccess.normalized(candidate));
    }

    boolean recordNotePreview(PhoneScreen page, String candidate) {
        String preview = page.targets.notePreview(candidate);
        if (!allowed(preview) || !PhoneTargets.readable(preview)) return false;
        begin(page, candidate);
        if (bodies.add(preview)) {
            hasPreviews = true;
            String note = prefix(preview, remaining);
            remaining -= note.length();
            excerpts.put(new JSObject().put("title", title).put("excerpt", note).put("preview", true)
                .put("clipped", note.length() < preview.length()));
        }
        return true;
    }

    boolean record() {
        String text = collected();
        if (text.isEmpty() || text.equalsIgnoreCase(title) || !bodies.add(text)) return false;
        remaining -= text.length();
        excerpts.put(new JSObject().put("title", title).put("excerpt", text)
            .put("visual", visual).put("clipped", clipped));
        return true;
    }
}

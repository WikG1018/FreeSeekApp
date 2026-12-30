package app.freeseek.chat;

import android.content.res.Resources;
import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** One app and one user intent. The model cannot submit coordinates or executable actions. */
final class PhoneFlow {
    static final int MAX_PAGES = 40;
    static final int MAX_ARTICLES = 12;
    private static final Pattern PRIVATE = Pattern.compile(
        "密码|口令|验证码|登录|登入|支付|付款|转账|银行卡|下单|收银台|授权登录|确认购买|身份验证|人脸识别|指纹验证|解锁|权限请求|授权确认|确认授权|安全验证|银行卡号|动态码"
        + "|\\b(password|passcode|pin|otp|verification code|security code|confirm purchase|confirm order|two.factor|log ?in|sign ?in|checkout|payment|pay now|bank transfer|authorize|unlock)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern UNSAFE_PACKAGE = Pattern.compile(
        "(?:^|\\.)(systemui|permissioncontroller|packageinstaller|settings|launcher[0-9]*|inputmethod|dialer|telecom|"
        + "keyguard|systemmanager|securitycenter|wallet|payments?|bank|authenticator|keystore|passwords?|supersu)(?:\\.|$)");
    final String mode, app, query, target;
    final int pages, readCount;
    final boolean up, openDetail, expand;

    private PhoneFlow(String mode, String app, String query, String target, int pages, boolean up, boolean openDetail, boolean expand, int readCount) {
        this.readCount = readCount;
        this.mode = mode;
        this.app = app;
        this.query = query;
        this.target = target;
        this.pages = pages;
        this.up = up;
        this.openDetail = openDetail;
        this.expand = expand;
    }

    private static final Pattern INVISIBLE = Pattern.compile("[\\p{Cf}\\uFE00-\\uFE0F]");
    private static final Pattern BETWEEN_HAN = Pattern.compile("(?<=[\\u3400-\\u9fff])[\\s\\p{Z}]+(?=[\\u3400-\\u9fff])");

    // Only use canonical text for safety decisions, never to change what the user typed.
    static String safetyText(String text) {
        if (text == null || text.isEmpty()) return "";
        String value = Normalizer.normalize(text, Normalizer.Form.NFKC);
        value = INVISIBLE.matcher(value).replaceAll("");
        return BETWEEN_HAN.matcher(value).replaceAll("").trim();
    }

    static boolean privateText(String text) { return privateLabel(safetyText(text)); }
    static boolean privateLabel(String normalized) { return PRIVATE.matcher(normalized).find(); }

    static boolean restricted(String packageName, String label) {
        String pkg = packageName.toLowerCase(Locale.ROOT);
        if (pkg.equals("android") || pkg.startsWith("com.android.systemui") || (pkg.equals("app.freeseek.chat") || pkg.startsWith("app.freeseek.runtime"))
            || pkg.contains("alipay") || pkg.contains("bank") || pkg.contains("wallet") || pkg.contains("payapp")
            || pkg.contains("keychain") || pkg.contains("password") || pkg.contains("authenticator")
            || pkg.contains("permissioncontroller") || pkg.contains("packageinstaller")) return true;
        // Normal app IDs often start with com.android or com.google.android.
        return UNSAFE_PACKAGE.matcher(pkg.replaceFirst("^com\\.(?:google\\.)?android\\.", "")).find()
            || safetyText(label).matches("(?is).*(银行|钱包|支付宝|支付|验证器|密码|系统设置|手机管家|安全中心|\\b(bank|banking|payments?|wallet|authenticator|password manager|system settings)\\b).*");
    }

    private static String field(JSONObject args, String key, int limit) {
        Object value = args.opt(key);
        if (!(value instanceof String raw)) throw new IllegalArgumentException();
        String text = raw.trim();
        if (text.isEmpty() || text.length() > limit || text.matches("(?s).*[\\p{Cc}\\p{Cf}].*")
                || text.contains("://") || privateText(text) || text.matches(".*\\d{10,}.*")) throw new IllegalArgumentException();
        return text;
    }

    static PhoneFlow parse(JSONObject args) {
        String mode = args.optString("action");
        String app = field(args, "app", 60);
        boolean search = mode.equals("search"), find = mode.equals("find"), scroll = mode.equals("scroll");
        if (!search && !find && !scroll) throw new IllegalArgumentException();
        var keys = args.keys();
        while (keys.hasNext()) {
            String k = keys.next();
            if (!(k.equals("app") || k.equals("action") || k.equals("pages") ||
                ((k.equals("query") || k.equals("read_count")) && search) || (k.equals("target") && !scroll) ||
                (k.equals("direction") && !search) ||
                (!scroll && (k.equals("open_detail") || k.equals("expand_text"))))) throw new IllegalArgumentException();
        }
        String query = search ? field(args, "query", 80) : "";
        String target = find || args.has("target") ? field(args, "target", 60) : "";
        int requested = args.optInt("read_count", 0);
        int pages = args.optInt("pages", scroll ? 1 : requested > 0 ? Math.min(MAX_PAGES, 10 + 2 * requested) : 12);
        if (pages < 1 || pages > MAX_PAGES || args.has("pages") &&
                (!(args.opt("pages") instanceof Number n) || n.doubleValue() != pages)) throw new IllegalArgumentException();
        String direction = args.optString("direction", "down");
        if (!direction.equals("down") && !direction.equals("up")) throw new IllegalArgumentException();
        for (String name : new String[]{"open_detail", "expand_text"}) {
            if (args.has(name) && !(args.opt(name) instanceof Boolean)) throw new IllegalArgumentException();
        }
        boolean open = args.optBoolean("open_detail"), expand = args.optBoolean("expand_text");
        if ((expand && !open) || (open && (target.length() < 2 || !PhoneTargets.readable(target)))) {
            throw new IllegalArgumentException();
        }
        int count = args.optInt("read_count", 0);
        if (args.has("read_count") && (!(args.opt("read_count") instanceof Number n) ||
                n.doubleValue() != count || count < 1 || count > MAX_ARTICLES || query.length() < 2 || expand ||
                (!target.isEmpty() && (!open || count != 1)))) throw new IllegalArgumentException();
        return new PhoneFlow(mode, app, query, target, pages, direction.equals("up"), open || count > 0, expand, count);
    }

    // Reuse the same strict targeting checks after selecting a title from verified results.
    PhoneFlow forTitle(String selected) {
        return new PhoneFlow(mode, app, query, selected, pages, up, true, false, readCount);
    }

    String preview(Resources words) {
        String direction = words.getString(up ? R.string.fs_up : R.string.fs_down);
        if (mode.equals("scroll")) return words.getQuantityString(R.plurals.fs_scroll, pages, direction, pages);
        String what = mode.equals("search") ? words.getString(R.string.fs_search_term, query) : "";
        String separator = what.isEmpty() ? "" : "\n";
        if (readCount > 0) return what + separator + (target.isEmpty()
            ? words.getQuantityString(R.plurals.fs_read_matches, readCount, readCount)
            : words.getString(R.string.fs_read_target, target));
        if (target.isEmpty()) return what;
        return what + separator + words.getQuantityString(R.plurals.fs_find_target, pages, direction, target, pages) +
            (!openDetail ? "" : "\n" + words.getString(expand ? R.string.fs_expand : R.string.fs_details));
    }
}

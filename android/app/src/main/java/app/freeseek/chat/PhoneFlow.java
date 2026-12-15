package app.freeseek.chat;

import java.util.Locale;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** Three closed, local workflows. No coordinates, model-selected buttons, scripts or shell commands. */
final class PhoneFlow {
    static final int MAX_PAGES = 6;
    private static final Pattern PRIVATE = Pattern.compile(
        "密码|口令|验证码|登录|登入|支付|付款|转账|银行卡|下单|收银台|授权登录|确认购买|身份验证|人脸识别|指纹验证|解锁|权限请求|授权确认|确认授权|安全验证|银行卡号|动态码"
        + "|\\b(password|passcode|pin|otp|verification code|security code|confirm purchase|confirm order|two.factor|log ?in|sign ?in|checkout|payment|pay now|bank transfer|authorize|unlock)\\b",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern UNSAFE_PACKAGE = Pattern.compile(
        "(?:^|\\.)(systemui|permissioncontroller|packageinstaller|settings|launcher[0-9]*|inputmethod|dialer|telecom|"
        + "keyguard|systemmanager|securitycenter|wallet|payments?|bank|authenticator|keystore|passwords?|supersu)(?:\\.|$)");
    final String mode, app, query, target;
    final int pages;
    final boolean up;

    private PhoneFlow(String mode, String app, String query, String target, int pages, boolean up) {
        this.mode = mode;
        this.app = app;
        this.query = query;
        this.target = target;
        this.pages = pages;
        this.up = up;
    }

    static boolean privateText(String text) { return PRIVATE.matcher(text).find(); }

    static boolean restricted(String packageName, String label) {
        String pkg = packageName.toLowerCase(Locale.ROOT);
        if (pkg.equals("android") || pkg.startsWith("com.android.systemui") || (pkg.equals("app.freeseek.chat") || pkg.startsWith("app.freeseek.runtime"))
            || pkg.contains("alipay") || pkg.contains("bank") || pkg.contains("wallet") || pkg.contains("payapp")
            || pkg.contains("keychain") || pkg.contains("password") || pkg.contains("authenticator")
            || pkg.contains("permissioncontroller") || pkg.contains("packageinstaller")) return true;
        // Normal app IDs often start with com.android or com.google.android.
        return UNSAFE_PACKAGE.matcher(pkg.replaceFirst("^com\\.(?:google\\.)?android\\.", "")).find()
            || label.matches(".*(银行|钱包|支付宝|支付|验证器|密码|系统设置|手机管家|安全中心).*");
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
                (k.equals("query") && search) || (k.equals("target") && !scroll) ||
                (k.equals("direction") && !search))) throw new IllegalArgumentException();
        }
        String query = search ? field(args, "query", 80) : "";
        String target = find || args.has("target") ? field(args, "target", 60) : "";
        int pages = args.optInt("pages", scroll ? 1 : MAX_PAGES);
        if (pages < 1 || pages > MAX_PAGES || args.has("pages") &&
                (!(args.opt("pages") instanceof Number n) || n.doubleValue() != pages)) throw new IllegalArgumentException();
        String direction = args.optString("direction", "down");
        if (!direction.equals("down") && !direction.equals("up")) throw new IllegalArgumentException();
        return new PhoneFlow(mode, app, query, target, pages, direction.equals("up"));
    }

    String preview(boolean zh) {
        String direction = up ? (zh ? "向上" : "up") : (zh ? "向下" : "down");
        if (mode.equals("scroll")) return zh ? direction + "翻 " + pages + " 页" : "Scroll " + direction + " by " + pages + " pages";
        String what = mode.equals("search") ? (zh ? "搜索「" + query + "」" : "Search for “" + query + "”") : "";
        if (target.isEmpty()) return what;
        return what + (what.isEmpty() ? "" : "\n") +
            (zh ? direction + "查找「" + target + "」，最多翻 " + pages + " 页" :
                "Look for “" + target + "” · up to " + pages + " pages " + direction);
    }
}

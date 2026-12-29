package app.freeseek.chat;

import android.content.Context;
import android.content.res.Configuration;
import android.content.res.Resources;
import java.util.Locale;

/** Localized system surfaces follow the selected app language without changing the device,
 * resetting the WebView, or setting a global formatting locale for service requests. */
final class AppLanguage {
    private static final String PREFS = "freeseek-appearance", KEY = "language";
    private static int revision;
    static int revision() { return revision; }
    private AppLanguage() {}

    static boolean valid(String tag) {
        if (tag == null) return false;
        return switch (tag) {
            case "zh-CN", "zh-TW", "en-US", "ja-JP", "ko-KR", "es-ES", "ru-RU", "pt-BR",
                 "fr-FR", "de-DE", "id-ID", "vi-VN", "ar" -> true;
            default -> false;
        };
    }

    static void select(Context context, String tag) {
        if (!valid(tag)) throw new IllegalArgumentException("Unknown language");
        var prefs = context.getSharedPreferences(PREFS, 0);
        if (tag.equals(prefs.getString(KEY, ""))) return;
        prefs.edit().putString(KEY, tag).apply();
        revision++;
        LiveTaskProgress.refreshNotifications();
    }

    static Resources current(Context context) { return forWork(context, null); }

    /** Old reminders store only a Chinese/English flag. Use it until the first language sync. */
    static Resources forWork(Context context, Boolean legacyChinese) {
        String saved = context.getSharedPreferences(PREFS, 0).getString(KEY, "");
        if (valid(saved)) return localized(context, saved);
        return legacyChinese == null ? context.getResources()
            : localized(context, legacyChinese ? "zh-CN" : "en-US");
    }

    static Resources localized(Context context, String tag) {
        Locale requested = Locale.forLanguageTag(tag);
        Configuration current = context.getResources().getConfiguration();
        if (current.getLocales().get(0).equals(requested)) return context.getResources();
        Configuration override = new Configuration();
        override.setLocale(requested);
        return context.createConfigurationContext(override).getResources();
    }
}

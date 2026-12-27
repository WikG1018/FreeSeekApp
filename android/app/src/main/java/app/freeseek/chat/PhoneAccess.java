package app.freeseek.chat;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.text.Normalizer;
import java.util.Locale;

/** Local only. No grants, app names or conversation IDs are included in chat exports. */
final class PhoneAccess {
    private static final String PREFIX = "chat.";
    private final SharedPreferences prefs;

    PhoneAccess(Context context) {
        this(context.getSharedPreferences("phone-assist", Context.MODE_PRIVATE));
    }

    PhoneAccess(SharedPreferences prefs) { this.prefs = prefs; }

    // Older disclosures promised a text-only local workflow. They do not cover images.
    boolean consent() { return prefs.getBoolean("screenConsent", false); }
    boolean automatic() { return consent() && prefs.getBoolean("allChats", false); }

    void consent(boolean enable) {
        if (!enable) prefs.edit().clear().apply();
        else prefs.edit().putBoolean("screenConsent", true).apply();
    }

    void automatic(boolean enable) {
        if (!consent()) return;
        // Turning this off should ask again even in previously approved chats.
        prefs.edit().clear().putBoolean("screenConsent", true).putBoolean("allChats", enable).apply();
    }

    private static String key(String chat) {
        if (chat == null || chat.trim().isEmpty() || chat.length() > 512) return null;
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(chat.getBytes(StandardCharsets.UTF_8));
            return PREFIX + Base64.encodeToString(digest, Base64.NO_WRAP | Base64.URL_SAFE);
        } catch (NoSuchAlgorithmException impossible) { throw new IllegalStateException(impossible); }
    }

    boolean granted(String chat, boolean assist) {
        String id = key(chat);
        if (id == null || (assist && !consent())) return false;
        return automatic() || prefs.getInt(id, 0) >= (assist ? 2 : 1);
    }

    void grant(String chat, boolean assist) {
        String id = key(chat);
        if (id != null && !(assist && !consent()) && !granted(chat, assist)) {
            prefs.edit().putInt(id, assist ? 2 : 1).apply();
        }
    }

    // Existing approvals cover navigation, not sending article excerpts. Bind the
    // extra grant to the conversation, exact installed app and selected service.
    private String readingKey(String chat, String owner, String provider) {
        String id = key(chat), destination = key(owner + "\n" + provider);
        return id == null || destination == null || provider.isEmpty() ? null : id + ".read." + destination;
    }

    boolean mayRead(String chat, String owner, String provider) {
        String id = readingKey(chat, owner, provider);
        return id != null && consent() && prefs.getBoolean(id, false);
    }

    void allowRead(String chat, String owner, String provider) {
        String id = readingKey(chat, owner, provider);
        if (id != null && consent()) prefs.edit().putBoolean(id, true).apply();
    }

    // When one route mixes reading and searching, approval of the search-only app
    // must neither unlock all apps nor silently allow reading that app later.
    boolean maySearch(String chat, String owner) {
        String key = readingKey(chat, owner, "search-only");
        return key != null && consent() && prefs.getBoolean(key, false);
    }

    void allowSearch(String chat, String owner) {
        String key = readingKey(chat, owner, "search-only");
        if (key != null && consent()) prefs.edit().putBoolean(key, true).apply();
    }

    void forget(String chat) {
        if (chat == null) {
            var edit = prefs.edit();
            for (String k : prefs.getAll().keySet()) if (k.startsWith(PREFIX)) edit.remove(k);
            edit.apply();
        } else {
            String id = key(chat);
            if (id == null) return;
            var edit = prefs.edit().remove(id);
            for (String k : prefs.getAll().keySet()) if (k.startsWith(id + ".read.")) edit.remove(k);
            edit.apply();
        }
    }

    boolean hasChats() {
        for (String k : prefs.getAll().keySet()) if (k.startsWith(PREFIX)) return true;
        return false;
    }

    static String normalized(String name) {
        return Normalizer.normalize(name, Normalizer.Form.NFKC)
            .toLowerCase(Locale.ROOT).replaceAll("[\\p{Z}\\s\\p{Cf}]", "");
    }

    // Never launch the first substring match. A different package with the
    // same label requires clarification, even in an already approved chat.
    static int match(String suggestion, String[] labels, String[] packages) {
        String wanted = normalized(suggestion);
        if (wanted.isEmpty()) return -1;
        int found = -1;
        for (int i = 0; i < labels.length; i++) {
            if (!normalized(labels[i]).equals(wanted)) continue;
            if (found >= 0 && !packages[found].equals(packages[i])) return -2;
            if (found < 0) found = i;
        }
        return found;
    }
}

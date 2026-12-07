package app.freeseek.chat;

import android.icu.text.BreakIterator;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.graphics.Rect;
import android.view.ActionMode;
import android.view.Menu;
import android.view.MenuItem;
import android.view.View;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Locale;

@CapacitorPlugin(name = "MessageText")
public final class MessageTextPlugin extends Plugin {
    private ActionMode menu;
    private String menuId;
    private final Rect anchor = new Rect();

    /** Some WebViews omit the Chinese word dictionary. Use the one on the device. */
    @PluginMethod public void wordBounds(PluginCall call) {
        String text = call.getString("text", "");
        int offset = call.getInt("offset", -1);
        if (text == null || text.length() > 160 || offset < 0 || offset >= text.length()) {
            call.reject("Invalid text range");
            return;
        }
        BreakIterator words = BreakIterator.getWordInstance(Locale.CHINESE);
        words.setText(text);
        int end = words.following(offset);
        int start = words.previous();
        if (singleHan(words, text, start)) {
            boolean left = singleHan(words, text, start - 1);
            boolean right = singleHan(words, text, end);
            if (left && !right && !singleHan(words, text, start - 2)) start--;
            if (right && !left && !singleHan(words, text, end + 1)) end++;
        }
        call.resolve(new JSObject().put("start", start).put("end", end));
    }

    private static boolean singleHan(BreakIterator words, String text, int at) {
        return at >= 0 && at < text.length() && Character.UnicodeScript.of(text.charAt(at)) == Character.UnicodeScript.HAN
            && words.isBoundary(at) && words.isBoundary(at + 1);
    }

    private void position(PluginCall call, WebView view) {
        int x = Math.round(call.getFloat("x", 0.5f) * view.getWidth());
        int y = Math.round(call.getFloat("y", 0.5f) * view.getHeight());
        anchor.set(x, y, x + 1, y + 1);
    }

    @PluginMethod public void presentCopyMenu(PluginCall call) {
        WebView view = getBridge().getWebView();
        view.post(() -> {
            if (!view.isAttachedToWindow() || !view.hasWindowFocus()) {
                call.resolve(new JSObject().put("result", "unavailable"));
                return;
            }
            if (menu != null) menu.finish();
            menuId = call.getString("id");
            position(call, view);
            ActionMode created = view.startActionMode(new ActionMode.Callback2() {
                private String result = "dismissed";
                @Override public boolean onCreateActionMode(ActionMode mode, Menu items) {
                    String label = call.getString("copyLabel", view.getResources().getString(android.R.string.copy));
                    items.add(Menu.NONE, android.R.id.copy, 0, label)
                        .setShowAsAction(MenuItem.SHOW_AS_ACTION_IF_ROOM);
                    return true;
                }
                @Override public boolean onPrepareActionMode(ActionMode mode, Menu items) { return false; }
                @Override public void onGetContentRect(ActionMode mode, View source, Rect out) { out.set(anchor); }
                @Override public boolean onActionItemClicked(ActionMode mode, MenuItem item) {
                    if (item.getItemId() != android.R.id.copy) return false;
                    view.evaluateJavascript("(()=>{const s=getSelection(), b=document.querySelector('[data-message-native-selection]');"
                        + "return s && b && b.contains(s.anchorNode) && b.contains(s.focusNode) ? s.toString() : ''})()", json -> {
                        if (mode != menu) return;
                        try {
                            Object value = new org.json.JSONTokener(json).nextValue();
                            if (value instanceof String && !((String) value).isEmpty()) {
                                ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
                                clipboard.setPrimaryClip(ClipData.newPlainText("FreeSeek", (String) value));
                                result = "copied";
                            } else result = "unavailable";
                        } catch (Exception error) {
                            result = "unavailable";
                        }
                        mode.finish();
                    });
                    return true;
                }
                @Override public void onDestroyActionMode(ActionMode mode) {
                    if (mode == menu) { menu = null; menuId = null; }
                    call.resolve(new JSObject().put("result", result));
                }
            }, ActionMode.TYPE_FLOATING);
            menu = created;
            if (created == null) call.resolve(new JSObject().put("result", "unavailable"));
        });
    }

    @PluginMethod public void moveCopyMenu(PluginCall call) {
        WebView view = getBridge().getWebView();
        view.post(() -> {
            if (menu != null && menuId != null && menuId.equals(call.getString("id"))) {
                position(call, view);
                menu.invalidateContentRect();
            }
            call.resolve();
        });
    }

    @PluginMethod public void dismissCopyMenu(PluginCall call) {
        getBridge().getWebView().post(() -> {
            if (menu != null && menuId != null && menuId.equals(call.getString("id"))) menu.finish();
            call.resolve();
        });
    }
}

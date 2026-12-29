package app.freeseek.chat;

import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.util.TypedValue;
import androidx.core.view.WindowCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** 原生安全区底色与应用主题一致；不重建 Activity，不打断进行中的会话。 */
@CapacitorPlugin(name = "Appearance")
public class AppearancePlugin extends Plugin {
    private boolean dark;
    private boolean followSystem;
    private String style = "classic";
    private int windowColor;
    private int appliedMode = -1;

    private boolean systemDark(Configuration config) {
        return (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }
    @Override public void load() {
        var saved = getContext().getSharedPreferences("freeseek-appearance", 0);
        style = saved.getString("style", "classic");
        followSystem = saved.getBoolean("followSystem", !saved.contains("dark"));
        dark = followSystem ? systemDark(getContext().getResources().getConfiguration())
            : saved.getBoolean("dark", false);
        getActivity().runOnUiThread(this::apply);
    }
    @PluginMethod public void getIcon(PluginCall call) {
        call.resolve(new JSObject().put("classic", AppIcons.classic(getContext())));
    }
    @PluginMethod public void setLanguage(PluginCall call) {
        String language = call.getString("locale");
        if (!AppLanguage.valid(language)) {
            call.reject("Unsupported language");
            return;
        }
        getActivity().runOnUiThread(() -> {
            AppLanguage.select(getContext(), language);
            call.resolve();
        });
    }
    @PluginMethod public void selectIcon(PluginCall call) {
        Boolean classic = call.getBoolean("classic");
        if (classic == null) {
            call.reject("Missing icon selection");
            return;
        }
        getActivity().runOnUiThread(() -> {
            try {
                AppIcons.select(getActivity(), classic);
                call.resolve();
            } catch (RuntimeException error) {
                DiagnosticsLog.warn(getContext(), "app", "appearance.icon-failed",
                    new JSObject().put("reason", error.getClass().getSimpleName()));
                call.reject("Could not switch launcher icon", error);
            }
        });
    }
    @PluginMethod public void setTheme(PluginCall call) {
        boolean value = Boolean.TRUE.equals(call.getBoolean("dark", false));
        String selected = call.getString("style", "classic");
        boolean system = Boolean.TRUE.equals(call.getBoolean("followSystem", false));
        getActivity().runOnUiThread(() -> {
            dark = value;
            style = selected;
            followSystem = system;
            getContext().getSharedPreferences("freeseek-appearance", 0).edit()
                .putBoolean("dark", dark).putString("style", style).putBoolean("followSystem", followSystem).apply();
            apply(); call.resolve();
        });
    }
    @Override protected void handleOnConfigurationChanged(Configuration configuration) {
        super.handleOnConfigurationChanged(configuration);
        if (followSystem) dark = systemDark(configuration);
        apply();
    }
    static int windowStyle(String style, boolean dark) {
        if ("dawn".equals(style)) return dark ? R.style.FreeSeekWindowDawnDark : R.style.FreeSeekWindowDawn;
        if ("dusk".equals(style)) return R.style.FreeSeekWindowDusk;
        if ("firefly".equals(style)) return R.style.FreeSeekWindowFirefly;
        return dark ? R.style.FreeSeekWindowDark : R.style.FreeSeekWindowLight;
    }
    static int themeColor(Context context, int attr, int fallback) {
        TypedValue value = new TypedValue();
        if (context.getTheme().resolveAttribute(attr, value, true)
            && value.type >= TypedValue.TYPE_FIRST_COLOR_INT && value.type <= TypedValue.TYPE_LAST_COLOR_INT) {
            return value.data;
        }
        return context.getColor(fallback);
    }

    // A window drawn by Android before the WebView is visible cannot read our CSS or
    // the Activity's runtime theme. Persist only the app's night override on Android 12+.
    private void syncLaunchMode() {
        if (Build.VERSION.SDK_INT < 31) return;
        int mode = followSystem ? UiModeManager.MODE_NIGHT_AUTO
            : dark ? UiModeManager.MODE_NIGHT_YES : UiModeManager.MODE_NIGHT_NO;
        if (mode == appliedMode) return;
        int previous = appliedMode;
        try {
            var manager = getActivity().getSystemService(UiModeManager.class);
            if (manager == null) return;
            appliedMode = mode;
            // AUTO clears an app-local override so subsequent system changes apply.
            manager.setApplicationNightMode(mode);
        } catch (RuntimeException unsupported) {
            appliedMode = previous;
            DiagnosticsLog.warn(getContext(), "app", "appearance.launch-mode-unavailable",
                new JSObject().put("exception", unsupported.getClass().getSimpleName()));
        }
    }

    private void apply() {
        if (getActivity() == null) return;
        syncLaunchMode();
        // SystemBars 在旋转/改样式时会再次读 windowBackground，主题属性也要同步。
        getActivity().getTheme().applyStyle(windowStyle(style, dark), true);
        int color = themeColor(getActivity(), android.R.attr.windowBackground, R.color.freeseek_launch_surface);
        var window = getActivity().getWindow();
        if (windowColor != color) {
            windowColor = color;
            window.setBackgroundDrawable(new ColorDrawable(color));
            if (Build.VERSION.SDK_INT >= 33) AppIcons.updateRecents(getActivity());
        }
        if (getBridge().getWebView() != null) getBridge().getWebView().setBackgroundColor(color);
        var controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
        if (getActivity() instanceof MainActivity activity) activity.refreshStartupColors();
    }
}

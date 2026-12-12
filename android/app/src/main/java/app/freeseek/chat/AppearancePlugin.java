package app.freeseek.chat;

import android.content.res.Configuration;
import android.graphics.Color;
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
    private void apply() {
        if (getActivity() == null) return;
        // SystemBars 在旋转/改样式时会再次读 windowBackground，主题属性也要同步。
        int windowStyle = dark ? R.style.FreeSeekWindowDark : R.style.FreeSeekWindowLight;
        if ("dawn".equals(style)) windowStyle = dark ? R.style.FreeSeekWindowDawnDark : R.style.FreeSeekWindowDawn;
        if ("dusk".equals(style)) windowStyle = R.style.FreeSeekWindowDusk;
        if ("firefly".equals(style)) windowStyle = R.style.FreeSeekWindowFirefly;
        getActivity().getTheme().applyStyle(windowStyle, true);
        TypedValue background = new TypedValue();
        int color = getActivity().getTheme().resolveAttribute(android.R.attr.windowBackground, background, true)
            ? background.data : (dark ? Color.rgb(21, 21, 23) : Color.WHITE);
        var window = getActivity().getWindow();
        window.getDecorView().setBackgroundColor(color);
        if (getBridge().getWebView() != null) getBridge().getWebView().setBackgroundColor(color);
        var controller = WindowCompat.getInsetsController(window, window.getDecorView());
        controller.setAppearanceLightStatusBars(!dark);
        controller.setAppearanceLightNavigationBars(!dark);
    }
}

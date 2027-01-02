package app.freeseek.chat;

import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.annotation.NonNull;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import androidx.core.view.WindowInsetsCompat;
import com.getcapacitor.Bridge;
import com.getcapacitor.WebViewListener;
import java.util.List;
import java.util.Locale;

/** 画布延伸到系统栏。把可操作区域的四边距离交给页面，键盘高度在原生层随系统动画逐帧同步。 */
final class WindowEdges {
    private static final int SYSTEM_BARS =
        WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout();

    private final Window window;
    private final Bridge bridge;
    private Insets systemBars;
    private boolean imeOpen;
    private int targetKeyboardPadding;
    private int activeImeAnimations;
    private int currentNativeBottomPx = -1;
    private String lastScript;

    WindowEdges(Window window, Bridge bridge) {
        this.window = window;
        this.bridge = bridge;
    }

    void install() {
        WindowCompat.setDecorFitsSystemWindows(window, false);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) {
            window.setStatusBarContrastEnforced(false);
            // Keep the platform contrast protection for button navigation. Android
            // leaves the transparent gesture area alone.
            window.setNavigationBarContrastEnforced(true);
        }
        if (Build.VERSION.SDK_INT >= 28) {
            window.setNavigationBarDividerColor(Color.TRANSPARENT);
            WindowManager.LayoutParams layout = window.getAttributes();
            layout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(layout);
        }
        View decor = window.getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (view, insets) -> {
            Insets system = insets.getInsets(SYSTEM_BARS);
            int keyboard = insets.isVisible(WindowInsetsCompat.Type.ime())
                ? insets.getInsets(WindowInsetsCompat.Type.ime()).bottom : 0;
            targetKeyboardPadding = keyboard > system.bottom ? keyboard : 0;
            imeOpen = targetKeyboardPadding > 0;
            systemBars = system;
            if (activeImeAnimations == 0) {
                applyPadding(view, targetKeyboardPadding);
                currentNativeBottomPx = imeOpen ? 0 : system.bottom;
            }
            publish(false);
            return stripHandledInsets(insets);
        });
        ViewCompat.setWindowInsetsAnimationCallback(decor,
            new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_STOP) {
                @Override
                public void onPrepare(@NonNull WindowInsetsAnimationCompat animation) {
                    if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                        activeImeAnimations += 1;
                    }
                }

                @NonNull
                @Override
                public WindowInsetsAnimationCompat.BoundsCompat onStart(
                    @NonNull WindowInsetsAnimationCompat animation,
                    @NonNull WindowInsetsAnimationCompat.BoundsCompat bounds
                ) {
                    if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                        publish(false);
                    }
                    return bounds;
                }

                @NonNull
                @Override
                public WindowInsetsCompat onProgress(
                    @NonNull WindowInsetsCompat insets,
                    @NonNull List<WindowInsetsAnimationCompat> runningAnimations
                ) {
                    boolean hasIme = false;
                    for (WindowInsetsAnimationCompat anim : runningAnimations) {
                        if ((anim.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                            hasIme = true;
                            break;
                        }
                    }
                    if (!hasIme) {
                        return stripHandledInsets(insets);
                    }
                    int keyboard = Math.max(0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom);
                    int navBottom = systemBars != null
                        ? systemBars.bottom
                        : insets.getInsets(SYSTEM_BARS).bottom;
                    // 键盘在导航栏高度内升起时保持 padding + nativeBottom 恒定，输入框不先下坠再跳起；
                    // 越过导航栏后紧贴键盘上沿逐帧滑升。
                    int nextNativeBottom = Math.max(0, navBottom - keyboard);
                    applyPadding(decor, keyboard);
                    if (nextNativeBottom != currentNativeBottomPx) {
                        currentNativeBottomPx = nextNativeBottom;
                        publish(false);
                    }
                    return stripHandledInsets(insets);
                }

                @Override
                public void onEnd(@NonNull WindowInsetsAnimationCompat animation) {
                    if ((animation.getTypeMask() & WindowInsetsCompat.Type.ime()) != 0) {
                        activeImeAnimations = Math.max(0, activeImeAnimations - 1);
                        if (activeImeAnimations == 0) {
                            applyPadding(decor, targetKeyboardPadding);
                            int navBottom = systemBars != null ? systemBars.bottom : 0;
                            currentNativeBottomPx = imeOpen ? 0 : navBottom;
                            publish(false);
                        }
                    }
                }
            });
        // 旋转和分屏时，insets 回调可能早于窗口重新布局。
        decor.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> {
            if (bottom - top != oldBottom - oldTop) publish(false);
        });
        bridge.addWebViewListener(new WebViewListener() {
            @Override public void onPageCommitVisible(WebView view, String url) { publish(true); }
            @Override public void onPageLoaded(WebView view) {
                publish(true);
                ViewCompat.requestApplyInsets(decor);
            }
        });
        ViewCompat.requestApplyInsets(decor);
    }

    private static void applyPadding(View view, int bottomPadding) {
        if (view.getPaddingBottom() != bottomPadding || view.getPaddingTop() != 0 ||
                view.getPaddingLeft() != 0 || view.getPaddingRight() != 0) {
            view.setPadding(0, 0, 0, bottomPadding);
        }
    }

    private static WindowInsetsCompat stripHandledInsets(WindowInsetsCompat insets) {
        // Chromium 139+ 还会按 IME 自动缩小视觉视口，清零已处理的距离以免重复留白。
        return new WindowInsetsCompat.Builder(insets)
            .setInsets(SYSTEM_BARS | WindowInsetsCompat.Type.ime(), Insets.NONE)
            .setVisible(WindowInsetsCompat.Type.ime(), false)
            .setDisplayCutout(null)
            .build();
    }

    private void publish(boolean newDocument) {
        int windowHeight = window.getDecorView().getHeight();
        if (systemBars == null || windowHeight == 0 || bridge.getWebView() == null) return;
        float density = bridge.getWebView().getResources().getDisplayMetrics().density;
        int bottomPx = currentNativeBottomPx >= 0
            ? currentNativeBottomPx
            : (imeOpen ? 0 : systemBars.bottom);
        boolean animating = activeImeAnimations > 0;
        // 前景继续使用已扣除键盘的 WebView。被遮住的页面用含 padding 的窗口原高和原导航栏距离。
        // 导航切换时根节点可能尚未建立，页面提交后会再次同步安全区。
        String script = String.format(Locale.US,
            "(function(){var r=document.documentElement;if(!r)return;var s=r.style;" +
            "s.setProperty('--fs-native-top','%.2fpx');s.setProperty('--fs-native-bottom','%.2fpx');" +
            "s.setProperty('--fs-native-left','%.2fpx');s.setProperty('--fs-native-right','%.2fpx');" +
            "s.setProperty('--fs-native-window-height','%.2fpx');s.setProperty('--fs-native-system-bottom','%.2fpx');" +
            "if(%b){r.setAttribute('data-ime-open','');}else{r.removeAttribute('data-ime-open');}" +
            "if(%b){r.setAttribute('data-ime-animating','');}else{r.removeAttribute('data-ime-animating');}})()",
            systemBars.top / density, bottomPx / density,
            systemBars.left / density, systemBars.right / density,
            windowHeight / density, systemBars.bottom / density, imeOpen, animating);
        if (newDocument || !script.equals(lastScript)) {
            lastScript = script;
            bridge.getWebView().evaluateJavascript(script, null);
        }
    }
}

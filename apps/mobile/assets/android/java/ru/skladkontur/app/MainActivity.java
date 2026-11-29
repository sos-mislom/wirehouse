package ru.skladkontur.app;

import android.os.Build;
import android.os.Bundle;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsAnimationCompat;
import com.getcapacitor.BridgeActivity;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private boolean imeVisible = false;

    private void publishImeVisibility(WebView webView, WindowInsetsCompat insets) {
        boolean visible = insets.isVisible(WindowInsetsCompat.Type.ime());
        if (visible == imeVisible) return;
        imeVisible = visible;
        webView.post(() -> webView.evaluateJavascript(
            "document.documentElement.toggleAttribute('data-native-ime-visible', " + visible + ");", null));
    }
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureSessionPlugin.class);
        super.onCreate(savedInstanceState);
        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        // Observe real OS keyboard visibility without replacing Capacitor's
        // insets handling on older Android or guessing from a focused input.
        ViewCompat.setWindowInsetsAnimationCallback(webView,
            new WindowInsetsAnimationCompat.Callback(WindowInsetsAnimationCompat.Callback.DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                @Override
                public WindowInsetsCompat onProgress(WindowInsetsCompat insets, List<WindowInsetsAnimationCompat> animations) {
                    publishImeVisibility(webView, insets);
                    return insets;
                }
            });

        // Capacitor 7's edge-to-edge listener consumes the insets after applying
        // only system bars. On Android 15+ include the IME in that same margin:
        // the union takes the maximum bottom inset, rather than adding the
        // navigation bar a second time. Older Android keeps native adjustResize.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM && getBridge() != null) {
            ViewCompat.setOnApplyWindowInsetsListener(webView, (view, windowInsets) -> {
                publishImeVisibility(webView, windowInsets);
                Insets safe = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() |
                    WindowInsetsCompat.Type.displayCutout() |
                    WindowInsetsCompat.Type.ime()
                );
                ViewGroup.MarginLayoutParams margins = (ViewGroup.MarginLayoutParams) view.getLayoutParams();
                if (margins.leftMargin != safe.left || margins.topMargin != safe.top ||
                    margins.rightMargin != safe.right || margins.bottomMargin != safe.bottom) {
                    margins.setMargins(safe.left, safe.top, safe.right, safe.bottom);
                    view.setLayoutParams(margins);
                }
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(webView);
        }
    }
}

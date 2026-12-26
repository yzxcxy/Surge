package org.surge.notes;

import android.os.Build;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.Window;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Only system chrome and viewport dimensions cross this bridge. */
@CapacitorPlugin(name = "SurgeAppearance")
public class SurgeAppearancePlugin extends Plugin {
    private final ViewTreeObserver.OnGlobalLayoutListener layoutListener = () -> reportViewport(false);
    private String lastViewport = "";

    @Override
    public void load() {
        getBridge().getWebView().getViewTreeObserver().addOnGlobalLayoutListener(layoutListener);
    }

    @Override
    protected void handleOnDestroy() {
        ViewTreeObserver observer = getBridge().getWebView().getViewTreeObserver();
        if (observer.isAlive()) observer.removeOnGlobalLayoutListener(layoutListener);
    }

    @PluginMethod
    public void setTheme(PluginCall call) {
        boolean dark = call.getBoolean("dark", false);
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            WindowInsetsControllerCompat controls = WindowCompat.getInsetsController(window, window.getDecorView());
            controls.setAppearanceLightStatusBars(!dark);
            controls.setAppearanceLightNavigationBars(!dark);
            if (Build.VERSION.SDK_INT < 35) {
                window.setStatusBarColor(dark ? 0xff18243a : 0xffe6effb);
                window.setNavigationBarColor(dark || Build.VERSION.SDK_INT < 26 ? 0xff1c2330 : 0xfffaf5ef);
            }
            // The initial layout can precede the JS listener on cold start.
            reportViewport(true);
            call.resolve();
        });
    }

    private void reportViewport(boolean force) {
        WebView web = getBridge().getWebView();
        WindowInsetsCompat insets = ViewCompat.getRootWindowInsets(web);
        if (insets == null || web.getHeight() <= 0) return;
        View decor = getActivity().getWindow().getDecorView();
        Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
        int[] position = new int[2];
        web.getLocationInWindow(position);
        int below = decor.getHeight() - web.getHeight() - position[1];
        // Only reserve the portion of each inset that actually overlaps the WebView.
        int top = Math.max(0, bars.top - position[1]);
        int bottom = Math.max(0, bars.bottom - below);
        int left = Math.max(0, bars.left - position[0]);
        int right = Math.max(0, bars.right - (decor.getWidth() - web.getWidth() - position[0]));
        int keyboard = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
            ? Math.max(0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom - below) : 0;
        float density = web.getResources().getDisplayMetrics().density;
        String viewport = Math.max(0, web.getHeight() - keyboard) / density + "," + top / density + ","
            + bottom / density + "," + left / density + "," + right / density;
        if (!force && viewport.equals(lastViewport)) return;
        lastViewport = viewport;
        web.evaluateJavascript("window.surgeSetVisibleHeight && window.surgeSetVisibleHeight(" + viewport + ")", null);
    }
}

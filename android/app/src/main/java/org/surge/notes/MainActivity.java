package org.surge.notes;

import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import java.util.Arrays;
import android.os.Build;
import android.os.Bundle;
import androidx.core.splashscreen.SplashScreen;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        SplashScreen.installSplashScreen(this);
        registerPlugin(SurgeCapturePlugin.class);
        registerPlugin(SurgeAppearancePlugin.class);
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1) updateShortcuts();
        if (bridge != null && bridge.getWebView() != null) {
            bridge.getWebView().getSettings().setSupportZoom(false);
            bridge.getWebView().getSettings().setBuiltInZoomControls(false);
        }
    }

    @android.annotation.TargetApi(Build.VERSION_CODES.N_MR1)
    private void updateShortcuts() {
        // Reuse the running singleTask activity. An open editor keeps its draft.
        ShortcutManager manager = getSystemService(ShortcutManager.class);
        if (manager == null) return;
        try {
            if (manager.isRateLimitingActive()) return;
            ShortcutInfo capture = new ShortcutInfo.Builder(this, "capture")
                .setShortLabel(getString(R.string.shortcut_capture))
                .setIcon(Icon.createWithResource(this, R.drawable.shortcut_capture))
                .setIntent(new Intent(this, MainActivity.class).setAction(SurgeCapturePlugin.CAPTURE))
                .build();
            ShortcutInfo today = new ShortcutInfo.Builder(this, "today")
                .setShortLabel(getString(R.string.shortcut_today))
                .setIcon(Icon.createWithResource(this, R.drawable.shortcut_today))
                .setIntent(new Intent(this, MainActivity.class).setAction(SurgeCapturePlugin.TODAY))
                .build();
            if (manager.getDynamicShortcuts().size() == 2 &&
                manager.getDynamicShortcuts().stream().allMatch(item ->
                    ("capture".equals(item.getId()) && capture.getShortLabel().equals(item.getShortLabel())) ||
                    ("today".equals(item.getId()) && today.getShortLabel().equals(item.getShortLabel())))) return;
            manager.setDynamicShortcuts(Arrays.asList(capture, today));
        } catch (IllegalStateException | IllegalArgumentException | SecurityException ignored) {
            // Launchers may restrict shortcuts, e.g. in a locked work profile.
        }
    }

    @Override
    public void onBackPressed() {
        if (bridge == null || bridge.getWebView() == null) {
            super.onBackPressed();
            return;
        }
        bridge.getWebView().evaluateJavascript(
            "Boolean(window.surgeHandleBack && window.surgeHandleBack())",
            result -> {
                if (!"true".equals(result)) MainActivity.super.onBackPressed();
            }
        );
    }
}

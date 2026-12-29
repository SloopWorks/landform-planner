package com.sloopworks.landform;

import android.app.Activity;
import android.content.SharedPreferences;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.TextView;
import java.nio.charset.StandardCharsets;

/** Android owns the activity. One render thread owns all OpenXR, EGL and GLES objects. */
public final class MainActivity extends Activity {
    static {
        System.loadLibrary("openxr_loader");
        System.loadLibrary("landform");
    }

    private final XrHud hud = new XrHud();
    private final VoiceInput voice = new VoiceInput(this);
    private final SitePicker sitePicker = new SitePicker(this);
    private volatile int guideEdition;
    private static final String LAYOUT_PREFS = "panel-layout-v1";
    private static final String[] LAYOUT_KEYS = {
        "stripX", "stripY", "stripWidth", "stripHeight", "panelX", "panelY", "panelWidth", "panelHeight",
        "legendX", "legendY", "legendWidth", "legendHeight", "legendPinned"
    };
    private float[] panelLayout;
    private LandformSync sync;
    private volatile int lifecycle;
    private native boolean runXR();

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        guideEdition = getSharedPreferences("guide", MODE_PRIVATE).getInt("edition", 0);
        panelLayout = readLayout();
        sync = new LandformSync(this);
        new Thread(() -> {
            boolean completed = runXR();
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                voice.pause();
                if (completed) {
                    finish();
                } else {
                    Log.e("Landform", "OpenXR unavailable");
                    TextView message = new TextView(this);
                    message.setBackgroundColor(Color.rgb(10, 34, 34));
                    message.setTextColor(Color.WHITE);
                    message.setGravity(Gravity.CENTER);
                    message.setTextSize(21);
                    message.setText("Landform needs a Quest OpenXR session.\nReturn to Home and reopen the app.");
                    setContentView(message);
                }
            });
        }, "LandformXR").start();
    }

    @Override protected void onResume() {
        super.onResume();
        voice.resume();
        sync.setActive(true);
        lifecycle = 1;
    }

    @Override protected void onPause() {
        lifecycle = 0;
        voice.pause();
        sync.setActive(false);
        super.onPause();
    }

    @Override protected void onDestroy() {
        lifecycle = -1;
        voice.pause();
        sync.close();
        super.onDestroy();
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == VoiceInput.PERMISSION)
            voice.permissionResult(results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED);
    }

    @Override protected void onActivityResult(int request, int status, Intent data) {
        super.onActivityResult(request, status, data);
        if (request == SitePicker.REQUEST) sitePicker.selected(status, data);
    }

    // Keep JNI methods and calls on the render thread. Standard UTF-8 preserves multilingual labels.
    private void openSiteXR() { sitePicker.open(); }
    private byte[] siteXR() { return sitePicker.poll(); }
    private void listenXR() { voice.listen(); }
    private void cancelVoiceXR() { voice.cancel(); }
    private String voiceXR() { return voice.poll(); }
    private boolean guideSeenXR(int edition) { return guideEdition >= edition; }
    private void guideDoneXR(int edition) {
        if (edition <= guideEdition) return;
        guideEdition = edition;
        runOnUiThread(() -> getSharedPreferences("guide", MODE_PRIVATE).edit().putInt("edition", edition).apply());
    }
    // Read once before the render thread starts. Only completed adjustments
    // cross JNI, and writes stay off the frame loop and project transport.
    private float[] readLayout() {
        SharedPreferences prefs = getSharedPreferences(LAYOUT_PREFS, MODE_PRIVATE);
        float[] values = new float[LAYOUT_KEYS.length];
        try {
            for (int i = 0; i < values.length; ++i)
                values[i] = prefs.getFloat(LAYOUT_KEYS[i], Float.NaN);
            return values;
        } catch (ClassCastException corrupt) {
            return null;
        }
    }

    private float[] layoutXR() { return panelLayout; }
    private void saveLayoutXR(float[] values) {
        if (values.length != LAYOUT_KEYS.length) return;
        panelLayout = values;
        runOnUiThread(() -> {
            SharedPreferences.Editor prefs = getSharedPreferences(LAYOUT_PREFS, MODE_PRIVATE).edit();
            for (int i = 0; i < values.length; ++i)
                prefs.putFloat(LAYOUT_KEYS[i], values[i]);
            prefs.apply();
        });
    }
    private int stateXR() { return lifecycle; }
    private boolean displayXR(long scene, long version) { return sync.canDisplay(scene, version); }
    private byte[] snapshotXR(long version) { return bytes(sync.snapshot(version)); }
    private byte[] sceneXR(long version) { return bytes(sync.scene(version)); }
    private Bitmap imageXR() { return sync.image(); }
    private void interruptPhotoXR() { sync.interruptPhoto(); }
    private boolean commandXR(byte[] command, int fields) {
        return sync.command(new String(command, StandardCharsets.UTF_8), fields);
    }
    private Bitmap labelXR(byte[] data) {
        var preview = sync.preview();
        String panel = new String(data, StandardCharsets.UTF_8);
        return preview == null ? hud.paint(panel) : hud.paint(panel, preview.bitmap(), preview.key());
    }
    private static byte[] bytes(String text) {
        return text == null ? null : text.getBytes(StandardCharsets.UTF_8);
    }
}

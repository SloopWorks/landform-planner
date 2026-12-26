package com.sloopworks.landform;

import android.app.Activity;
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
    private LandformSync sync;
    private volatile int lifecycle;
    private native boolean runXR();

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        sync = new LandformSync(this);
        new Thread(() -> {
            boolean completed = runXR();
            runOnUiThread(() -> {
                if (isDestroyed()) return;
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
        sync.setActive(true);
        lifecycle = 1;
    }

    @Override protected void onPause() {
        lifecycle = 0;
        sync.setActive(false);
        super.onPause();
    }

    @Override protected void onDestroy() {
        lifecycle = -1;
        sync.close();
        super.onDestroy();
    }

    // Keep JNI methods and calls on the render thread. Standard UTF-8 preserves multilingual labels.
    private int stateXR() { return lifecycle; }
    private boolean displayXR(long scene, long version) { return sync.canDisplay(scene, version); }
    private byte[] snapshotXR(long version) { return bytes(sync.snapshot(version)); }
    private byte[] sceneXR(long version) { return bytes(sync.scene(version)); }
    private Bitmap imageXR() { return sync.image(); }
    private void commandXR(byte[] command) { sync.command(new String(command, StandardCharsets.UTF_8)); }
    private Bitmap labelXR(byte[] data) { return hud.paint(new String(data, StandardCharsets.UTF_8)); }
    private static byte[] bytes(String text) {
        return text == null ? null : text.getBytes(StandardCharsets.UTF_8);
    }
}

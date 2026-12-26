package com.sloopworks.landform;

import android.app.Activity;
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
    private volatile int guideEdition;
    private LandformSync sync;
    private volatile int lifecycle;
    private native boolean runXR();

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        guideEdition = getSharedPreferences("guide", MODE_PRIVATE).getInt("edition", 0);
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

    // Keep JNI methods and calls on the render thread. Standard UTF-8 preserves multilingual labels.
    private void listenXR() { voice.listen(); }
    private void cancelVoiceXR() { voice.cancel(); }
    private String voiceXR() { return voice.poll(); }
    private boolean guideSeenXR(int edition) { return guideEdition >= edition; }
    private void guideDoneXR(int edition) {
        if (edition <= guideEdition) return;
        guideEdition = edition;
        runOnUiThread(() -> getSharedPreferences("guide", MODE_PRIVATE).edit().putInt("edition", edition).apply());
    }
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

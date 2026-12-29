package com.sloopworks.landform;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.atomic.AtomicReference;

/** One temporary, user-selected document. No storage permission, path, cache or project state. */
final class SitePicker {
    static final int REQUEST = 514;
    private static final byte[] CANCELLED = {}, UNAVAILABLE = {0}, UNREADABLE = {0, 0};
    private final AtomicReference<byte[]> result = new AtomicReference<>();
    private final Activity activity;
    private boolean choosing;

    SitePicker(Activity activity) {
        this.activity = activity;
    }

    void open() {
        activity.runOnUiThread(() -> {
            if (activity.isDestroyed() || activity.isFinishing()) return;
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*")
                .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                    "application/json", "text/plain", "application/octet-stream"});
            try {
                choosing = true;
                activity.startActivityForResult(intent, REQUEST);
            } catch (RuntimeException unsupported) {
                choosing = false;
                result.set(UNAVAILABLE);
            }
        });
    }

    void selected(int status, Intent data) {
        if (!choosing) return;
        choosing = false;
        if (status != Activity.RESULT_OK || data == null) {
            result.set(CANCELLED);
            return;
        }
        Uri uri = data.getData();
        if (uri == null || !"content".equals(uri.getScheme())) {
            result.set(UNREADABLE);
            return;
        }
        new Thread(() -> {
            try {
                InputStream input = activity.getContentResolver().openInputStream(uri);
                if (input == null) throw new IOException();
                byte[] bytes = LandformApi.read(input, 18_400_020);
                result.set(bytes.length < 3 ? UNREADABLE : bytes);
            } catch (IOException | RuntimeException failure) {
                result.set(UNREADABLE);
            }
        }, "LocalSiteReader").start();
    }

    byte[] poll() {
        return result.getAndSet(null);
    }
}

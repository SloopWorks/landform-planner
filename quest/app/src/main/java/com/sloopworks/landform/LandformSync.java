package com.sloopworks.landform;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/** One writer publishes completed frames. JNI reads never decode images, touch disk or wait on a socket. */
final class LandformSync implements AutoCloseable, LandformRoom.Sink {
    private static final String LOCAL = "demo-annotations-v1";
    private final Context context;
    private final LandformApi api = new LandformApi();
    private final ScheduledThreadPoolExecutor io = new ScheduledThreadPoolExecutor(
        1, runnable -> new Thread(runnable, "LandformSync"));
    private final AtomicInteger queued = new AtomicInteger();
    private volatile boolean closed, active;
    private volatile int epoch, checkedEpoch;
    private volatile long displayFrom;
    private volatile Frame published;
    private LandformRoom room;
    private LandformScene example;
    private SharedPreferences demo;
    // Renderer calls scene, optionally image, then snapshot in each frame. A
    // network completion between those JNI calls cannot mix project versions.
    private Frame rendering;

    private static final class Frame {
        final long version, sceneVersion;
        final String state, scene;
        final Bitmap image;

        Frame(long version, String state, long sceneVersion, String scene, Bitmap image) {
            this.version = version;
            this.state = state;
            this.sceneVersion = sceneVersion;
            this.scene = scene;
            this.image = image;
        }
    }

    LandformSync(Activity activity) {
        context = activity.getApplicationContext();
        io.execute(this::load);
        io.scheduleWithFixedDelay(this::tick, 500, 500, TimeUnit.MILLISECONDS);
    }

    private void load() {
        try {
            byte[] data = LandformApi.read(context.getAssets().open("demo.json"), LandformApi.MAX_SCENE);
            byte[] jpeg = LandformApi.read(context.getAssets().open("demo.jpg"), 2 * 1024 * 1024);
            example = new LandformScene(
                new JSONObject(new String(data, StandardCharsets.UTF_8)), jpeg);
            demo = context.getSharedPreferences("landform", Context.MODE_PRIVATE);
            JSONArray saved;
            try {
                saved = new JSONArray(demo.getString(LOCAL, "[]"));
            } catch (JSONException badPreferences) {
                saved = new JSONArray();
            }
            room = new LandformRoom(api, SystemClock::elapsedRealtime, this, example, saved);
        } catch (IOException | JSONException failure) {
            published = new Frame(1, "{\"version\":1,\"status\":\"Demo unavailable · reinstall Landform\"}",
                    0, null, null);
        }
    }

    @Override public void saveDemo(String data) {
        demo.edit().putString(LOCAL, data).apply();
    }

    @Override public void publish(String state, long version, LandformScene scene, long sceneVersion)
            throws JSONException {
        if (closed) return;
        Frame last = published;
        if (last != null && sceneVersion == last.sceneVersion) {
            published = new Frame(version, state, sceneVersion, last.scene, last.image);
        } else {
            Bitmap image = decode(scene.image);
            if (scene == example) image = DemoAerial.assemble(context.getAssets(), image);
            published = new Frame(version, state, sceneVersion, scene.json(sceneVersion), image);
        }
    }

    private static Bitmap decode(byte[] jpeg) {
        if (jpeg == null) return null;
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, opts);
        if (!"image/jpeg".equals(opts.outMimeType) || opts.outHeight < 1 || opts.outHeight > 1536
            || opts.outWidth < 1 || opts.outWidth > 1536) return null;
        opts.inJustDecodeBounds = false;
        opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
        return BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length, opts);
    }

    String snapshot(long lastVersion) {
        Frame current = rendering;
        rendering = null;
        return current == null || current.version == lastVersion ? null : current.state;
    }

    String scene(long lastSceneVersion) {
        rendering = published;
        return rendering == null || rendering.sceneVersion == lastSceneVersion ? null : rendering.scene;
    }

    Bitmap image() {
        return rendering == null ? null : rendering.image;
    }

    void command(String data) {
        Frame frame = published;
        if (closed || frame == null || data == null || data.length() > 32768) return;
        if (queued.incrementAndGet() > 24) {
            queued.decrementAndGet();
            return;
        }
        long expected = frame.sceneVersion;
        try {
            io.execute(() -> {
                try {
                    if (!closed && room != null) room.command(data, expected);
                } catch (JSONException malformed) {
                    // Room validates commands and data. Never log request or account contents.
                } finally {
                    queued.decrementAndGet();
                }
            });
        } catch (RejectedExecutionException stopped) {
            queued.decrementAndGet();
        }
    }

    void setActive(boolean foreground) {
        int current = ++epoch;
        active = foreground;
        if (!foreground || closed) return;
        io.execute(() -> {
            if (current != epoch || closed) return;
            try {
                if (room != null) room.resume();
                Frame frame = published;
                if (frame == null) return;
                displayFrom = frame.version;
                checkedEpoch = current;
            } catch (JSONException unavailable) {
                // Keep private frames hidden if a replacement cannot be published.
            }
        });
    }

    boolean canDisplay(long sceneVersion, long version) {
        Frame frame = published;
        return active && !closed && checkedEpoch == epoch && version >= displayFrom
            && frame != null && frame.sceneVersion == sceneVersion;
    }

    private void tick() {
        if (!active || checkedEpoch != epoch || closed || room == null) return;
        try {
            room.tick();
        } catch (JSONException malformed) {
            // Keep polling alive if a single state cannot be encoded.
        }
    }

    @Override public void close() {
        closed = true;
        io.shutdownNow();
        api.close();
        published = null;
    }
}

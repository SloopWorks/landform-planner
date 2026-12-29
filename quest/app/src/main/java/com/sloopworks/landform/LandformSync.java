package com.sloopworks.landform;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.SystemClock;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;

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
    private final OkHttpClient sockets = new OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).build();
    private volatile WebSocket socket;
    private final ScheduledThreadPoolExecutor io = new ScheduledThreadPoolExecutor(
        1, runnable -> new Thread(runnable, "LandformSync"));
    private final LandformCommands commands = new LandformCommands(io);
    private final PhotoPreview photo = new PhotoPreview(sockets, io);
    private volatile boolean closed, active;
    private volatile int epoch, checkedEpoch, photoEpoch;
    private int commandPhotoEpoch; // Owned by the room executor.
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
        final String motion;
        final long motionVersion;

        Frame(Frame base, String motion, long motionVersion) {
            version = base.version;
            state = base.state;
            sceneVersion = base.sceneVersion;
            scene = base.scene;
            image = base.image;
            this.motion = motion;
            this.motionVersion = motionVersion;
        }

        Frame(long version, String state, long sceneVersion, String scene, Bitmap image) {
            motion = null;
            motionVersion = 0;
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
        io.scheduleWithFixedDelay(this::tick, 50, 50, TimeUnit.MILLISECONDS);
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

    @Override public void loadPhoto(String key, LandformPhotos.File file, String token,
                                    LandformRoom.PhotoFinished done) {
        synchronized (photo) {
            if (!closed && active && commandPhotoEpoch == photoEpoch) photo.load(key, file, token, done);
        }
    }

    void interruptPhoto() {
        // Revoke immediately even when an HTTP call is occupying the room executor.
        // Commands already in its queue must not restart an old download.
        synchronized (photo) {
            photoEpoch++;
            photo.clear();
        }
        if (closed) return;
        try {
            io.execute(() -> {
                try {
                    if (!closed && room != null) room.interruptPhoto();
                } catch (JSONException ignored) {
                    // The bitmap has already been invalidated.
                }
            });
        } catch (RejectedExecutionException stopped) {
            // Activity closed between the guard and submission.
        }
    }

    @Override public void clearPhoto() { photo.clear(); }

    PhotoPreview.Display preview() { return active && !closed ? photo.display() : null; }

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

    @Override public boolean publishMotion(String delta, long version) {
        Frame last = published;
        if (!closed && last != null) published = new Frame(last, delta, version);
        return true;
    }

    @Override public LandformLive.Socket openLive(String path, String token, LandformLive.Receiver receiver) {
        if (closed || !active) return null;
        final int visit = epoch;
        Request request = new Request.Builder().url(LandformApi.ORIGIN + path)
            .header("Authorization", "Bearer " + token).build();
        // No redirects, no bearer in URLs, no content logging. Fence callbacks both here and in
        // LandformRoom so an old project cannot deliver into another one after pause or a switch.
        WebSocket current = sockets.newWebSocket(request, new WebSocketListener() {
            private final AtomicInteger backlog = new AtomicInteger();

            private void submit(String text, int code) {
                if (closed || !active || visit != epoch) return;
                if (backlog.incrementAndGet() > 64 && text != null) {
                    backlog.decrementAndGet();
                    return; // terminal events still get through
                }
                try {
                    io.execute(() -> {
                        backlog.decrementAndGet();
                        if (closed || !active || visit != epoch) return;
                        try {
                            if (text == null) receiver.ended(code);
                            else receiver.message(text);
                        } catch (JSONException unavailable) {
                            // A subsequent authorized HTTP refresh can recover the display.
                        }
                    });
                } catch (RejectedExecutionException stopped) {
                    backlog.decrementAndGet();
                }
            }

            @Override public void onOpen(WebSocket ws, Response response) {
                if (closed || !active || epoch != visit) ws.cancel();
                else ws.send("{\"type\":\"ping\"}");
            }
            @Override public void onMessage(WebSocket ws, String text) {
                if (text.length() > 16384 || backlog.get() >= 64) ws.cancel();
                else submit(text, 0);
            }
            @Override public void onClosing(WebSocket ws, int code, String reason) {
                ws.close(1000, null);
                submit(null, code);
            }
            @Override public void onFailure(WebSocket ws, Throwable failure, Response response) {
                submit(null, 1006);
            }
        });
        socket = current;
        if (closed || !active || epoch != visit) current.cancel();
        return new LandformLive.Socket() {
            @Override public boolean send(String text) {
                return active && !closed && visit == epoch && current.queueSize() < 16384 && current.send(text);
            }
            @Override public void close() {
                if (socket == current) socket = null;
                current.cancel();
            }
        };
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
        if (current == null) return null;
        if (lastVersion < current.version) return current.state;
        return lastVersion < current.motionVersion ? current.motion : null;
    }

    String scene(long lastSceneVersion) {
        rendering = published;
        return rendering == null || rendering.sceneVersion == lastSceneVersion ? null : rendering.scene;
    }

    Bitmap image() {
        return rendering == null ? null : rendering.image;
    }

    boolean command(String data, int fields) {
        Frame frame = published;
        if (closed || !active || frame == null || data == null || data.length() > 32768) return false;
        long expected = frame.sceneVersion;
        int visit = epoch;
        int preview = photoEpoch;
        boolean accepted = commands.submit(fields, () -> {
            commandPhotoEpoch = preview;
            try {
                if (!closed && active && epoch == visit && room != null) room.command(data, expected);
            } catch (JSONException malformed) {
                // Room validates commands and data. Never log request or account contents.
            }
        });
        if (!accepted) {
            // If user actions alone saturated the queue, fail closed on any live sharing.
            interruptPhoto();
            WebSocket current = socket;
            if (current != null) current.cancel();
        }
        return accepted;
    }

    void setActive(boolean foreground) {
        int current = ++epoch;
        active = foreground;
        if (closed) return;
        if (!foreground) {
            photo.clear();
            WebSocket currentSocket = socket;
            if (currentSocket != null) currentSocket.cancel();
            io.execute(() -> { if (room != null) room.pause(); });
            return;
        }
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
        photo.close();
        io.shutdownNow();
        WebSocket open = socket;
        if (open != null) open.cancel();
        sockets.dispatcher().cancelAll();
        sockets.connectionPool().evictAll();
        sockets.dispatcher().executorService().shutdown();
        api.close();
        published = null;
    }
}

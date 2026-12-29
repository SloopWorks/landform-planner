package com.sloopworks.landform;

import android.graphics.Bitmap;
import android.graphics.ImageDecoder;

import org.json.JSONException;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import okhttp3.Call;
import okhttp3.OkHttpClient;
import okhttp3.Request;

/** One cancellable, memory-only photo. No networking or decoding on the XR or room threads. */
final class PhotoPreview implements AutoCloseable {
    record Display(String key, Bitmap bitmap) {}

    private final ThreadPoolExecutor work = new ThreadPoolExecutor(1, 1, 10, TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(1), job -> new Thread(job, "LandformPhoto"));
    private final OkHttpClient client;
    private final Executor room;
    private Call current;
    private volatile Display display;

    PhotoPreview(OkHttpClient client, Executor room) {
        this.client = client;
        this.room = room;
        work.allowCoreThreadTimeOut(true);
    }

    Display display() { return display; }

    synchronized void clear() {
        display = null;
        if (current != null) current.cancel();
        current = null;
        work.getQueue().clear();
    }

    synchronized void load(String key, LandformPhotos.File file, String token, LandformRoom.PhotoFinished done) {
        clear();
        if (work.isShutdown()) return;
        var request = new Request.Builder().url(LandformApi.ORIGIN + file.path())
            .header("Authorization", "Bearer " + token)
            .header("Accept", file.mime()).header("Accept-Encoding", "identity").build();
        Call call = client.newCall(request);
        call.timeout().timeout(20, TimeUnit.SECONDS);
        current = call;
        work.execute(() -> {
            int status = 0;
            Bitmap bitmap = null;
            try (var response = call.execute()) {
                if (response.code() != 200) status = response.code();
                else if (file.mime().equals(response.header("Content-Type")) &&
                         response.body().contentLength() == file.bytes()) {
                    var source = response.body().source();
                    byte[] bytes = source.readByteArray(file.bytes());
                    if (!call.isCanceled() && source.exhausted()) bitmap = decode(file.mime(), bytes);
                    if (bitmap != null) status = 200;
                }
            } catch (IOException | RuntimeException unavailable) {
                // No sensitive exception text, URL or body is logged.
            }
            // A deadline also cancels the call. Report it as retryable. The identity
            // check on the room executor discards explicit clears and replacements.
            final boolean expired = call.isCanceled();
            final Bitmap image = expired ? null : bitmap;
            final int code = expired ? 0 : status;
            try {
                room.execute(() -> {
                    synchronized (this) {
                        if (call != current) return;
                        if (image != null) display = new Display(key, image);
                    }
                    try {
                        done.complete(code);
                    } catch (JSONException unavailable) {
                        clear();
                    }
                });
            } catch (RejectedExecutionException stopped) {
                // Activity closed during decode.
            }
        });
    }

    static Bitmap decode(String mime, byte[] bytes) throws IOException {
        if (!LandformPhotos.matches(mime, bytes)) return null;
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes)),
            (decoder, info, source) -> {
                int[] size = LandformPhotos.size(info.getSize().getWidth(), info.getSize().getHeight());
                if (size == null || info.isAnimated() || !mime.equals(info.getMimeType()))
                    throw new IllegalArgumentException("Unsupported preview");
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                decoder.setTargetSize(size[0], size[1]);
            });
    }

    @Override public synchronized void close() {
        clear();
        work.shutdownNow();
    }
}

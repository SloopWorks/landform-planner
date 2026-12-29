package com.sloopworks.landform;

import static org.junit.Assert.*;

import java.io.InterruptedIOException;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Response;
import okhttp3.ResponseBody;
import org.junit.Test;

public class PhotoPreviewTest {
    @Test public void interruptedBeforeRoomDeliveryDropsQueuedCompletion() throws Exception {
        var client = new OkHttpClient.Builder().addInterceptor(chain ->
            new Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(403).message("Forbidden").body(ResponseBody.create(new byte[0], null)).build()
        ).build();
        var file = new LandformPhotos.File("p1", "m", 3, "test", "image/jpeg", 100);
        var room = new LinkedBlockingQueue<Runnable>();
        try (var preview = new PhotoPreview(client, room::add)) {
            preview.load("initial", file, "unused", code -> fail("Delivered stale reply"));
            var pending = room.poll(3, TimeUnit.SECONDS);
            assertNotNull(pending);
            preview.clear();
            pending.run();
            assertNull(preview.display());
        }
    }

    @Test public void timedOutCallReportsFailureAndAllowsRetry() throws Exception {
        var attempts = new AtomicInteger();
        var client = new OkHttpClient.Builder().addInterceptor(chain -> {
            if (attempts.getAndIncrement() == 0) {
                // OkHttp also marks the call cancelled when the total deadline expires.
                chain.call().cancel();
                throw new InterruptedIOException("timeout");
            }
            return new Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
                .code(404).message("Changed").body(ResponseBody.create(new byte[0], null)).build();
        }).build();
        var file = new LandformPhotos.File("p1", "m", 3, "test", "image/jpeg", 100);
        var received = new LinkedBlockingQueue<Integer>();
        try (var preview = new PhotoPreview(client, Runnable::run)) {
            preview.load("slow", file, "unused", received::add);
            assertEquals(Integer.valueOf(0), received.poll(3, TimeUnit.SECONDS));
            assertNull(preview.display());
            preview.load("retry", file, "unused", received::add);
            assertEquals(Integer.valueOf(404), received.poll(3, TimeUnit.SECONDS));
        }
    }
}

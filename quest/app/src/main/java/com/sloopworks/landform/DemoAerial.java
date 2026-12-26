package com.sloopworks.landform;

import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;

import java.io.IOException;
import java.io.InputStream;

/** A registered display mosaic for the packaged public study only. Runs on the sync worker. */
final class DemoAerial {
    private static final int WIDTH = 4000, HEIGHT = 2400, TILE = 512;

    private DemoAerial() {}

    static Bitmap assemble(AssetManager assets, Bitmap overview) {
        if (overview == null || overview.getWidth() != 1500 || overview.getHeight() != 900) return overview;
        Bitmap mosaic = Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(mosaic);
        // A missing tile leaves the same acquisition visible at overview quality.
        canvas.drawBitmap(overview, null, new Rect(0, 0, WIDTH, HEIGHT), new Paint(Paint.FILTER_BITMAP_FLAG));
        for (int y = 0; y < HEIGHT; y += TILE) {
            for (int x = 0; x < WIDTH; x += TILE) {
                String name = "aerial/" + (x / TILE) + "-" + (y / TILE) + ".jpg";
                try (InputStream input = assets.open(name)) {
                    Bitmap tile = BitmapFactory.decodeStream(input);
                    if (tile == null) continue;
                    try {
                        int w = Math.min(TILE, WIDTH - x), h = Math.min(TILE, HEIGHT - y);
                        if (tile.getWidth() == w && tile.getHeight() == h)
                            canvas.drawBitmap(tile, null, new Rect(x, y, x + w, y + h), null);
                    } finally {
                        tile.recycle();
                    }
                } catch (IOException missing) {
                    // Keep the overview under this exact rectangle.
                }
            }
        }
        return mosaic;
    }
}

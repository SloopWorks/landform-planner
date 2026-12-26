package com.sloopworks.landform.capture;

import java.nio.ByteBuffer;

/** Copy only valid samples. Plane padding and interleaved U/V storage may differ by device. */
final class Planes {
    private Planes() {}

    enum Advice { DARK, BRIGHT, LOW_DETAIL, REVIEW }

    // Sample the central 75% of the Y plane. These conservative flags are
    // review prompts only. They never suppress a photo or infer depth.
    static Advice advise(byte[] y, int width, int height) {
        int count = 0, dark = 0, bright = 0, edges = 0;
        for (int row = height/8; row < height-height/8; row += 4) {
            for (int col = width/8; col < width-width/8; col += 4) {
                int i = row*width + col;
                int value = y[i] & 255;
                if (value < 36) dark++;
                if (value > 220) bright++;
                int dx = Math.abs((y[i+1] & 255) - (y[i-1] & 255));
                int dy = Math.abs((y[i+width] & 255) - (y[i-width] & 255));
                if (dx + dy > 24) edges++;
                count++;
            }
        }
        if (dark * 4 > count * 3) return Advice.DARK;
        if (bright * 4 > count * 3) return Advice.BRIGHT;
        if (edges * 100 < count) return Advice.LOW_DETAIL;
        return Advice.REVIEW;
    }

    static void copy(ByteBuffer samples, int rowStride, int pixelStride,
                     int width, int height, byte[] dst, int offset, int step) {
        ByteBuffer src = samples.duplicate();
        int origin = src.position();
        for (int row = 0; row < height; row++) {
            int first = origin + row * rowStride;
            if (pixelStride == 1 && step == 1) {
                src.position(first);
                src.get(dst, offset, width);
                offset += width;
            } else {
                for (int x = 0; x < width; x++) {
                    dst[offset] = src.get(first + x * pixelStride);
                    offset += step;
                }
            }
        }
    }
}

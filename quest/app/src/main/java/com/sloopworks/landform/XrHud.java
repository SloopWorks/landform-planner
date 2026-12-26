package com.sloopworks.landform;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Typeface;
import android.text.TextPaint;
import android.text.TextUtils;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Texture atlas for the spatial panel. Android font fallback keeps project names legible. */
final class XrHud {
    private static final int INK = 0xff0b292b, DARK = 0xff071e21, FG = 0xfff5fbf6;
    private static final int MUTED = 0xffacd0cc, GOLD = 0xffffd266, ACQUA = 0xff95efce;
    private static final Typeface BOLD = Typeface.create("sans-serif-medium", Typeface.NORMAL);
    private final TextPaint brush = new TextPaint(Paint.ANTI_ALIAS_FLAG | Paint.SUBPIXEL_TEXT_FLAG);
    private final Canvas pen = new Canvas();
    private Bitmap large, small;
    private int hover;

    private void fill(float x, float y, float w, float h, float r, int color) {
        brush.setColor(color);
        pen.drawRoundRect(x, y, x + w, y + h, r, r, brush);
    }

    private void text(String s, int x, int y, int max, int size, int color, boolean bold) {
        brush.setColor(color);
        brush.setTextSize(size);
        brush.setTypeface(bold ? BOLD : Typeface.DEFAULT);
        String fitted = TextUtils.ellipsize(s.replace('\n',' '), brush, max, TextUtils.TruncateAt.END).toString();
        pen.drawText(fitted, x, y, brush);
    }

    private void button(int key, int x, int y, int width, int height, String label,
                        boolean on, boolean enabled, int dot) {
        boolean hot = key == hover && enabled;
        int bg = hot ? GOLD : !enabled ? DARK : on ? ACQUA : 0xff214345;
        int fg = hot || on ? INK : enabled ? FG : 0xff779693;
        fill(x, y, width, height, 17, bg);
        if (dot != 0) fill(x + 22, y + height / 2f - 12, 24, 24, 10, dot);
        int dx = dot == 0 ? 23 : 63;
        text(label, x + dx, y + height / 2 + 11, width - dx - 15, 32, fg, true);
    }

    Bitmap paint(String json) {
        try {
            JSONObject data = new JSONObject(json);
            if (data.has("avatar")) {
                Bitmap avatar = Bitmap.createBitmap(400, 88, Bitmap.Config.ARGB_8888);
                pen.setBitmap(avatar);
                fill(0, 0, 400, 88, 41, DARK);
                fill(7, 7, 74, 74, 37, data.optInt("color", ACQUA));
                fill(32, 22, 24, 24, 12, INK);
                fill(24, 48, 40, 17, 10, INK);
                text(data.optString("avatar"), 100, 56, 275, 34, FG, true);
                return avatar;
            }
            if (data.has("hint")) {
                if (small == null) small = Bitmap.createBitmap(1152, 130, Bitmap.Config.ARGB_8888);
                small.eraseColor(Color.TRANSPARENT);
                pen.setBitmap(small);
                fill(0, 0, 1152, 130, 32, 0xef0b292b);
                text(data.optString("hint"), 32, 52, 1080, 37, GOLD, true);
                text(data.optString("help"), 32, 101, 1080, 31, FG, false);
                return small;
            }
            if (large == null) large = Bitmap.createBitmap(1152, 704, Bitmap.Config.ARGB_8888);
            large.eraseColor(Color.TRANSPARENT);
            pen.setBitmap(large);
            hover = data.optInt("hover", -1);
            fill(0, 0, 1152, 704, 41, INK);
            text("LANDFORM   /   " + data.optString("mode"), 34, 50, 888, 26, ACQUA, true);
            text(data.optString("title"), 32, 112, 876, 46, FG, true);
            button(30, 936, 35, 184, 78, "Close  ×", false, true, 0);

            String[] tabs = {"View", "Layers", "Edit", "Team"};
            for (int i = 0; i < tabs.length; i++)
                button(10 + i, 32 + 274 * i, 148, 266, 78, tabs[i], data.optInt("tab") == i, true, 0);
            JSONArray cells = data.getJSONArray("cells");
            for (int i = 0; i < cells.length(); i++) {
                JSONObject item = cells.optJSONObject(i);
                if (item == null) continue;
                button(20 + i, 32 + 548 * (i % 2), 251 + 103 * (i / 2), 540, 92,
                    item.optString("text"), item.optBoolean("on"), item.optBoolean("enabled", true),
                    item.optInt("color"));
            }
            boolean pages = data.optBoolean("pages");
            text(data.optString("note"), 32, 604, pages ? 812 : 1088, 34, GOLD, true);
            text(data.optString("sub"), 32, 661, pages ? 812 : 1088, 29, MUTED, false);
            if (pages) {
                button(26, 871, 581, 116, 90, "‹", false, true, 0);
                button(27, 1004, 581, 116, 90, "›", false, true, 0);
            }
            return large;
        } catch (JSONException invalid) {
            throw new IllegalArgumentException("Malformed spatial controls", invalid);
        } finally {
            pen.setBitmap(null);
        }
    }
}

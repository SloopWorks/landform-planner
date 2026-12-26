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

    private JSONObject layout;

    // The OpenXR hit test supplies these same rectangles, including the hand-only dock.
    private void button(int key, String label, boolean on, boolean enabled, int dot) throws JSONException {
        JSONArray rect = layout.getJSONArray(Integer.toString(key));
        int x = rect.getInt(0), y = rect.getInt(1), w = rect.getInt(2), h = rect.getInt(3);
        boolean hot = key == hover && enabled;
        int bg = hot ? GOLD : !enabled ? DARK : on ? ACQUA : 0xff214345;
        int fg = hot || on ? INK : enabled ? FG : 0xff89a6a4;
        fill(x, y, w, h, 17, bg);
        boolean cell = key >= 20 && key <= 25;
        if (dot != 0) {
            fill(x + 18, y + h / 2f - 16, 32, 32, 16, INK);
            fill(x + 22, y + h / 2f - 12, 24, 24, 12, dot);
        }
        int size = key == 26 || key == 27 ? 54 : key < 3 ? 40 : cell ? 32 : 31;
        brush.setTypeface(BOLD);
        brush.setTextSize(size);
        int left = cell ? (dot == 0 ? 23 : 64) : Math.max(8, (int)(w - brush.measureText(label)) / 2);
        int inset = cell ? 16 : 6;
        text(label, x + left, y + h / 2 + size / 3, w - left - inset, size, fg, true);
        if (on && hot) fill(x + w/2f - 18, y+h-11, 36, 5, 2, INK);
    }

    private void paragraph(String value) {
        String rest = value.trim();
        brush.setTypeface(Typeface.DEFAULT);
        brush.setTextSize(31);
        for (int row=0; row<4 && !rest.isEmpty(); row++) {
            int count = brush.breakText(rest, true, 1072, null);
            int record = rest.indexOf('\n');
            if (record >= 0 && record <= count && row < 3) count = record;
            else if (count < rest.length() && row < 3) {
                int space = rest.lastIndexOf(' ', count);
                if (space > 0) count = space;
            } else count = rest.length();
            text(rest.substring(0,count), 38, 330 + row*36, 1072, 31, FG, false);
            rest = rest.substring(count).trim();
        }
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
            layout = data.getJSONObject("layout");
            if (data.has("hint")) {
                if (small == null) small = Bitmap.createBitmap(1408, 144, Bitmap.Config.ARGB_8888);
                small.eraseColor(Color.TRANSPARENT);
                pen.setBitmap(small);
                hover = data.optInt("dock", -1);
                fill(0, 0, 1408, 144, 30, 0xf70b292b);
                boolean aligning = data.optBoolean("aligning");
                button(0, "Menu", false, !aligning, 0);
                button(1, "Home", false, true, 0);
                String mode = data.optString("switch");
                if (!mode.isEmpty()) button(2, mode, false, true, 0);
                int width = mode.isEmpty() ? 980 : 810;
                text(data.optString("hint"), 213, 61, width, 36, GOLD, true);
                text(data.optString("help"), 213, 112, width, 31, FG, false);
                return small;
            }
            if (large == null) large = Bitmap.createBitmap(1152, 704, Bitmap.Config.ARGB_8888);
            large.eraseColor(Color.TRANSPARENT);
            pen.setBitmap(large);
            hover = data.optInt("hover", -1);
            fill(0, 0, 1152, 704, 41, INK);
            String aim = data.optBoolean("headAim") ? "HEAD AIM   /   Pinch index to select"
                    : data.optBoolean("hands") ? data.optString("mode") + "   /   Hold middle pinch for head aim"
                    : "LANDFORM   /   " + data.optString("mode");
            text(aim, 34, 51, 606, 26, ACQUA, true);
            text(data.optString("title"), 32, 107, 606, 41, FG, true);
            button(28, "Guide", data.optInt("tab") == 6, true, 0);
            button(29, "Home", false, true, 0);
            button(30, "Close", false, true, 0);
            JSONArray tabs = data.getJSONArray("tabs");
            for (int i=0; i<tabs.length(); i++)
                button(10+i, tabs.getString(i), data.optInt("tab") == i, true, 0);
            if (!data.optString("headline").isEmpty()) {
                text(data.optString("headline"), 37, 281, 1072, 41, GOLD, true);
                paragraph(data.optString("story"));
            }
            JSONArray cells = data.getJSONArray("cells");
            for (int i=0; i<cells.length(); i++) {
                JSONObject item = cells.optJSONObject(i);
                if (item == null) continue;
                button(20+i, item.optString("text"), item.optBoolean("on"),
                    item.optBoolean("enabled", true), item.optInt("color"));
            }
            boolean pages = data.optBoolean("pages");
            int width = pages ? 806 : 1088;
            text(data.optString("note"), 32, 604, width, 33, GOLD, true);
            text(data.optString("sub"), 32, 653, width, 29, MUTED, false);
            if (pages) {
                int total = Math.max(1,data.optInt("total"));
                float step = width / (float)total;
                fill(32, 672, width, 5, 2, 0xff305655);
                fill(32 + data.optInt("page")*step, 672, step, 5, 2, ACQUA);
                button(26, "‹", false, true, 0);
                button(27, "›", false, true, 0);
            }
            return large;
        } catch (JSONException invalid) {
            throw new IllegalArgumentException("Malformed spatial controls", invalid);
        } finally {
            pen.setBitmap(null);
        }
    }
}

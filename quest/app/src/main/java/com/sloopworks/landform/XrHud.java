package com.sloopworks.landform;

import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.RectF;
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
    private Bitmap large, small, floating;
    private int hover;
    private float aspect;
    private static final int MOVE = 31, SIZE = 32, RESET_LAYOUT = 33, TOGGLE_LEGEND = 34;

    // Counteract non-uniform quad scaling. Fit glyphs on the shorter axis so
    // even a narrow, tall panel keeps the same logical line and button bounds.
    private void font(int size, boolean bold) {
        brush.setTextSize(size * Math.min(1f, aspect));
        brush.setTextScaleX(1f / aspect);
        brush.setTypeface(bold ? BOLD : Typeface.DEFAULT);
    }

    private void fill(float x, float y, float w, float h, float r, int color) {
        brush.setColor(color);
        pen.drawRoundRect(x, y, x + w, y + h, r, r, brush);
    }

    private void text(String s, int x, int y, int max, int size, int color, boolean bold) {
        brush.setColor(color);
        font(size, bold);
        String fitted = TextUtils.ellipsize(s.replace('\n',' '), brush, max, TextUtils.TruncateAt.END).toString();
        pen.drawText(fitted, x, y - (size - brush.getTextSize()) / 3f, brush);
    }

    private JSONObject layout;

    // The OpenXR hit test supplies these same rectangles, including the hand-only dock.
    private void button(int key, String label, boolean on, boolean enabled, int dot) throws JSONException {
        button(key, label, on, enabled, dot, 0);
    }

    private void button(int key, String label, boolean on, boolean enabled, int dot, int accent) throws JSONException {
        JSONArray rect = layout.getJSONArray(Integer.toString(key));
        int x = rect.getInt(0), y = rect.getInt(1), w = rect.getInt(2), h = rect.getInt(3);
        boolean hot = key == hover && enabled;
        int bg = hot ? GOLD : !enabled ? DARK : on ? ACQUA : 0xff214345;
        int fg = hot || on ? INK : enabled ? FG : 0xff89a6a4;
        fill(x, y, w, h, 17, bg);
        boolean cell = key >= 20 && key <= 25;
        if (dot != 0) {
            swatchDot(x + 18, y + h / 2f, dot);
            if (accent != 0) swatchDot(x + 40, y + h / 2f, accent);
        }
        int size = key == 26 || key == 27 ? 54 : key < 3 ? 40 : cell ? 32 : 31;
        font(size, true);
        int left = cell ? (dot == 0 ? 23 : accent == 0 ? 64 : 86)
                : Math.max(8, (int)(w - brush.measureText(label)) / 2);
        int inset = cell ? 16 : 6;
        if (cell && on && dot != 0) {
            text("✓", x + w - 48, y + h / 2 + 11, 38, 32, INK, true);
            inset = 55;
        }
        text(label, x + left, y + h / 2 + size / 3, w - left - inset, size, fg, true);
        if (on && hot) fill(x + w/2f - 18, y+h-11, 36, 5, 2, INK);
    }

    private void swatchDot(float x, float y, int color) {
        fill(x, y - 16, 32, 32, 16, INK);
        fill(x + 4, y - 12, 24, 24, 12, color);
    }

    // The key uses the same four rows as a source paragraph. Keep symbols
    // separate from actions and give dark colors a rim against the panel.
    private void drawLegend(JSONArray rows, int firstY, int step, int labelWidth) throws JSONException {
        for (int i = 0; i < Math.min(4, rows.length()); i++) {
            JSONObject row = rows.getJSONObject(i);
            int y = firstY + step * i;
            String symbol = row.getString("symbol");
            boolean point = symbol.equals("point");
            int width = point ? 24 : 42, height = symbol.equals("line") ? 9 : 24;
            int radius = point ? 12 : 3;
            float x = 60 - width / 2f, top = y - height / 2f;
            fill(x - 2, top - 2, width + 4, height + 4, radius + 2, MUTED);
            fill(x, top, width, height, radius, row.getInt("color"));
            text(row.getString("label"), 100, y + 10, labelWidth, 31, FG, false);
        }
    }

    private Bitmap floatingLegend(JSONObject data, int width, int height) throws JSONException {
        if (floating == null) floating = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        floating.eraseColor(Color.TRANSPARENT);
        pen.setBitmap(floating);
        hover = data.optInt("hover", -1);
        int count = data.getInt("total"), page = data.getInt("page") + 1;
        fill(0, 0, width, height, 30, INK);
        button(MOVE, "Move", false, true, 0);
        button(26, "‹", false, count > 1, 0);
        button(27, "›", false, count > 1, 0);
        button(TOGGLE_LEGEND, "Hide legend", false, true, 0);
        button(SIZE, "Size", false, true, 0);
        text("Legend   " + page + " / " + count, 35, 145, 365, 34, GOLD, true);
        if (hover == MOVE || hover == SIZE)
            text("Hold and drag", 480, 145, 292, 30, ACQUA, false);
        JSONArray rows = data.optJSONArray("legend");
        if (rows == null)
            text("No visible symbols. Open Layers.", 35, 214, width - 70, 31, FG, false);
        else drawLegend(rows, 190, 54, width - 126);
        return floating;
    }

    private void paragraph(String value) {
        String rest = value.trim();
        font(31, false);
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

    private String layoutHint() {
        if (hover == SIZE) return "Hold · Right wider, down taller";
        if (hover == RESET_LAYOUT) return "Restore panel positions and sizes";
        return "Hold and drag · Release to save";
    }

    // Horizontal distance and signed ground elevation come from the saved reach,
    // independent of the display mesh or the tabletop exaggeration.
    private void profile(JSONArray samples, double station) throws JSONException {
        int last = samples.length() - 1;
        double length = samples.getJSONArray(last).getDouble(0);
        double low = Double.POSITIVE_INFINITY, high = Double.NEGATIVE_INFINITY;
        for (int i = 0; i <= last; ++i) {
            double height = samples.getJSONArray(i).getDouble(1);
            low = Math.min(low, height);
            high = Math.max(high, height);
        }
        long start = Math.round(samples.getJSONArray(0).getDouble(1));
        long end = Math.round(samples.getJSONArray(last).getDouble(1));
        text("Start  " + start + " ft", 40, 319, 280, 28, FG, false);
        text("Ground elevation   →   downstream", 338, 319, 500, 28, MUTED, false);
        text("End  " + end + " ft", 873, 319, 238, 28, FG, false);
        fill(37, 331, 1078, 108, 10, DARK);
        float at = (float)(47 + 1058 * station / length);
        fill(at - 2, 333, 4, 104, 2, GOLD);
        brush.setColor(0xff54d9ff);
        brush.setStrokeWidth(5);
        float px = 0, py = 0;
        double middle = .5 * (low + high);
        for (int i = 0; i <= last; ++i) {
            JSONArray sample = samples.getJSONArray(i);
            float x = (float)(47 + 1058 * sample.getDouble(0) / length);
            float y = (float)(385 - 84 * (sample.getDouble(1) - middle) / Math.max(1, high - low));
            if (i > 0) pen.drawLine(px, py, x, y, brush);
            px = x;
            py = y;
        }
        brush.setStrokeWidth(0);
    }

    private float run(JSONObject part, int size, float compression) {
        String style = part.optString("style");
        font(size, style.equals("bold") || style.equals("heading"));
        boolean code = style.equals("code");
        if (code) brush.setTypeface(Typeface.MONOSPACE);
        brush.setTextScaleX(brush.getTextScaleX() * compression);
        brush.setTextSkewX(style.equals("italic") ? -.2f : 0);
        brush.setColor(code || style.equals("heading") ? GOLD : style.equals("bold") ? ACQUA : FG);
        return brush.measureText(part.optString("text"));
    }

    // The native pager supplies at most four rows of plain glyph runs. Keep all of each
    // line visible, including a long word, when previewing a photo beside the note.
    private void markNote(JSONArray rows, boolean compact) throws JSONException {
        int size = compact ? 28 : 31;
        for (int i = 0; i < Math.min(4, rows.length()); ++i) {
            JSONArray row = rows.getJSONArray(i);
            float wide = 0;
            for (int j = 0; j < row.length(); ++j) wide += run(row.getJSONObject(j), size, 1);
            float fit = Math.min(1, (compact ? 526f : 1072f) / Math.max(1, wide));
            float x = 38;
            for (int j = 0; j < row.length(); ++j) {
                JSONObject part = row.getJSONObject(j);
                float advance = run(part, size, fit);
                pen.drawText(part.getString("text"), x, 324 + i * 36, brush);
                x += advance;
            }
        }
        brush.setTextSkewX(0);
    }

    private void photo(Bitmap image, String status) {
        fill(582, 240, 538, 310, 18, DARK);
        if (image == null || !status.equals("ready")) {
            text(status.equals("failed") ? "Photo unavailable" : "Loading photo…",
                 613, 364, 470, 31, MUTED, false);
            return;
        }
        // Counteract the panel's independent width/height adjustment. No crop or stretch.
        float scale = Math.min(522f * aspect / image.getWidth(), 294f / image.getHeight());
        float halfW = image.getWidth() * scale / (2 * aspect), halfH = image.getHeight() * scale / 2;
        brush.setFilterBitmap(true);
        pen.drawBitmap(image, null, new RectF(851 - halfW, 395 - halfH, 851 + halfW, 395 + halfH), brush);
    }

    Bitmap paint(String json) { return paint(json, null, ""); }

    Bitmap paint(String json, Bitmap preview, String key) {
        boolean privatePhoto = false;
        try {
            JSONObject data = new JSONObject(json);
            aspect = (float)data.optDouble("aspect", 1);
            if (data.has("avatar")) {
                Bitmap avatar = Bitmap.createBitmap(400, 88, Bitmap.Config.ARGB_8888);
                pen.setBitmap(avatar);
                fill(0, 0, 400, 88, 41, DARK);
                fill(7, 7, 74, 74, 37, data.optInt("color", ACQUA));
                fill(32, 22, 24, 24, 12, INK);
                fill(24, 48, 40, 17, 10, INK);
                String label = data.optString("avatar");
                int device = label.lastIndexOf(" · ");
                font(34, true);
                if (device > 0 && brush.measureText(label) > 275) {
                    // Preserve the connection suffix, even for a long name mid-sketch.
                    String name = label.substring(0, device);
                    String source = label.substring(device + 3);
                    if (name.startsWith("Preview · ")) {
                        name = name.substring("Preview · ".length());
                        source = "Preview · " + source;
                    }
                    text(name, 100, 38, 275, 32, FG, true);
                    text(source, 100, 71, 275, 27, ACQUA, true);
                } else text(label, 100, 56, 275, 34, FG, true);
                return avatar;
            }
            layout = data.getJSONObject("layout");
            int pixelsWide = data.getInt("width"), pixelsHigh = data.getInt("height");
            if (data.has("floating")) return floatingLegend(data, pixelsWide, pixelsHigh);
            if (data.has("hint")) {
                if (small == null) small = Bitmap.createBitmap(pixelsWide, pixelsHigh, Bitmap.Config.ARGB_8888);
                small.eraseColor(Color.TRANSPARENT);
                pen.setBitmap(small);
                hover = data.optInt("dock", -1);
                fill(0, 0, pixelsWide, pixelsHigh, 30, 0xf70b292b);
                boolean aligning = data.optBoolean("aligning");
                button(0, "Menu", false, !aligning, 0);
                button(1, "Home", false, true, 0);
                String mode = data.optString("switch");
                if (!mode.isEmpty()) button(2, mode, false, true, 0);
                if (!data.optBoolean("site"))
                    button(TOGGLE_LEGEND, "Legend", data.optBoolean("pinned"), !aligning, 0);
                button(MOVE, "Move", false, true, 0);
                button(SIZE, "Size", false, true, 0);
                int width = mode.isEmpty() ? 844 : 718;
                text(data.optString("hint"), 342, 61, width, 35, GOLD, true);
                String help = hover == MOVE || hover == SIZE ? layoutHint() : data.optString("help");
                text(help, 342, 112, width, 30, FG, false);
                return small;
            }
            if (large == null) large = Bitmap.createBitmap(pixelsWide, pixelsHigh, Bitmap.Config.ARGB_8888);
            large.eraseColor(Color.TRANSPARENT);
            pen.setBitmap(large);
            hover = data.optInt("hover", -1);
            fill(0, 0, pixelsWide, pixelsHigh, 41, INK);
            String aim = data.optBoolean("headAim") ? "HEAD AIM   /   Pinch index to select"
                    : data.optBoolean("hands") ? data.optString("mode") + "   /   Hold middle pinch for head aim"
                    : "LANDFORM   /   " + data.optString("mode");
            text(aim, 34, 51, 606, 26, ACQUA, true);
            text(data.optString("title"), 32, 107, 606, 41, FG, true);
            button(28, data.optBoolean("site") ? "Details" : "Guide", data.optInt("tab") == 6, true, 0);
            button(29, "Home", false, true, 0);
            button(30, "Close", false, true, 0);
            JSONArray tabs = data.getJSONArray("tabs");
            for (int i=0; i<tabs.length(); i++)
                button(10+i, tabs.getString(i), data.optInt("tab") == i, true, 0);
            privatePhoto = data.has("photoKey");
            if (data.has("markSource")) {
                text(data.getString("markSource"), 37, 277, privatePhoto ? 530 : 1072, 32, GOLD, true);
                if (data.has("noteLines")) markNote(data.getJSONArray("noteLines"), privatePhoto);
                else text("Uploaded photo", 38, 328, 520, 30, MUTED, false);
                if (privatePhoto)
                    photo(data.getString("photoKey").equals(key) ? preview : null, data.getString("photoStatus"));
            } else if (!data.optString("headline").isEmpty()) {
                text(data.optString("headline"), 37, 281, 1072, 41, GOLD, true);
                JSONArray legend = data.optJSONArray("legend");
                if (data.has("profile")) profile(data.getJSONArray("profile"), data.getDouble("station"));
                else if (legend == null) paragraph(data.optString("story"));
                else drawLegend(legend, 320, 36, 1010);
            }
            JSONArray cells = data.getJSONArray("cells");
            for (int i=0; i<cells.length(); i++) {
                JSONObject item = cells.optJSONObject(i);
                if (item == null) continue;
                button(20+i, item.optString("text"), item.optBoolean("on"),
                    item.optBoolean("enabled", true), item.optInt("color"), item.optInt("accent"));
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
            button(MOVE, "Move", false, true, 0);
            if (data.has("pinned"))
                button(TOGGLE_LEGEND, data.getBoolean("pinned") ? "Unpin legend" : "Pin legend",
                        data.getBoolean("pinned"), true, 0);
            else text(layoutHint(), 224, 750, 456, 28, MUTED, false);
            button(RESET_LAYOUT, "Reset layout", false, true, 0);
            button(SIZE, "Size", false, true, 0);
            return large;
        } catch (JSONException invalid) {
            throw new IllegalArgumentException("Malformed spatial controls", invalid);
        } finally {
            pen.setBitmap(null);
            // No private photo pixels in the reusable panel backing store.
            if (privatePhoto) large = null;
        }
    }
}

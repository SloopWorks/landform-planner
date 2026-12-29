package com.sloopworks.landform;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.Base64;
import java.util.HashSet;
import java.util.Set;

/** Validate the v1 scene before exposing it to the C++ renderer. Units are east/south/elevation feet. */
final class LandformScene {
    private static final String JPEG = "data:image/jpeg;base64,";
    private final JSONObject data;
    final byte[] image;
    final double width, height;

    LandformScene(JSONObject scene, byte[] bundledJpeg) throws JSONException {
        data = scene;
        require(scene.getInt("schemaVersion") == 1);
        require(scene.opt("width") instanceof Number && scene.opt("height") instanceof Number);
        require(scene.opt("cols") instanceof Number && scene.opt("rows") instanceof Number);
        require(!scene.has("fieldEligible") || scene.opt("fieldEligible") instanceof Boolean);
        require(!scene.has("proposedGrade") || scene.opt("proposedGrade") instanceof Boolean);
        require(!scene.has("terrainNote") || scene.opt("terrainNote") instanceof String);
        boolean fieldEligible = Boolean.TRUE.equals(scene.opt("fieldEligible"));
        require(!fieldEligible || !Boolean.TRUE.equals(scene.opt("proposedGrade")));
        scene.put("fieldEligible", fieldEligible);
        width = scene.getDouble("width");
        height = scene.getDouble("height");
        require(width > 0 && width <= 500000 && height > 0 && height <= 500000);
        int cols = scene.getInt("cols"), rows = scene.getInt("rows");
        require(cols >= 2 && cols <= 253 && rows >= 2 && rows <= 253);
        JSONArray z = scene.getJSONArray("elevations");
        require(z.length() == rows * cols);
        boolean drawable = false;
        for (int i = 0; i < z.length(); i++) {
            if (!z.isNull(i)) {
                // Match the two-triangle DEM cell rule. Isolated samples cannot be rendered.
                if (i > cols && i % cols > 0 && !z.isNull(i - 1)
                    && !z.isNull(i - cols) && !z.isNull(i - cols - 1)) drawable = true;
                require(number(z, i) && Math.abs(z.getDouble(i)) <= 50000);
            }
        }
        require(drawable);
        if (scene.has("cover")) validateCover(scene.getJSONObject("cover"));
        JSONArray outline = scene.getJSONArray("boundary");
        require(outline.length() >= 3 && outline.length() <= 2048);
        for (int i = 0; i < outline.length(); i++) require(validPoint(outline.getJSONArray(i), 2));

        Set<String> visible = new HashSet<>(), present = new HashSet<>();
        JSONArray defaults = scene.getJSONArray("defaultLayers");
        require(defaults.length() <= 64);
        for (int i = 0; i < defaults.length(); i++) visible.add(defaults.getString(i));

        JSONArray layers = scene.getJSONArray("layers");
        require(layers.length() <= 64);
        int segments = 0, markers = 0;
        for (int i = 0; i < layers.length(); i++) {
            JSONObject layer = layers.getJSONObject(i);
            require(layer.opt("id") instanceof String);
            String id = layer.getString("id");
            require(!id.isEmpty() && present.add(id));
            require(layer.opt("title") instanceof String && layer.opt("color") instanceof String);
            layer.put("visible", visible.contains(id));
            JSONArray paths = layer.getJSONArray("paths");
            for (int j = 0; j < paths.length(); j++) {
                JSONObject path = paths.getJSONObject(j);
                require(!path.has("label") || path.opt("label") instanceof String);
                JSONArray line = path.getJSONArray("points");
                segments += line.length() - 1;
                require(line.length() >= 2 && segments <= 30000);
                for (int k = 0; k < line.length(); k++) require(validPoint(line.getJSONArray(k), 3));
            }
            JSONArray pins = layer.getJSONArray("pins");
            markers += pins.length();
            require(markers <= 300);
            for (int j = 0; j < pins.length(); j++) {
                JSONObject pin = pins.getJSONObject(j);
                require(pin.opt("label") instanceof String && validPoint(pin.getJSONArray("point"), 3));
            }
        }

        require(present.containsAll(visible));
        scene.put("title", scene.getString("name"));
        JSONArray flags = scene.optJSONArray("flags");
        if (fieldEligible && flags != null && flags.length() == 2) {
            JSONArray a = flags.getJSONArray(0), b = flags.getJSONArray(1);
            require(validPoint(a, 3) && validPoint(b, 3));
            scene.put("flags", new JSONObject().put("a", a).put("b", b));
        } else {
            scene.remove("flags");
        }

        Object src = scene.remove("image");
        if (src instanceof String) {
            String url = (String) src;
            require(url.length() <= 2400000 && url.startsWith(JPEG + "/9j/"));
            try {
                image = Base64.getDecoder().decode(url.substring(JPEG.length()));
            } catch (IllegalArgumentException ex) {
                throw new JSONException("Invalid aerial data");
            }
        } else {
            image = bundledJpeg;
        }
    }

    // Keep geometry and allocation budgets in sync with shared/schema.ts.
    // Malformed face indices must never reach the asynchronous native mesh builder.
    private void validateCover(JSONObject cover) throws JSONException {
        String source = cover.getString("source");
        JSONArray crowns = cover.getJSONArray("crowns");
        require(crowns.length() <= 4096 && (crowns.length() == 0 ? source.equals("none")
                : source.equals("lidar") || source.equals("mapped")));
        for (int i = 0; i < crowns.length(); ++i) {
            JSONArray c = crowns.getJSONArray(i);
            require(c.length() == 6);
            for (int k = 0; k < 6; ++k) require(number(c, k));
            require(inside(c) && c.getDouble(2) > 0 && c.getDouble(2) <= 500
                    && c.getDouble(3) > 0 && c.getDouble(3) <= 32
                    && c.getDouble(4) >= 0 && c.getDouble(4) <= 6.284
                    && c.getDouble(5) >= .5 && c.getDouble(5) <= 1.5);
        }
        int nodes = 0;
        JSONArray blocks = cover.getJSONArray("buildings");
        require(blocks.length() <= 512);
        for (int i = 0; i < blocks.length(); ++i) {
            JSONObject b = blocks.getJSONObject(i);
            require(b.opt("estimated") instanceof Boolean && b.opt("height") instanceof Number
                    && b.getDouble("height") > 0 && b.getDouble("height") <= 4000);
            JSONArray points = b.getJSONArray("points"), ends = b.getJSONArray("ends");
            JSONArray faces = b.getJSONArray("faces");
            int count = points.length();
            nodes += count;
            require(count >= 3 && count <= 1024 && nodes <= 4096 && ends.length() <= 256);
            for (int k = 0; k < count; ++k) require(validPoint(points.getJSONArray(k), 2));
            int last = 0;
            for (int k = 0; k < ends.length(); ++k) {
                int end = ends.getInt(k);
                require(number(ends, k) && ends.getDouble(k) == end && end <= count && end >= last + 3);
                last = end;
            }
            require(last == count && faces.length() >= 3 && faces.length() % 3 == 0
                    && faces.length() <= 3 * (count + 2 * ends.length() - 4));
            for (int k = 0; k < faces.length(); ++k) {
                int index = faces.getInt(k);
                require(number(faces, k) && faces.getDouble(k) == index && index >= 0 && index < count);
            }
        }
    }

    private static void require(boolean ok) throws JSONException {
        if (!ok) throw new JSONException("Unsupported terrain or layer data");
    }

    private static boolean number(JSONArray point, int i) {
        return point.opt(i) instanceof Number && Double.isFinite(point.optDouble(i));
    }

    boolean validPoint(JSONArray point, int dimensions) {
        if (point == null || point.length() != dimensions) return false;
        for (int i = 0; i < dimensions; i++) if (!number(point, i)) return false;
        if (dimensions == 3 && Math.abs(point.optDouble(2)) > 50000) return false;
        return inside(point);
    }

    private boolean inside(JSONArray point) {
        // Millifeet of tolerance for decimal export and projection roundoff at the southeast edge.
        return point.optDouble(0) >= -0.001 && point.optDouble(0) <= width + 0.001
            && point.optDouble(1) >= -0.001 && point.optDouble(1) <= height + 0.001;
    }

    String json(long version) throws JSONException {
        return data.put("sceneVersion", version).toString();
    }
}

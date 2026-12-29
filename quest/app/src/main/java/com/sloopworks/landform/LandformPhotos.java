package com.sloopworks.landform;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** Private upload references stay in the authenticated client. The renderer sees just
 * attachment kinds, an eligible count and the status of its current local request. */
final class LandformPhotos {
    private static final int MAX_BYTES = 24 * 1024 * 1024;
    private static final int MAX_SIDE = 640;
    private final Map<String, List<File>> uploads = new HashMap<>();

    record File(String project, String mark, long version, String fileId, String mime, int bytes) {
        String path() { return "/api/v1/projects/" + project + "/media/" + fileId; }
    }

    void extract(String project, JSONObject mark) throws JSONException {
        JSONArray media = mark.optJSONArray("media");
        mark.remove("media");
        mark.remove("photos");
        if (media == null) return;
        String id = mark.getString("id");
        long version = mark.optLong("version", 0);
        var list = new ArrayList<File>();
        JSONArray kinds = new JSONArray();
        for (int i = 0; i < media.length(); ++i) {
            var item = media.getJSONObject(i);
            String kind = item.getString("kind");
            kinds.put(kind);
            if (!kind.equals("image") || item.has("url") || version < 1 || list.size() == 3) continue;
            String file = item.optString("fileId");
            String type = item.optString("mime");
            long bytes = item.optLong("bytes");
            if (bytes <= 0 || bytes > MAX_BYTES || !file.matches("[a-fA-F0-9-]{36}")) continue;
            if (!type.equals("image/jpeg") && !type.equals("image/png") && !type.equals("image/webp")) continue;
            list.add(new File(project, id, version, file, type, (int) bytes));
        }
        mark.put("attachments", kinds);
        if (!list.isEmpty()) {
            uploads.put(id, list);
            mark.put("photos", list.size());
        }
    }

    File resolve(String mark, long version, int index) {
        var list = uploads.get(mark);
        if (list == null || index < 0 || index >= list.size()) return null;
        var file = list.get(index);
        return version == file.version() ? file : null;
    }

    void remove(String mark) { uploads.remove(mark); }

    // Keep signatures and transfer limits aligned with shared/mark-media.ts.
    static boolean matches(String type, byte[] bytes) {
        var header = new String(bytes, 0, Math.min(16, bytes.length), StandardCharsets.ISO_8859_1);
        return switch (type) {
            case "image/jpeg" -> header.startsWith("\u00ff\u00d8\u00ff");
            case "image/png" -> header.startsWith("\u0089PNG\r\n\u001a\n\0\0\0\rIHDR");
            case "image/webp" -> header.startsWith("RIFF") && header.length() >= 16
                && header.startsWith("WEBPVP8", 8) && " LX".indexOf(header.charAt(15)) >= 0;
            default -> false;
        };
    }

    static int[] size(int width, int height) {
        if (width <= 0 || height <= 0 || Math.max(width, height) > 16384 ||
            (long) width * height > 60_000_000L) return null;
        float scale = Math.min(1f, (float) MAX_SIDE / Math.max(width, height));
        return new int[]{Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))};
    }
}

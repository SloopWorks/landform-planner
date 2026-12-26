package com.sloopworks.landform;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import javax.net.ssl.HttpsURLConnection;

/** A fixed HTTPS origin keeps pairing secrets and bearer tokens out of URLs, logs and redirects. */
final class LandformApi implements LandformRoom.Gateway {
    static final String ORIGIN = "https://landform-planner-explorer.patjackson52.workers.dev";
    static final int MAX_SCENE = 6 * 1024 * 1024;
    // 100 annotations, each with up to 256 three-dimensional points, plus peer names and cursors.
    private static final int MAX_ROOM = 3 * 1024 * 1024;

    static final class HttpError extends IOException {
        final int status;

        HttpError(int status) {
            super("HTTP " + status);
            this.status = status;
        }
    }

    // The network thread can be blocked in connect/read when the activity is dismissed.
    private volatile HttpsURLConnection current;
    private volatile boolean closed;

    void close() {
        closed = true;
        HttpsURLConnection connection = current;
        if (connection != null) connection.disconnect();
    }

    static byte[] read(InputStream source, int limit) throws IOException {
        try (InputStream input = source; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[16 * 1024];
            for (int n; (n = input.read(chunk)) >= 0;) {
                if (n > limit - bytes.size()) throw new IOException("Payload limit exceeded");
                bytes.write(chunk, 0, n);
            }
            return bytes.toByteArray();
        }
    }

    @Override public JSONObject send(String method, String path, String token, JSONObject body)
            throws IOException, JSONException {
        HttpsURLConnection conn = (HttpsURLConnection) new URL(ORIGIN + "/api/v1" + path).openConnection();
        current = conn;
        try {
            if (closed) throw new IOException("Session closed");
            conn.setUseCaches(false);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(path.endsWith("/scene") ? 15000 : 8000);
            conn.setRequestMethod(method);
            conn.setRequestProperty("Accept", "application/json");
            if (!token.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + token);
            if (body != null) {
                byte[] data = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(data.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(data);
                }
            }
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) throw new HttpError(status);
            if (status == 204) return new JSONObject();
            int limit = path.endsWith("/scene") ? MAX_SCENE : MAX_ROOM;
            byte[] response = read(conn.getInputStream(), limit);
            return new JSONObject(new String(response, StandardCharsets.UTF_8));
        } finally {
            current = null;
            conn.disconnect();
        }
    }
}

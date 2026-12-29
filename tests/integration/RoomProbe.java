package com.sloopworks.landform;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.json.JSONArray;
import org.json.JSONObject;

/** JSON lines on private pipes. Only the test harness supplies transport and time. */
public final class RoomProbe implements LandformRoom.Gateway, LandformRoom.Sink {
    private final BufferedReader input = new BufferedReader(
        new InputStreamReader(System.in, StandardCharsets.UTF_8));
    private long now, sceneVersion;
    private JSONObject state;
    private LandformLive.Receiver receive;
    private boolean live;
    private int connection;

    @Override public LandformLive.Socket openLive(String path, String token, LandformLive.Receiver sink) {
        if (!live) return null;
        int id = ++connection;
        receive = sink;
        System.out.println(new JSONObject().put("open", id).put("path", path).put("token", token));
        return new LandformLive.Socket() {
            @Override public boolean send(String text) {
                System.out.println(new JSONObject().put("send", id).put("text", text));
                return true;
            }
            @Override public void close() {
                System.out.println(new JSONObject().put("close", id));
            }
        };
    }

    @Override public JSONObject send(String method, String path, String token, JSONObject body)
            throws IOException {
        System.out.println(new JSONObject().put("method", method).put("path", path)
            .put("token", token).put("body", body));
        JSONObject reply = new JSONObject(input.readLine());
        int status = reply.getInt("status");
        if (status >= 400) throw new LandformApi.HttpError(status);
        return reply.getJSONObject("body");
    }

    @Override public void saveDemo(String pins) {
        throw new AssertionError("A shared edit was routed to the offline demo");
    }

    @Override public void publish(String value, long version, LandformScene scene, long current) {
        sceneVersion = current;
        state = new JSONObject(value).put("aerialBytes", scene.image == null ? 0 : scene.image.length);
    }

    private void run(Path demoPath) throws IOException {
        LandformScene demo = new LandformScene(new JSONObject(Files.readString(demoPath)), null);
        LandformRoom room = new LandformRoom(this, () -> now, this, demo, new JSONArray());
        String line;
        while ((line = input.readLine()) != null) {
            JSONObject command = new JSONObject(line);
            if (command.has("connection")) {
                if (command.getInt("connection") == connection && receive != null) {
                    if (command.has("end")) receive.ended(command.getInt("end"));
                    else receive.message(command.getString("text"));
                }
            } else if (command.has("advance")) {
                now += command.getLong("advance");
                room.tick();
            } else {
                room.command(line, sceneVersion);
            }
            System.out.println(new JSONObject().put("state", state));
        }
    }

    public static void main(String[] args) throws IOException {
        RoomProbe probe = new RoomProbe();
        probe.live = args.length == 2 && args[1].equals("--live");
        probe.run(Path.of(args[0]));
    }
}

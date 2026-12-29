package com.sloopworks.landform;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;

/** A single ephemeral connection. Only the sync executor reads or mutates this state. */
final class LandformLive {
    interface Socket {
        boolean send(String text);
        void close();
    }

    interface Receiver {
        void message(String text) throws JSONException;
        void ended(int code) throws JSONException;
    }

    // Same-profile connections can share an account color. Use distinct local accents
    // for collisions, while keeping the authenticated name and device class.
    private static final String[] ALTERNATES = {"#5ce7ff", "#ff71bb", "#ffd15a", "#a7ef82",
        "#c4a6ff", "#ff907a", "#64f1b8", "#82abff", "#eda9d0", "#e0fc72", "#e7c7a1"};
    private final LandformScene scene;
    private final String account;
    private final Map<String, JSONObject> peers = new LinkedHashMap<>();
    private final Map<String, Long> previews = new LinkedHashMap<>();
    private String self = "", presenter = "", epoch = "";
    private JSONObject view, pending = new JSONObject();
    private long roster, nextMotion, ping, deadline;
    Socket socket;

    LandformLive(LandformScene scene, String account, long now) {
        this.scene = scene;
        this.account = account;
        deadline = now + 8000;
        ping = now + 10000;
    }

    boolean joined() { return !self.isEmpty(); }
    boolean current(String id) { return self.equals(id); }

    JSONObject state() throws JSONException {
        var lead = peers.get(presenter);
        return new JSONObject().put("self", self).put("presenter", presenter).put("epoch", epoch)
            .put("name", lead != null ? lead.getString("name") : "").put("roster", roster).put("view", view);
    }

    JSONArray people() {
        JSONArray result = new JSONArray();
        for (var peer : peers.values()) result.put(peer);
        return result;
    }

    private static void check(boolean valid) throws JSONException {
        if (!valid) throw new JSONException("Invalid live message");
    }

    private static double bounded(JSONObject object, String key, double min, double max) throws JSONException {
        double n = object.getDouble(key);
        check(object.opt(key) instanceof Number && n >= min && n <= max);
        return n;
    }

    // The only view fields crossing the bridge are survey focus, relative camera heading,
    // scale, exaggeration and visibility. A head/eye transform is never a view.
    private JSONObject checkedView(JSONObject src) throws JSONException {
        JSONArray hidden = src.getJSONArray("hidden");
        check(hidden.length() <= 25);
        for (int i = 0; i < hidden.length(); ++i)
            check(hidden.opt(i) instanceof String && hidden.getString(i).length() <= 128);
        // The float mesh can round a survey width up a few hundredths of a foot.
        return new JSONObject().put("x", Math.min(scene.width, bounded(src, "x", 0, scene.width + .05)))
            .put("y", Math.min(scene.height, bounded(src, "y", 0, scene.height + .05))).put("yaw", bounded(src, "yaw", -180, 180))
            .put("zoom", bounded(src, "zoom", .25, 8)).put("relief", bounded(src, "relief", .5, 5))
            .put("hidden", hidden);
    }

    private JSONArray checkedSketch(JSONArray points) throws JSONException {
        check(points.length() <= 32 && points.length() > 0);
        for (int i = 0; i < points.length(); ++i) check(scene.validPoint(points.optJSONArray(i), 3));
        return points;
    }

    private void roster(JSONObject msg) throws JSONException {
        String winner = msg.isNull("presenter") ? "" : msg.getString("presenter");
        String round = msg.isNull("epoch") ? "" : msg.getString("epoch");
        String me = msg.getString("self");
        check(!me.isEmpty() && (!joined() || me.equals(self)));
        boolean here = false;
        JSONArray list = msg.getJSONArray("peers");
        check(list.length() <= 12);
        Map<String, JSONObject> next = new LinkedHashMap<>();
        var counts = new HashMap<String, Integer>();
        var colors = new HashSet<String>();
        for (int i = 0; i < list.length(); ++i) {
            var p = list.getJSONObject(i);
            String id = p.getString("id");
            if (id.equals(me)) {
                check(account.equals(p.getString("user")));
                here = true;
                continue;
            }
            String name = account.equals(p.getString("user")) ? "You" : p.getString("name");
            String device = p.getString("device").equals("quest") ? "Quest" : "Web";
            var peer = peers.getOrDefault(id, new JSONObject());
            String label = name + " · " + device;
            int count = counts.merge(label, 1, Integer::sum);
            if (count > 1) label += " " + count;
            String color = p.getString("color").toLowerCase(java.util.Locale.ROOT);
            for (String alternate : ALTERNATES) {
                if (!colors.contains(color)) break;
                color = alternate;
            }
            colors.add(color);
            next.put(id, peer.put("name", label).put("color", color));
        }
        check(here && (winner.isEmpty() || winner.equals(me) || next.containsKey(winner)));
        if (!epoch.equals(round) || !presenter.equals(winner)) {
            view = null;
            pending.remove("view");
        }
        self = me;
        epoch = round;
        presenter = winner;
        peers.clear();
        peers.putAll(next);
        previews.keySet().retainAll(next.keySet());
        roster++;
    }

    boolean receive(JSONObject msg, long now) throws JSONException {
        deadline = now + 25000;
        String type = msg.getString("type");
        if (type.equals("roster")) {
            roster(msg);
            return true;
        }
        if (!type.equals("motion")) return false;
        String from = msg.getString("id");
        var peer = peers.get(from);
        if (peer == null) return false;
        if (msg.has("view") && presenter.equals(from)) view = checkedView(msg.getJSONObject("view"));
        if (msg.has("point")) {
            if (msg.isNull("point")) peer.remove("point");
            else {
                check(scene.validPoint(msg.optJSONArray("point"), 3));
                peer.put("point", msg.getJSONArray("point"));
            }
        }
        if (msg.has("sketch")) {
            if (msg.isNull("sketch")) {
                peer.remove("sketch");
                previews.remove(from);
            } else {
                peer.put("sketch", checkedSketch(msg.getJSONArray("sketch")));
                previews.put(from, now + 5000);
            }
        }
        return true;
    }

    boolean expirePreviews(long now) {
        if (previews.isEmpty()) return false;
        return previews.entrySet().removeIf(entry -> {
            if (entry.getValue() > now) return false;
            peers.get(entry.getKey()).remove("sketch");
            return true;
        });
    }

    boolean send(JSONObject cmd, boolean editor, long now) throws JSONException {
        if (!joined() || !self.equals(cmd.optString("self"))) return true;
        String type = cmd.getString("type");
        if (type.equals("stop")) {
            if (!self.equals(presenter) || !epoch.equals(cmd.optString("epoch"))) return true;
            pending.remove("view");
        }
        if (type.equals("present") || type.equals("stop"))
            return socket.send(new JSONObject().put("type", type).toString());
        if (!type.equals("motion")) return true;
        if (self.equals(presenter) && cmd.has("view") && epoch.equals(cmd.optString("epoch")))
            pending.put("view", checkedView(cmd.getJSONObject("view")));
        if (editor && cmd.has("sketch"))
            pending.put("sketch", cmd.isNull("sketch") ? JSONObject.NULL : checkedSketch(cmd.getJSONArray("sketch")));
        return flush(now);
    }

    boolean cursor(JSONArray point, long now) throws JSONException {
        pending.put("point", point == null ? JSONObject.NULL : point);
        return flush(now);
    }

    boolean flush(long now) throws JSONException {
        if (now >= deadline) return false;
        if (!joined()) return true;
        if (now >= ping) {
            ping = now + 10000;
            if (!socket.send("{\"type\":\"ping\"}")) return false;
        }
        if (pending.length() > 0 && now >= nextMotion) {
            nextMotion = now + 50;
            String text = pending.put("type", "motion").toString();
            pending = new JSONObject();
            return socket.send(text);
        }
        return true;
    }
}

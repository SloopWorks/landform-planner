package com.sloopworks.landform;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.UUID;
import java.util.function.LongSupplier;

/**
 * Account, pairing and collaboration state. All methods run on a single worker.
 * The headset retains only its bundled demo edits across launches.
 */
final class LandformRoom {
    interface Gateway {
        JSONObject send(String method, String path, String token, JSONObject body)
            throws IOException, JSONException;
    }

    interface PhotoFinished {
        void complete(int status) throws JSONException;
    }

    interface Sink {
        void publish(String state, long version, LandformScene scene, long sceneVersion)
            throws JSONException;
        void saveDemo(String pins);
        default void loadPhoto(String key, LandformPhotos.File file, String token, PhotoFinished done)
                throws JSONException { done.complete(503); }
        default void clearPhoto() {}
        default LandformLive.Socket openLive(String path, String bearer, LandformLive.Receiver sink) {
            return null; // offline transports and HTTP-only compatibility probe
        }
        default boolean publishMotion(String delta, long version) { return false; }
    }

    private static final long POLL_MS = 4000L, HEARTBEAT_MS = 12000L;
    private final Gateway api;
    private final LongSupplier time;
    private final Sink sink;
    private final LandformScene demo;
    private final JSONArray localPins;
    private LandformScene scene;
    private long version, sceneVersion = 1, projectSession;
    private String token = "", user = "", account = "", projectId = "", role = "demo";
    private String deviceCode = "", pairCode = "", pairURL = "", status = "";
    private long tokenExpiry, pairExpiry, pairInterval, nextPoll, nextHeartbeat, nextCursor, revision;
    private JSONArray projects = new JSONArray(), people = new JSONArray(), pins, cursor;
    private JSONArray layers = new JSONArray();
    private String roomVersion = "";
    private int failures;
    private LandformLive live;
    private long nextConnect;
    private int reconnects;
    private boolean suspended;
    private LandformPhotos photos = new LandformPhotos();
    private LandformPhotos.File selected;
    private int photoIndex;
    private String photoKey = "", photoStatus = "";
    private long photoGeneration, photoVisit;
    private String closedPhoto = "";

    LandformRoom(Gateway gateway, LongSupplier clock, Sink sink, LandformScene demo, JSONArray saved)
            throws JSONException {
        this.api = gateway;
        this.time = clock;
        this.sink = sink;
        this.demo = this.scene = demo;
        this.localPins = this.pins = saved;
        status = "Demo · changes saved on this headset";
        publish();
    }

    private void publish() throws JSONException {
        JSONObject state = new JSONObject()
            .put("version", ++version).put("sceneVersion", sceneVersion).put("projectSession", projectSession)
            .put("status", status).put("user", user).put("connected", !token.isEmpty())
            .put("pairCode", pairCode).put("pairURL", pairURL)
            .put("role", role).put("projectId", projectId).put("projects", projects)
            .put("pins", pins).put("layers", layers).put("photoVisit", photoVisit);
        // Only the newest full frame reaches the renderer. Retain a terminal key
        // even when the intermediate loading and cancellation frames are skipped.
        if (!closedPhoto.isEmpty()) state.put("closedPhoto", closedPhoto);
        if (selected != null)
            state.put("photo", new JSONObject().put("key", photoKey).put("status", photoStatus));
        putPresence(state);
        sink.publish(state.toString(), version, scene, sceneVersion);
    }

    private boolean realtime() { return live != null && live.joined(); }

    private void putPresence(JSONObject state) throws JSONException {
        if (realtime()) state.put("people", live.people()).put("live", live.state());
        else state.put("people", people).put("connecting", live != null);
    }

    // Skip re-encoding and re-parsing a potentially large catalog of durable annotations
    // on every pointer event. A transport without delta support receives a full frame.
    private void motion() throws JSONException {
        JSONObject delta = new JSONObject().put("version", version + 1).put("sceneVersion", sceneVersion);
        putPresence(delta);
        if (sink.publishMotion(delta.toString(), version + 1)) version++;
        else publish();
    }

    void pause() {
        suspended = true;
        disconnect();
    }

    private void clearPhoto() {
        photoGeneration++;
        if (selected != null) {
            closedPhoto = photoKey;
            sink.clearPhoto();
        }
        selected = null;
        photoKey = photoStatus = "";
    }

    void interruptPhoto() throws JSONException {
        if (selected == null) return;
        clearPhoto();
        publish();
    }

    private void photo(JSONObject command, long expectedSceneVersion) throws JSONException {
        String key = command.optString("key");
        if (!key.matches("[A-Za-z0-9-]{1,64}")) return;
        if (suspended || sceneVersion != expectedSceneVersion ||
                command.optLong("photoVisit", -1) != photoVisit ||
                command.optLong("sceneVersion") != sceneVersion || projectId.isEmpty() ||
                !projectId.equals(command.optString("projectId")) || !role.equals(command.optString("role"))) {
            closedPhoto = key;
            return;
        }
        clearPhoto();
        int index = command.optInt("index", -1);
        var file = photos.resolve(command.optString("id"), command.optLong("version"), index);
        if (file == null || !projectId.equals(file.project())) {
            closedPhoto = key;
            return;
        }
        long request = photoGeneration;
        selected = file;
        photoIndex = index;
        photoKey = key;
        photoStatus = "loading";
        sink.loadPhoto(key, file, token, code -> {
            if (suspended || request != photoGeneration) return;
            if (hasExpired()) { publish(); return; }
            if (code == 401 || code == 403) handleError(new LandformApi.HttpError(code), false);
            else {
                // The user may have lost membership or the mark may have changed during
                // download. Confirm current authority again before exposing the result.
                if (code == 200 || code == 404) {
                    try {
                        var fresh = room(projectId, false, "");
                        if (fresh.getLong("revision") != revision) {
                            disconnect();
                            nextPoll = 0;
                        } else updateRoom(projectId, fresh, "");
                    } catch (IOException | JSONException unavailable) {
                        handleError(unavailable, false);
                    }
                }
                if (request == photoGeneration && !hasExpired())
                    photoStatus = code == 200 ? "ready" : "failed";
            }
            publish();
        });
    }

    private void disconnect() {
        photoVisit++;
        clearPhoto();
        var old = live;
        live = null;
        if (old != null) {
            // A live pointer must never be replayed by a later periodic HTTP heartbeat.
            cursor = null;
            if (old.socket != null) old.socket.close();
        }
    }

    private void lost(int code) throws JSONException {
        disconnect();
        people = new JSONArray();
        cursor = null;
        nextConnect = time.getAsLong() + (3000L << Math.min(4, reconnects++));
        nextPoll = nextHeartbeat = nextCursor = 0;
        if (code == 4401 || code == 4403) {
            handleError(new LandformApi.HttpError(code - 4000), false);
        } else if (code == 4409 || code == 4410) {
            // Do not keep showing editing tools under a stale role or revision.
            role = "viewer";
            roomVersion = "";
            status = "Access or map changed · checking…";
        } else status = "Periodic updates · retrying live session";
        publish();
    }

    private void connect() {
        if (suspended || live != null || failures > 0 || projectId.isEmpty() ||
                time.getAsLong() < nextConnect) return;
        var visit = new LandformLive(scene, account, time.getAsLong());
        visit.socket = sink.openLive("/api/v1/projects/" + projectId + "/live?revision=" + revision,
            token, new LandformLive.Receiver() {
                @Override public void message(String text) throws JSONException {
                    if (live != visit) return;
                    if (hasExpired()) { publish(); return; }
                    try {
                        if (text.length() > 16384) { lost(4400); return; }
                        JSONObject message = new JSONObject(text);
                        if (message.getString("type").equals("refresh")) {
                            nextPoll = 0;
                            return;
                        }
                        if (visit.receive(message, time.getAsLong())) {
                            reconnects = 0;
                            motion();
                        }
                    } catch (JSONException invalid) {
                        lost(4400);
                    }
                }
                @Override public void ended(int code) throws JSONException {
                    if (live == visit) lost(code);
                }
            });
        if (visit.socket != null) live = visit;
        else nextConnect = time.getAsLong() + 30000;
    }

    private static String safeId(String id) throws JSONException {
        if (!id.matches("[a-zA-Z0-9_-]{1,128}")) throw new JSONException("Invalid id");
        return id;
    }

    private void clearPair() {
        pairCode = pairURL = deviceCode = "";
        pairExpiry = 0;
    }

    private void showDemo() {
        disconnect();
        if (scene != demo) sceneVersion++;
        projectId = "";
        photos = new LandformPhotos();
        projectSession = 0;
        revision = 0;
        roomVersion = "";
        role = "demo";
        scene = demo;
        pins = localPins;
        layers = new JSONArray();
        cursor = null;
        people = new JSONArray();
    }

    private void signOut() {
        token = user = account = "";
        projects = new JSONArray();
        tokenExpiry = 0;
        clearPair();
        showDemo();
    }

    private JSONObject post(String path, JSONObject body) throws JSONException, IOException {
        return api.send("POST", path, token, body);
    }

    private void pair() throws IOException, JSONException {
        if (!token.isEmpty() || !deviceCode.isEmpty()) return;
        status = "Requesting a one-time code…";
        publish();
        JSONObject response = post("/pair/start", new JSONObject());
        String url = response.getString("verificationUri");
        if (!url.startsWith(LandformApi.ORIGIN + "/")) throw new JSONException("Pair at trusted origin only");
        long start = time.getAsLong();
        pairExpiry = start + response.getLong("expiresIn") * 1000L;
        pairInterval = Math.max(2000L, response.optLong("interval", 5) * 1000L);
        nextPoll = start + pairInterval;
        pairCode = response.getString("userCode");
        deviceCode = response.getString("deviceCode");
        pairURL = url;
        status = "Approve this code from your phone";
        failures = 0;
    }

    private void pollPair() throws IOException, JSONException {
        if (time.getAsLong() >= pairExpiry) {
            clearPair();
            status = "Code expired · pair again";
            return;
        }
        nextPoll = time.getAsLong() + pairInterval;
        JSONObject response = post("/pair/poll", new JSONObject().put("deviceCode", deviceCode));
        if (response.optBoolean("pending")) {
            status = "Approve this code from your phone";
            return;
        }
        String access = response.getString("accessToken");
        long expires = response.getLong("expiresIn");
        if (access.isEmpty() || expires <= 0) throw new JSONException("Invalid session");
        user = response.getString("name");
        account = response.getString("id");
        tokenExpiry = time.getAsLong() + expires * 1000L;
        token = access;
        clearPair();
        listProjects();
    }

    private void listProjects() throws IOException, JSONException {
        projects = api.send("GET", "/projects", token, null).getJSONArray("projects");
        status = projects.length() > 0 ? "Choose a project" : "Save a study on the web to open it here";
    }

    private JSONObject room(String id, boolean sendPoint, String since) throws IOException, JSONException {
        String path = "/projects/" + safeId(id) + "/room";
        if (!since.isEmpty()) path += "?since=" + since;
        if (!sendPoint) return api.send("GET", path, token, null);
        JSONObject beat = new JSONObject();
        if (cursor != null) beat.put("point", cursor);
        return post(path, beat);
    }

    private static boolean hasLayer(JSONArray list, String target) throws JSONException {
        if (target.isEmpty()) return true; // General also accepts marks from earlier clients.
        for (int i = 0; i < list.length(); i++)
            if (target.equals(list.getJSONObject(i).getString("id"))) return true;
        return false;
    }

    private void updateRoom(String id, JSONObject room, String since) throws JSONException {
        String nextVersion = room.optString("roomVersion");
        if (room.has("roomVersion") && (!nextVersion.startsWith(id + ":")
                || !nextVersion.substring(id.length() + 1).matches("[0-9]{1,19}")))
            throw new JSONException("Unknown room version");
        boolean unchanged = Boolean.TRUE.equals(room.opt("unchanged"));
        if (unchanged && (since.isEmpty() || !since.equals(nextVersion)
                || room.has("annotations") || room.has("layers")))
            throw new JSONException("Incomplete room");
        String access = room.getString("role");
        if (!access.equals("viewer") && !access.equals("owner") && !access.equals("editor"))
            throw new JSONException("Unknown role");
        JSONArray all = room.getJSONArray("participants"), others = new JSONArray();
        for (int i = 0; i < all.length(); i++) {
            JSONObject peer = all.getJSONObject(i);
            if (!account.equals(peer.getString("id"))) others.put(peer);
        }
        JSONArray catalog = unchanged ? layers : !nextVersion.isEmpty() || room.has("layers")
            ? room.getJSONArray("layers") : new JSONArray();
        JSONArray marks = unchanged ? pins : room.getJSONArray("annotations");
        var next = unchanged ? photos : new LandformPhotos();
        for (int i = 0; !unchanged && i < marks.length(); i++) {
            JSONObject mark = marks.getJSONObject(i);
            if (!hasLayer(catalog, mark.optString("layerId")))
                throw new JSONException("Unknown project layer");
            next.extract(id, mark);
        }
        if (!unchanged || !role.equals(access)) {
            for (int i = 0; i < marks.length(); i++) {
                JSONObject mark = marks.getJSONObject(i);
                mark.put("canDelete", access.equals("owner")
                    || (access.equals("editor") && account.equals(mark.optString("authorId"))));
            }
        }
        if (selected != null && (!role.equals(access) ||
                !selected.equals(next.resolve(selected.mark(), selected.version(), photoIndex)))) clearPhoto();
        photos = next;
        roomVersion = nextVersion;
        layers = catalog;
        pins = marks;
        people = others;
        role = access;
        nextPoll = time.getAsLong() + (realtime() ? 20000 : POLL_MS);
        status = "viewer".equals(role) ? "View only" : "Shared edits";
        failures = 0;
    }

    private void leave(String id) {
        if (id.isEmpty()) return;
        try {
            api.send("DELETE", "/projects/" + id + "/room", token, null);
        } catch (IOException | JSONException unavailable) {
            // The server expires an abandoned presence automatically.
        }
    }

    private void loadProject(String id, JSONObject before) throws IOException, JSONException {
        String safe = safeId(id);
        JSONObject data = api.send("GET", "/projects/" + safe + "/scene", token, null);
        LandformScene loaded = new LandformScene(data, null);
        // Confirm the ACL and revision after the slow raster transfer. Never mix
        // someone else's new terrain with the old annotation coordinate system.
        JSONObject after = room(safe, false, "");
        if (after.getLong("revision") != before.getLong("revision")) {
            status = "Project changed while loading · open it again";
            return;
        }
        disconnect();
        updateRoom(safe, after, "");
        cursor = null;
        nextHeartbeat = nextCursor = 0;
        nextPoll = time.getAsLong();
        scene = loaded;
        sceneVersion++;
        String previous = projectId;
        projectId = safe;
        revision = after.getLong("revision");
        // The first scene version identifies one uninterrupted visit locally.
        // A demo switch, access loss or logout ends it even if graphics skips
        // the intervening frame. No account ID or credential is needed for it.
        if (!safe.equals(previous)) {
            projectSession = sceneVersion;
            leave(previous);
        }
        nextConnect = reconnects = 0;
        connect();
    }

    private void refreshRoom() throws IOException, JSONException {
        long now = time.getAsLong();
        boolean send = !realtime() && now >= nextHeartbeat;
        JSONObject room = room(projectId, send, roomVersion);
        if (send) {
            nextHeartbeat = now + HEARTBEAT_MS;
            nextCursor = now + 2000L;
        }
        if (room.getLong("revision") != revision) {
            disconnect();
            loadProject(projectId, room);
        } else {
            updateRoom(projectId, room, roomVersion);
        }
    }

    private void edit(String op, JSONObject event) throws IOException, JSONException {
        if (role.equals("viewer")) {
            status = "Ask the owner for edit access";
            return;
        }
        boolean deleting = "delete".equals(op);
        String path = "/projects/" + projectId + "/annotations";
        String id = deleting ? safeId(event.getString("id")) : UUID.randomUUID().toString();
        if (deleting) {
            int index = 0;
            while (index < pins.length() && !id.equals(pins.getJSONObject(index).getString("id"))) index++;
            if (index == pins.length() || !pins.getJSONObject(index).optBoolean("canDelete", scene == demo)) {
                status = "Remove your own marks or ask the owner";
                return;
            }
            if (scene != demo) {
                long version = pins.getJSONObject(index).optLong("version", 1);
                if (event.optLong("version", version) != version) {
                    status = "Mark changed · check it again";
                    return;
                }
                api.send("DELETE", path + "/" + id, token,
                    new JSONObject().put("revision", revision).put("version", version));
            }
            if (selected != null && selected.mark().equals(id)) clearPhoto();
            photos.remove(id);
            pins.remove(index);
        } else {
            JSONArray points = event.getJSONArray("points");
            int count = points.length();
            if (("pin".equals(op) && count != 1) || ("line".equals(op) && count < 2) || count > 256)
                throw new JSONException("Invalid mark length");
            for (int i = 0; i < count; i++)
                if (!scene.validPoint(points.optJSONArray(i), 3)) throw new JSONException("Invalid point");
            if (scene == demo && pins.length() >= 100) {
                status = "Demo full · remove an earlier mark";
                return;
            }
            String fallback = count == 1 ? "Quest pin" : "Quest line";
            String label = event.optString("label", fallback).trim();
            if (label.isEmpty()) label = fallback;
            if (label.length() > 80) label = label.substring(0, 80);
            String color = event.optString("color", "#ffc558");
            if (!color.matches("#[a-fA-F0-9]{6}")) color = "#ffc558";
            JSONObject mark = new JSONObject()
                .put("id", id).put("label", label).put("color", color).put("points", points);
            String layerId = event.optString("layerId");
            if (!hasLayer(layers, layerId)) {
                status = "Project layer changed · choose a layer again";
                return;
            }
            if (!layerId.isEmpty()) mark.put("layerId", layerId);
            String note = event.optString("note").trim();
            if (!note.isEmpty()) {
                if (note.length() > 2000) throw new JSONException("Note is too long");
                mark.put("note", note);
            }
            if (scene != demo) {
                mark.put("revision", revision);
                post(path, mark);
                mark.remove("revision");
                mark.put("canDelete", true).put("version", 1);
            }
            pins.put(mark.put("author", scene == demo ? "Demo" : user));
        }
        if (scene == demo) sink.saveDemo(pins.toString());
        else {
            roomVersion = "";
            nextPoll = 0;
        }
        status = scene == demo ? "Saved on this headset" : "Saved to project";
    }

    private boolean hasExpired() {
        if (token.isEmpty() || time.getAsLong() < tokenExpiry) return false;
        signOut();
        status = "Session expired · pair again";
        return true;
    }

    private void handleError(Exception issue, boolean saving) {
        roomVersion = "";
        disconnect();
        int http = issue instanceof LandformApi.HttpError ? ((LandformApi.HttpError) issue).status : 0;
        if (http == 401 && !token.isEmpty()) {
            signOut();
            status = "Session ended · pair again";
        } else if (!deviceCode.isEmpty() && http >= 400 && http < 500 && http != 429) {
            clearPair();
            status = "Pairing expired or declined";
        } else if ((http == 403 || http == 404) && !token.isEmpty()) {
            showDemo();
            projects = new JSONArray();
            status = "Access changed · refresh projects";
        } else if (issue instanceof JSONException) {
            status = "Check project or annotation format";
        } else if (http == 409) {
            status = "Project changed · refresh and retry";
        } else if (http == 429) {
            pairInterval += 5000;
            status = "Busy · retrying more slowly";
        } else if (http >= 400 && http < 500) {
            status = "Edit declined · refresh project";
        } else {
            people = new JSONArray();
            status = saving ? "Save unconfirmed · check project" : "Connection unavailable · try refresh";
        }
        failures = Math.min(failures + 1, 4);
        nextPoll = time.getAsLong() + Math.max(deviceCode.isEmpty() ? POLL_MS : pairInterval,
                2000L << failures);
    }

    /** The GL thread hides the prior frame until this check publishes a fresh version. */
    void resume() throws JSONException {
        disconnect();
        suspended = false;
        nextConnect = 0;
        cursor = null;
        nextHeartbeat = nextCursor = 0;
        if (hasExpired() || token.isEmpty()) {
            publish();
            return;
        }
        try {
            listProjects();
            if (!projectId.isEmpty()) refreshRoom();
            connect();
        } catch (IOException | JSONException unavailable) {
            showDemo();
            projects = new JSONArray();
            handleError(unavailable, false);
        }
        publish();
    }

    void tick() throws JSONException {
        if (hasExpired()) { publish(); return; }
        long now = time.getAsLong();
        if (suspended) return;
        if (live != null) {
            if (!live.flush(now)) { lost(1006); return; }
            if (live.expirePreviews(now)) motion();
        }
        connect();
        if (now < nextPoll) return;
        try {
            if (!deviceCode.isEmpty()) pollPair();
            else if (!projectId.isEmpty()) refreshRoom();
            else return;
        } catch (IOException | JSONException trouble) {
            handleError(trouble, false);
        }
        publish();
    }

    void command(String source, long expectedSceneVersion) throws JSONException {
        if (hasExpired()) { publish(); return; }
        boolean saving = false;
        try {
            JSONObject cmd = new JSONObject(source);
            String op = cmd.getString("op");
            switch (op) {
                case "pair": pair(); break;
                case "cancel":
                    clearPair();
                    status = "Pairing cancelled";
                    break;
                case "logout":
                    String previous = token;
                    signOut();
                    status = "Signed out";
                    publish();
                    if (!previous.isEmpty()) {
                        try { api.send("POST", "/logout", previous, new JSONObject()); }
                        catch (IOException | JSONException ex) { status = "Signed out on this headset"; }
                    }
                    break;
                case "refresh":
                    if (!token.isEmpty()) {
                        listProjects();
                        if (!projectId.isEmpty()) refreshRoom();
                    } else status = "Pair to open saved projects";
                    break;
                case "demo":
                    String leaving = projectId;
                    showDemo();
                    status = "Demo · changes saved on this headset";
                    publish();
                    leave(leaving);
                    break;
                case "open":
                    if (token.isEmpty()) { status = "Pair to open saved projects"; break; }
                    String id = safeId(cmd.getString("id"));
                    clearPhoto();
                    status = "Loading terrain…";
                    publish();
                    loadProject(id, room(id, false, ""));
                    break;
                case "photo":
                    photo(cmd, expectedSceneVersion);
                    break;
                case "closePhoto":
                    if (!photoKey.equals(cmd.optString("key"))) return;
                    clearPhoto();
                    break;
                case "live":
                    if (realtime() && expectedSceneVersion == sceneVersion &&
                            cmd.optLong("sceneVersion", sceneVersion) == sceneVersion &&
                            projectId.equals(cmd.optString("projectId", projectId)) &&
                            !live.send(cmd, !role.equals("viewer"), time.getAsLong())) lost(1006);
                    return;
                case "cursor": case "pin": case "line": case "delete":
                    if (sceneVersion != expectedSceneVersion ||
                        cmd.optLong("sceneVersion", sceneVersion) != sceneVersion ||
                        !projectId.equals(cmd.optString("projectId", projectId))) {
                        if (op.equals("cursor")) return;
                        status = "Project changed · choose the location again";
                        break;
                    }
                    if (op.equals("cursor")) {
                        // Never replay a deferred instant pointer into the slower HTTP fallback.
                        String sender = cmd.optString("self");
                        if (!sender.isEmpty() && (!realtime() || !live.current(sender))) return;
                        JSONArray point = cmd.optJSONArray("point");
                        if (!scene.validPoint(point, 3)) point = null;
                        if (realtime()) {
                            if (!live.cursor(point, time.getAsLong())) lost(1006);
                            return;
                        }
                        cursor = point;
                        // Explicit controller picks only. Coalesce rapid changes to one per two seconds.
                        if (failures == 0) {
                            nextHeartbeat = Math.max(time.getAsLong(), nextCursor);
                            nextPoll = Math.min(nextPoll, nextHeartbeat);
                        }
                        return;
                    }
                    saving = true;
                    edit(op, cmd);
                    break;
                default: return;
            }
        } catch (IOException | JSONException ex) {
            handleError(ex, saving);
        }
        publish();
    }
}

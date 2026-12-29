package com.sloopworks.landform;

import static org.junit.Assert.*;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Before;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

/** Exercises the same state machine the headset runs without Android, OpenXR, or a live account. */
public final class LandformRoomTest implements LandformRoom.Gateway, LandformRoom.Sink {
    private static final String LIST = "/projects", ROOM = "/projects/p1/room";
    private static final String SECRET = "fake-session", DEVICE = "fake-request";
    private long now, version, sceneVersion, revision = 1;
    private String role = "editor", lastMethod, lastPath;
    private int calls, failWith;
    private boolean approved, changeDuringTransfer;
    private JSONObject state, lastBody;
    private final JSONArray remote = new JSONArray();
    private final JSONArray layers = new JSONArray();
    private String persisted, roomVersion;
    private JSONObject shortRoom;
    private LandformRoom room;
    private LandformScene demo, shown;

    private JSONObject sample() throws JSONException {
        return new JSONObject("""
            {"schemaVersion":1,"name":"Hill","width":30,"height":60,
             "cols":3,"rows":2,"elevations":[-20,0,17.25,10,12,null],
             "boundary":[[0,0],[30,0],[30,60]],"layers":[],"defaultLayers":[]}
            """);
    }

    @Before public void setup() throws JSONException {
        demo = new LandformScene(sample(), null);
        room = new LandformRoom(this, () -> now, this, demo, new JSONArray());
    }

    @Override public void saveDemo(String pins) { persisted = pins; }

    @Override public void publish(String data, long v, LandformScene scene, long sv) throws JSONException {
        assertFalse(data.contains(SECRET));
        assertFalse(data.contains(DEVICE));
        assertTrue(v > version);
        assertTrue(sv >= sceneVersion);
        version = v;
        sceneVersion = sv;
        shown = scene;
        state = new JSONObject(data);
        assertEquals(v, state.getLong("version"));
        assertEquals(sv, state.getLong("sceneVersion"));
    }

    @Override public JSONObject send(String method, String path, String token, JSONObject body)
            throws IOException, JSONException {
        calls++;
        lastMethod = method;
        lastPath = path;
        lastBody = body == null ? null : new JSONObject(body.toString());
        assertEquals(path.startsWith("/pair/") ? "" : SECRET, token);
        if (failWith != 0) {
            int status = failWith;
            failWith = 0;
            throw new LandformApi.HttpError(status);
        }
        if (path.equals(ROOM + "?since=" + roomVersion)) return shortRoom;
        return switch (path) {
            case "/pair/start" -> new JSONObject()
                .put("verificationUri", LandformApi.ORIGIN + "/#pair")
                .put("userCode", "TEST-1234").put("deviceCode", DEVICE)
                .put("interval", 3).put("expiresIn", 60);
            case "/pair/poll" -> {
                assertEquals(DEVICE, body.getString("deviceCode"));
                yield approved ? new JSONObject().put("accessToken", SECRET).put("name", "Pilot")
                    .put("id", "self").put("expiresIn", 1800) : new JSONObject().put("pending", true);
            }
            case LIST -> new JSONObject("""
                {"projects":[{"id":"p1","name":"Hill","role":"editor","revision":1,"updatedAt":1}]}
                """);
            case "/projects/p1/scene" -> {
                if (changeDuringTransfer) revision++;
                yield sample();
            }
            case ROOM -> new JSONObject("""
                 {"annotations":[],"participants":[{"id":"self","name":"Pilot","color":"#0000ff"},
                    {"id":"peer","name":"Sky","color":"#ff3355","point":[1,2,3]}]}
                 """).put("role", role).put("revision", revision)
                     .put("annotations", new JSONArray(remote.toString()))
                     .put("layers", new JSONArray(layers.toString())).put("roomVersion", roomVersion);
            default -> {
                assertTrue(path.startsWith("/projects/p1/annotations") || path.equals("/logout"));
                yield new JSONObject().put("ok", true);
            }
        };
    }

    private boolean enableLive, socketClosed;
    private LandformLive.Receiver socket;
    private final JSONArray sent = new JSONArray();

    @Override public LandformLive.Socket openLive(String path, String token, LandformLive.Receiver receiver) {
        if (!enableLive) return null;
        assertEquals("/api/v1/projects/p1/live?revision=" + revision, path);
        assertEquals(SECRET, token);
        socket = receiver;
        return new LandformLive.Socket() {
            @Override public boolean send(String payload) {
                try { sent.put(new JSONObject(payload)); }
                catch (JSONException malformed) { throw new AssertionError(malformed); }
                return true;
            }
            @Override public void close() { socketClosed = true; }
        };
    }

    private static final String ROSTER = """
        {"type":"roster","self":"a","presenter":"b","epoch":"e",
         "peers":[{"id":"a","user":"self","name":"Pilot","device":"quest","color":"#000001"},
                  {"id":"b","user":"self","name":"Pilot","device":"web","color":"#000002"}]}
        """;
    private static final String VIEW = """
        {"x":4,"y":9,"yaw":90,"zoom":2,"relief":1.5,"hidden":[""]}
        """;

    @Test public void pairedDevicesShareExplicitMotionAndDropStaleCallbacks() throws Exception {
        enableLive = true;
        login();
        assertNull(socket);
        open();
        socket.message(ROSTER);
        assertEquals("You · Web", state.getJSONArray("people").getJSONObject(0).getString("name"));
        assertEquals("b", state.getJSONObject("live").getString("presenter"));
        socket.message(new JSONObject().put("type", "motion").put("id", "b").put("view", new JSONObject(VIEW))
            .put("sketch", new JSONArray("[[4,9,3], [7,11,2]]")).toString());
        assertEquals(90, state.getJSONObject("live").getJSONObject("view").getInt("yaw"));
        assertEquals(2, state.getJSONArray("people").getJSONObject(0).getJSONArray("sketch").length());
        send(new JSONObject().put("op", "cursor").put("point", new JSONArray("[3,8,12]")).toString());
        room.tick();
        assertEquals("motion", sent.getJSONObject(0).getString("type"));
        assertEquals(3, sent.getJSONObject(0).getJSONArray("point").getInt(0));
        socket.message(new JSONObject(ROSTER).put("presenter", "a").toString());
        assertFalse(state.getJSONObject("live").has("view"));
        send(new JSONObject().put("op", "live").put("type", "motion").put("self", "a").put("epoch", "e")
            .put("view", new JSONObject(VIEW)).put("ignored", "private").toString());
        advance(55);
        assertTrue(sent.getJSONObject(sent.length() - 1).has("view"));
        assertFalse(sent.toString().contains("private"));
        var old = socket;
        op("demo");
        assertTrue(socketClosed);
        old.message(ROSTER);
        assertFalse(state.has("live"));
        assertEquals(0, state.getJSONArray("people").length());
    }

    @Test public void duplicateProfilesGetDistinctLabelsAndPointerColors() throws Exception {
        enableLive = true;
        login();
        open();
        socket.message(ROSTER);
        var roster = new JSONObject(ROSTER);
        var peers = roster.getJSONArray("peers");
        peers.put(new JSONObject(peers.getJSONObject(1).toString()).put("id", "c"));
        socket.message(roster.toString());
        var people = state.getJSONArray("people");
        assertEquals(2, people.length());
        assertEquals("You · Web 2", people.getJSONObject(1).getString("name"));
        assertNotEquals(people.getJSONObject(0).getString("color"), people.getJSONObject(1).getString("color"));
    }

    @Test public void failedRefreshOrSaveCannotReplayLivePointerToHttp() throws Exception {
        enableLive = true;
        login();
        open();
        for (boolean save : new boolean[]{false, true}) {
            socket.message(ROSTER);
            send(new JSONObject().put("op", "cursor").put("self", "a")
                .put("point", new JSONArray("[3,8,12]")).toString());
            failWith = 503;
            if (save) pin();
            else advance(50);
            assertFalse(state.has("live"));
            enableLive = false;
            for (int i = 0; i < 3; i++) {
                advance(12000);
                assertEquals("POST", lastMethod);
                assertEquals(ROOM, lastPath);
                assertFalse(lastBody.has("point"));
            }
            enableLive = true;
            if (!save) open();
        }
    }

    @Test public void liveDisconnectResumesPollingWithoutRejoiningOrPublishingDrafts() throws Exception {
        enableLive = true;
        login();
        open();
        socket.message(ROSTER);
        socket.ended(1006);
        assertFalse(state.has("live"));
        advance(4000);
        assertEquals(ROOM, lastPath);
        assertEquals(1, state.getJSONArray("people").length());
        advance(100);
        socket.message(ROSTER);
        assertTrue(state.has("live"));
        socket.ended(4403);
        assertEquals("demo", state.getString("role"));
        assertFalse(state.has("live"));
    }

    @Test public void viewerCannotSendDraftsOrReplayAfterPause() throws Exception {
        role = "viewer";
        enableLive = true;
        login();
        open();
        socket.message(ROSTER);
        send(new JSONObject().put("op", "live").put("type", "motion").put("self", "a")
            .put("sketch", new JSONArray("[[3,4,5]]")).toString());
        send(new JSONObject().put("op", "cursor").put("self", "stale").put("point", new JSONArray("[3,4,5]")).toString());
        assertEquals(0, sent.length());
        for (int i = 1; i <= 9; ++i)
            send(new JSONObject().put("op", "cursor").put("self", "a").put("point", new JSONArray().put(i).put(4).put(5)).toString());
        assertEquals(1, sent.length());
        advance(55);
        assertEquals(2, sent.length());
        assertEquals(9, sent.getJSONObject(1).getJSONArray("point").getInt(0));
        var prior = socket;
        room.pause();
        assertTrue(socketClosed);
        room.resume();
        prior.message(ROSTER);
        assertFalse(state.has("live"));
        socket.message(ROSTER);
        assertTrue(state.has("live"));
        socket.message(new JSONObject().put("type", "motion").put("id", "b").put("view", new JSONObject(VIEW).put("zoom",100)).toString());
        assertFalse(state.has("live"));
    }

    private LandformRoom.PhotoFinished pendingPhoto;
    private LandformPhotos.File requested;
    private int downloads;

    @Override public void loadPhoto(String key, LandformPhotos.File file, String token,
                                    LandformRoom.PhotoFinished finished) {
        assertEquals(SECRET, token);
        requested = file;
        pendingPhoto = finished;
        downloads++;
    }

    @Override public void clearPhoto() { requested = null; }

    private void openPhotos() throws JSONException {
        login();
        remote.put(new JSONObject("""
            {"id":"m","authorId":"self","version":3,"label":"Crossing",
             "media":[{"kind":"image","url":"https://example.org/nofetch.jpg"},
                      {"kind":"image","fileId":"1fcf9d35-a607-4812-a0ef-04af89dffe17","mime":"image/jpeg","bytes":200},
                      {"kind":"video","fileId":"0bc785e7-8362-496f-8e7f-98d240c269a2","mime":"video/mp4","bytes":200}]}
            """));
        open();
        assertEquals(0, downloads);
        assertEquals(1, pins().getJSONObject(0).getInt("photos"));
        assertFalse(state.toString().contains("example.org"));
        assertFalse(state.toString().contains("1fcf9d35"));
        assertFalse(state.toString().contains("image/jpeg"));
    }

    private void photo(String key, int index, int version) throws JSONException {
        send(new JSONObject().put("op", "photo").put("key", key).put("id", "m")
            .put("index", index).put("version", version).put("role", role)
            .put("photoVisit", state.getLong("photoVisit"))
            .put("projectId", "p1").put("sceneVersion", sceneVersion).toString());
    }

    @Test public void photoRequiresCurrentMarkAndNeverReappearsAfterCloseOrPause() throws Exception {
        photo("demo", 0, 3);
        assertEquals(0, downloads);
        openPhotos();
        photo("stale", 0, 2);
        photo("out", 1, 3);
        assertEquals(0, downloads);
        photo("first", 0, 3);
        var first = pendingPhoto;
        assertTrue(requested.path().startsWith("/api/v1/projects/p1/media/"));
        assertEquals(1, downloads);
        send(new JSONObject().put("op", "closePhoto").put("key", "first").toString());
        assertNull(requested);
        photo("second", 0, 3);
        first.complete(200);
        assertEquals("loading", state.getJSONObject("photo").getString("status"));
        pendingPhoto.complete(200);
        assertEquals("ready", state.getJSONObject("photo").getString("status"));
        photo("third", 0, 3);
        room.pause();
        assertNull(requested);
        room.resume();
        pendingPhoto.complete(200);
        assertFalse(state.has("photo"));
        assertEquals(3, downloads);
    }

    @Test public void photoTimeoutAllowsRetry() throws Exception {
        openPhotos();
        photo("slow", 0, 3);
        pendingPhoto.complete(0);
        assertEquals("failed", state.getJSONObject("photo").getString("status"));
        photo("retry", 0, 3);
        pendingPhoto.complete(200);
        assertEquals("ready", state.getJSONObject("photo").getString("status"));
    }

    @Test public void photoClearsWithoutActivityPauseOrFurtherFrames() throws Exception {
        openPhotos();
        photo("pending", 0, 3);
        var late = pendingPhoto;
        room.interruptPhoto();
        late.complete(200);
        assertNull(requested);
        assertFalse(state.has("photo"));
        assertEquals("pending", state.getString("closedPhoto"));
        photo("ready", 0, 3);
        pendingPhoto.complete(200);
        assertEquals("ready", state.getJSONObject("photo").getString("status"));
        room.interruptPhoto();
        assertNull(requested);
        assertFalse(state.has("photo"));
        assertEquals("ready", state.getString("closedPhoto"));
    }

    @Test public void photoQueuedBeforeDisconnectCannotStartOnFallback() throws Exception {
        enableLive = true;
        openPhotos();
        socket.message(ROSTER);
        var stale = new JSONObject().put("op", "photo").put("key", "stale").put("id", "m")
            .put("index", 0).put("version", 3).put("role", role)
            .put("photoVisit", state.getLong("photoVisit"))
            .put("projectId", "p1").put("sceneVersion", sceneVersion);
        socket.ended(1006);
        send(stale.toString());
        assertNull(requested);
        assertFalse(state.has("photo"));
        assertEquals("stale", state.getString("closedPhoto"));
        op("refresh");
        assertEquals("stale", state.getString("closedPhoto"));
    }

    @Test public void photoClearsOnRevisionRoleRevocationAndLostConnection() throws Exception {
        enableLive = true;
        openPhotos();
        socket.message(ROSTER);
        photo("first", 0, 3);
        pendingPhoto.complete(404);
        assertEquals("failed", state.getJSONObject("photo").getString("status"));
        photo("again", 0, 3);
        socket.ended(1006);
        assertNull(requested);
        pendingPhoto.complete(200);
        assertFalse(state.has("photo"));
        photo("fallback", 0, 3);
        pendingPhoto.complete(200);
        role = "viewer";
        op("refresh");
        assertNull(requested);
        assertFalse(state.has("photo"));
        photo("viewer", 0, 3);
        remote.getJSONObject(0).put("version", 4);
        op("refresh");
        pendingPhoto.complete(200);
        assertNull(requested);
        assertFalse(state.has("photo"));
        photo("new", 0, 4);
        pendingPhoto.complete(403);
        assertEquals("demo", state.getString("role"));
        assertEquals(0, pins().length());
        assertNull(requested);
    }

    @Test public void photoBoundsAndFormatAreEnforcedBeforeDecode() {
        assertArrayEquals(new int[]{640, 384}, LandformPhotos.size(4000, 2400));
        assertArrayEquals(new int[]{384, 640}, LandformPhotos.size(2400, 4000));
        assertArrayEquals(new int[]{32, 24}, LandformPhotos.size(32, 24));
        assertNull(LandformPhotos.size(40000, 40000));
        assertNull(LandformPhotos.size(0, 400));
        assertFalse(LandformPhotos.matches("image/jpeg", new byte[]{1, 2, 3}));
        assertFalse(LandformPhotos.matches("image/png", "<svg>".getBytes(StandardCharsets.UTF_8)));
        assertTrue(LandformPhotos.matches("image/jpeg", new byte[]{-1, -40, -1}));
    }

    private void send(String json) throws JSONException { room.command(json, sceneVersion); }
    private void op(String op) throws JSONException { send(new JSONObject().put("op", op).toString()); }
    private void advance(long millis) throws JSONException { now += millis; room.tick(); }
    private void login() throws JSONException {
        op("pair");
        approved = true;
        advance(3000);
        assertTrue(state.getBoolean("connected"));
        assertEquals("Pilot", state.getString("user"));
        assertEquals("", state.getString("pairCode"));
        assertEquals(1, state.getJSONArray("projects").length());
    }
    private void open() throws JSONException { send("{\"op\":\"open\",\"id\":\"p1\"}"); }
    private void pin() throws JSONException { send("{\"op\":\"pin\",\"points\":[[5,5,2.3]]}"); }
    private void remove(String id) throws JSONException {
        send(new JSONObject().put("op", "delete").put("id", id).toString());
    }
    private JSONArray pins() throws JSONException { return state.getJSONArray("pins"); }

    @Test public void unchangedLiveRoomPreservesPrivatePhotoUntilAccessChanges() throws Exception {
        enableLive = true;
        roomVersion = "p1:5";
        shortRoom = new JSONObject().put("unchanged", true).put("roomVersion", roomVersion)
            .put("revision", revision).put("role", role).put("participants", new JSONArray());
        openPhotos();
        socket.message(ROSTER);
        advance(100);
        assertEquals("GET", lastMethod);
        assertEquals(ROOM + "?since=p1:5", lastPath);
        assertEquals(1, pins().getJSONObject(0).getInt("photos"));
        photo("ready", 0, 3);
        assertNotNull(requested);
        pendingPhoto.complete(200);
        assertEquals(ROOM, lastPath);
        assertEquals("ready", state.getJSONObject("photo").getString("status"));
        op("refresh");
        assertEquals(ROOM + "?since=p1:5", lastPath);
        assertEquals("ready", state.getJSONObject("photo").getString("status"));
        assertFalse(state.toString().contains("1fcf9d35"));
        shortRoom.put("role", "viewer");
        op("refresh");
        assertNull(requested);
        assertFalse(state.has("photo"));
        assertFalse(pins().getJSONObject(0).getBoolean("canDelete"));
    }

    @Test public void conditionalRoomsKeepMediaPrivateAndRecheckPermissions() throws JSONException {
        login();
        roomVersion = "p1:3";
        remote.put(new JSONObject().put("id", "a").put("authorId", "self")
            .put("media", new JSONArray().put(new JSONObject().put("kind", "image").put("url", "private"))));
        shortRoom = new JSONObject().put("unchanged", true).put("roomVersion", roomVersion)
            .put("revision", 1).put("role", "viewer").put("participants", new JSONArray());
        open();
        assertTrue(pins().getJSONObject(0).getBoolean("canDelete"));
        advance(100);
        assertEquals(ROOM + "?since=p1:3", lastPath);
        assertEquals("POST", lastMethod);
        assertEquals("viewer", state.getString("role"));
        assertFalse(pins().getJSONObject(0).getBoolean("canDelete"));
        assertEquals("image", pins().getJSONObject(0).getJSONArray("attachments").getString(0));
        assertFalse(state.toString().contains("private"));
        assertEquals(0, state.getJSONArray("people").length());
        shortRoom.put("roomVersion", "p1:4");
        advance(4100);
        assertTrue(state.getString("status").contains("format"));
        remote.remove(0);
        advance(10000);
        assertEquals(ROOM, lastPath);
        assertEquals(0, pins().length());
        pin();
        advance(100);
        assertEquals(ROOM, lastPath);
        failWith = 404;
        advance(4100);
        assertEquals("demo", state.getString("role"));
        assertEquals(0, pins().length());
    }

    @Test public void publicDemoHasAerialFlagsAndValidLayers() throws IOException, JSONException {
        Path assets = Path.of("build/generated/landformAssets");
        byte[] image = Files.readAllBytes(assets.resolve("demo.jpg"));
        assertEquals(0xff, image[0] & 255);
        assertEquals(0xd8, image[1] & 255);
        JSONObject source = new JSONObject(new String(
            Files.readAllBytes(assets.resolve("demo.json")), StandardCharsets.UTF_8));
        LandformScene scene = new LandformScene(source, image);
        JSONObject rendered = new JSONObject(scene.json(3));
        assertSame(image, scene.image);
        assertTrue(rendered.getBoolean("fieldEligible"));
        assertTrue(rendered.getString("terrainNote").contains("LiDAR"));
        assertEquals(193, rendered.getInt("cols"));
        assertEquals(3, rendered.getInt("sceneVersion"));
        assertEquals(3, rendered.getJSONObject("flags").getJSONArray("a").length());
        assertEquals(3, rendered.getJSONObject("flags").getJSONArray("b").length());
        JSONArray layers = rendered.getJSONArray("layers");
        int visible = 0;
        for (int i = 0; i < layers.length(); i++) {
            if (layers.getJSONObject(i).getBoolean("visible")) visible++;
        }
        assertEquals(3, visible);
    }

    @Test public void invalidTerrainIsRejectedAndNullHeightsArePreserved() throws JSONException {
        assertTrue(new JSONObject(demo.json(1)).getJSONArray("elevations").isNull(5));
        assertThrows(JSONException.class, () -> new LandformScene(sample().put("rows", 3), null));
        assertThrows(JSONException.class, () -> new LandformScene(sample().put("schemaVersion", 2), null));
        assertThrows(JSONException.class, () -> new LandformScene(
            sample().put("elevations", new JSONArray("[null,null,null,null,null,null]")), null));
        assertThrows(JSONException.class, () -> new LandformScene(
            sample().put("image", "https://invalid.example/"), null));
        LandformScene scene = new LandformScene(sample().put("image", "data:image/jpeg;base64,/9j/"), null);
        assertEquals(3, scene.image.length);
        assertFalse(new JSONObject(scene.json(3)).has("image"));
    }

    @Test public void isolatedSamplesAreNotRenderableAndFieldNeedsExplicitEligibility() throws JSONException {
        assertThrows(JSONException.class, () -> new LandformScene(
            sample().put("elevations", new JSONArray("[1,null,3,4,5,6]")), null));
        assertThrows(JSONException.class, () -> new LandformScene(
            sample().put("fieldEligible", "true"), null));
        JSONObject model = sample().put("flags", new JSONArray("[[1,1,3],[15,2,4]]"));
        JSONObject result = new JSONObject(new LandformScene(model, null).json(1));
        assertFalse(result.getBoolean("fieldEligible"));
        assertFalse(result.has("flags"));
    }

    @Test public void boundedReadsRejectOversizedPayloads() throws IOException, JSONException {
        byte[] data = {10, 20, 30};
        assertArrayEquals(data, LandformApi.read(new ByteArrayInputStream(data), 3));
        assertThrows(IOException.class, () -> LandformApi.read(new ByteArrayInputStream(data), 2));
    }

    @Test public void demoEditingIsLocalAndBounded() throws JSONException {
        pin();
        send("{\"op\":\"line\",\"color\":\"bad\",\"points\":[[1,2,3],[4,5,6]]}");
        assertEquals(2, new JSONArray(persisted).length());
        assertEquals("#ffc558", pins().getJSONObject(1).getString("color"));
        send("{\"op\":\"pin\",\"points\":[[31,2,3]]}");
        send("{\"op\":\"line\",\"points\":[[1,2,3]]}");
        assertEquals(2, pins().length());
        remove(pins().getJSONObject(0).getString("id"));
        assertEquals(1, new JSONArray(persisted).length());
        assertEquals(0, calls);
    }

    @Test public void pairingHonorsIntervalsCancellationAndExpiry() throws JSONException {
        op("pair");
        assertEquals("TEST-1234", state.getString("pairCode"));
        advance(2999);
        assertEquals(1, calls);
        advance(1);
        assertEquals(2, calls);
        assertFalse(state.getBoolean("connected"));
        failWith = 429;
        advance(3000);
        advance(7999);
        assertEquals(3, calls);
        advance(1);
        assertEquals(4, calls);
        op("cancel");
        assertEquals("", state.getString("pairCode"));
        advance(9000);
        assertEquals(4, calls);
        op("pair");
        advance(60000);
        assertEquals("", state.getString("pairCode"));
        assertEquals(5, calls);
        login();
        open();
        advance(1800000);
        assertSame(demo, shown);
        assertFalse(state.getBoolean("connected"));
    }

    @Test public void liveRoomFiltersSelfAndPublishesOnlyModelPoint() throws JSONException {
        login();
        open();
        assertEquals("p1", state.getString("projectId"));
        assertEquals(1, state.getJSONArray("people").length());
        assertEquals("Sky", state.getJSONArray("people").getJSONObject(0).getString("name"));
        String cursor = "{\"op\":\"cursor\",\"point\":[2,3,4]}";
        send(cursor);
        advance(0);
        assertEquals("POST", lastMethod);
        assertEquals(ROOM, lastPath);
        assertEquals(1, lastBody.length());
        assertEquals("[2,3,4]", lastBody.getJSONArray("point").toString());
        int before = calls;
        send(cursor);
        advance(1000);
        assertEquals(before, calls);
        advance(1000);
        assertEquals(before + 1, calls);
        advance(4000);
        assertEquals("GET", lastMethod);
        assertNull(lastBody);
        send("{\"op\":\"cursor\"}");
        advance(8000);
        assertEquals("POST", lastMethod);
        assertEquals(0, lastBody.length());
        long previous = sceneVersion;
        revision++;
        advance(4000);
        assertEquals(previous + 1, sceneVersion);
    }

    @Test public void editorCanSaveAndDeleteOnlyInCurrentScene() throws JSONException {
        pin();
        String saved = persisted;
        long old = sceneVersion;
        login();
        open();
        int before = calls;
        room.command("{\"op\":\"pin\",\"points\":[[5,5,2]]}", old);
        send("{\"op\":\"pin\",\"projectId\":\"p2\",\"points\":[[1,2,3]]}");
        send("{\"op\":\"pin\",\"sceneVersion\":333,\"points\":[[1,2,3]]}");
        send("{\"op\":\"delete\",\"id\":\"../room\"}");
        assertEquals(before, calls);
        pin();
        assertEquals("POST", lastMethod);
        assertEquals(LIST + "/p1/annotations", lastPath);
        assertFalse(lastBody.has("author"));
        assertEquals(revision, lastBody.getLong("revision"));
        String id = UUID.fromString(lastBody.getString("id")).toString();
        assertEquals(id, pins().getJSONObject(0).getString("id"));
        remove(id);
        assertEquals("DELETE", lastMethod);
        assertEquals(LIST + "/p1/annotations/" + id, lastPath);
        assertEquals(0, pins().length());
        assertEquals(saved, persisted);
        op("demo");
        assertEquals(saved, pins().toString());
    }

    @Test public void layerChoicesHaveOneUninterruptedPropertySession() throws JSONException {
        login();
        open();
        long first = state.getLong("projectSession");
        assertTrue(first > 0);
        revision++;
        advance(4000);
        assertEquals(first, state.getLong("projectSession"));
        failWith = 403;
        advance(4000);
        assertEquals(0, state.getLong("projectSession"));
        open();
        long second = state.getLong("projectSession");
        assertTrue(second > first);
        op("logout");
        assertEquals(0, state.getLong("projectSession"));
        login();
        open();
        assertTrue(state.getLong("projectSession") > second);
        op("demo");
        assertEquals(0, state.getLong("projectSession"));
    }

    @Test public void editorsCanRemoveOnlyOwnMarksAndOwnersCanRemoveAny() throws JSONException {
        remote.put(new JSONObject().put("id", "peer-mark").put("authorId", "peer"));
        remote.put(new JSONObject().put("id", "my-mark").put("authorId", "self"));
        login();
        open();
        assertFalse(pins().getJSONObject(0).getBoolean("canDelete"));
        assertTrue(pins().getJSONObject(1).getBoolean("canDelete"));
        int before = calls;
        remove("peer-mark");
        assertEquals(before, calls);
        role = "owner";
        advance(4000);
        remove("peer-mark");
        assertEquals("DELETE", lastMethod);
        assertEquals(1, pins().length());
        op("demo");
        assertEquals("DELETE", lastMethod);
        assertEquals(ROOM, lastPath);
    }

    @Test public void layerScopeNotesAndDeleteVersionsSurviveTheHeadsetBridge() throws JSONException {
        login();
        layers.put(new JSONObject().put("id", "lane").put("name", "Walkway"));
        remote.put(new JSONObject("""
            {"id":"m","authorId":"self","layerId":"lane","version":3,"note":"**Check slope**",
             "media":[{"kind":"image","url":"https://example.org/private.jpg"}]}
            """));
        open();
        JSONObject mark = pins().getJSONObject(0);
        assertEquals("Walkway", state.getJSONArray("layers").getJSONObject(0).getString("name"));
        assertEquals("**Check slope**", mark.getString("note"));
        assertEquals("image", mark.getJSONArray("attachments").getString(0));
        assertFalse(state.toString().contains("example.org"));
        int before = calls;
        send("{\"op\":\"delete\",\"id\":\"m\",\"version\":2}");
        send("{\"op\":\"pin\",\"layerId\":\"old\",\"points\":[[5,5,2]]}");
        assertEquals(before, calls);
        send("{\"op\":\"delete\",\"id\":\"m\",\"version\":3}");
        assertEquals("DELETE", lastMethod);
        assertEquals(3, lastBody.getLong("version"));
        assertEquals(revision, lastBody.getLong("revision"));
        send("""
            {"op":"line","layerId":"lane","points":[[5,5,2],[6,5,2]],"note":"Check after rain"}
            """);
        assertEquals("POST", lastMethod);
        assertEquals("lane", lastBody.getString("layerId"));
        assertEquals("Check after rain", lastBody.getString("note"));
        assertFalse(lastBody.has("version"));
        op("demo");
        assertEquals(0, state.getJSONArray("layers").length());
        assertEquals(0, pins().length());
        assertNull(persisted);
    }

    @Test public void changedAccessClearsRemoteDetailsAndViewerCannotMutate() throws JSONException {
        login();
        open();
        role = "viewer";
        advance(0);
        int before = calls;
        pin();
        remove("someone");
        assertEquals(before, calls);
        assertEquals("viewer", state.getString("role"));
        failWith = 403;
        advance(4000);
        assertSame(demo, shown);
        assertEquals(0, state.getJSONArray("projects").length());
        assertEquals(0, state.getJSONArray("people").length());
        assertEquals("", state.getString("projectId"));
        failWith = 401;
        op("refresh");
        assertFalse(state.getBoolean("connected"));
    }

    @Test public void resumeRechecksBeforeRepublishingAndClearsOldPointer() throws JSONException {
        login();
        open();
        send("{\"op\":\"cursor\",\"point\":[5,5,2]}");
        role = "viewer";
        long old = version;
        room.resume();
        assertTrue(version > old);
        assertEquals("viewer", state.getString("role"));
        assertFalse(lastBody.has("point"));
        failWith = 503;
        room.resume();
        assertSame(demo, shown);
        assertEquals(0, state.getJSONArray("projects").length());
        assertEquals(0, state.getJSONArray("people").length());
        now += 1_801_000;
        room.resume();
        assertFalse(state.getBoolean("connected"));
    }

    @Test public void mixedRevisionAndFailedSavesAreNeverShownAsCommitted() throws JSONException {
        login();
        changeDuringTransfer = true;
        open();
        assertSame(demo, shown);
        changeDuringTransfer = false;
        open();
        assertNotSame(demo, shown);
        failWith = 409;
        pin();
        assertTrue(state.getString("status").contains("changed"));
        assertEquals(0, pins().length());
        failWith = 503;
        pin();
        assertEquals(0, pins().length());
        assertTrue(state.getString("status").contains("unconfirmed"));
        failWith = 503;
        op("logout");
        assertSame(demo, shown);
        assertFalse(state.getBoolean("connected"));
        assertEquals("", state.getString("user"));
        assertEquals(0, state.getJSONArray("projects").length());
    }
}

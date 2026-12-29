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

package com.sloopworks.landform;

import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

public final class LandformCoverTest {
    private static final String SCENE = """
        {"schemaVersion":1,"name":"Meadow","width":50,"height":60,
         "cols":2,"rows":2,"elevations":[0,1,2,3],
         "boundary":[[0,0],[50,0],[50,60]],"layers":[],"defaultLayers":[],
         "cover":{"source":"mapped","crowns":[[8,2,12,4,1,1]],
                  "buildings":[{"points":[[12,2],[18,2],[18,8]],"ends":[3],
                                "faces":[0,1,2],"height":14,"estimated":true}]}}
        """;

    @Test public void portableCoverReachesNativeAndMalformedGeometryIsRejected() throws JSONException {
        LandformScene sample = new LandformScene(new JSONObject(SCENE), null);
        assertTrue(sample.json(1).contains("crowns"));
        reject("[0,1,2]", "[0,1,3]");
        reject("[0,1,2]", "[0,1,1.5]");
        reject("[3]", "[4]");
        reject("[8,2,12,4,1,1]", "[8,2,-12,4,1,1]");
        reject("[8,2,12,4,1,1]", "[51,2,12,4,1,1]");
        reject("mapped", "none");
    }

    private static void reject(String pattern, String replacement) {
        assertThrows(JSONException.class, () ->
                new LandformScene(new JSONObject(SCENE.replace(pattern, replacement)), null));
    }
}

package com.sloopworks.landform;

import static org.junit.Assert.*;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

public final class LandformSceneTest {
    private JSONObject scene() throws JSONException {
        return new JSONObject("""
            {"schemaVersion":1,"name":"Hill","width":20,"height":20,
             "cols":2,"rows":2,"elevations":[37,37,37,37],
             "boundary":[[0,0],[20,0],[20,20]],"layers":[],"defaultLayers":[]}
            """);
    }

    @Test public void proposalIsOptionalAndRemainsBooleanAcrossTheGraphicsBridge() throws JSONException {
        JSONObject legacy = scene().put("terrainNote", "Proposed grade · base Survey");
        assertFalse(new JSONObject(new LandformScene(legacy, null).json(1)).has("proposedGrade"));
        for (boolean proposed : new boolean[] {true, false}) {
            JSONObject input = scene().put("terrainNote", "Edited caption").put("proposedGrade", proposed);
            JSONObject rendered = new JSONObject(new LandformScene(input, null).json(1));
            assertEquals(proposed, rendered.get("proposedGrade"));
            assertFalse(rendered.getBoolean("fieldEligible"));
        }
    }

    @Test public void invalidProposalFlagsAndProposedFieldPlacementAreRejected() {
        for (Object invalid : new Object[] {"true", 1, JSONObject.NULL})
            assertThrows(JSONException.class, () -> new LandformScene(scene().put("proposedGrade", invalid), null));
        assertThrows(JSONException.class, () -> new LandformScene(
            scene().put("proposedGrade", true).put("fieldEligible", true), null));
    }
}

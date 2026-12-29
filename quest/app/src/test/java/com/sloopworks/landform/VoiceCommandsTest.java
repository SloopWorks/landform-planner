package com.sloopworks.landform;

import org.junit.Test;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

public class VoiceCommandsTest {
    @Test public void requestedExamples() {
        assertEquals("soil", VoiceCommands.parse("Show soil levels."));
        assertEquals("groundwater", VoiceCommands.parse("Show ground water"));
        assertEquals("sources", VoiceCommands.parse("Summarize geodata sources for this property."));
        assertEquals("sources", VoiceCommands.parse("What are the geo-data sources for my project?"));
        assertEquals("sources", VoiceCommands.parse("What sources are available for this property?"));
        assertEquals("groundwater", VoiceCommands.parse("Show me groundwater levels."));
    }

    @Test public void acceptsSingleExplicitNavigationOrLayerRequest() {
        assertEquals("home", VoiceCommands.parse("Landform, recenter!"));
        assertEquals("menu", VoiceCommands.parse("Can you open the menu please?"));
        assertEquals("ar", VoiceCommands.parse("Switch to A.R. mode"));
        assertEquals("vr", VoiceCommands.parse("Enter V R"));
        assertEquals("keylines", VoiceCommands.parse("Please show me the key lines"));
        assertEquals("contours", VoiceCommands.parse("Show contour lines"));
        assertEquals("flow", VoiceCommands.parse("Turn on water flow"));
        assertEquals("pauseFlow", VoiceCommands.parse("Pause the water flow"));
        assertEquals("playFlow", VoiceCommands.parse("Resume runoff"));
        assertEquals("playFlow", VoiceCommands.parse("Play flow, please"));
        assertEquals("unknown", VoiceCommands.parse("Don't pause flow"));
        assertEquals("unknown", VoiceCommands.parse("Show pause flow"));
        assertEquals("trees", VoiceCommands.parse("Display the tree canopy."));
        assertEquals("buildings", VoiceCommands.parse("Show buildings for this property"));
        assertEquals("layers", VoiceCommands.parse("Map layers"));
        assertEquals("site", VoiceCommands.parse("Open the site model"));
        assertEquals("site", VoiceCommands.parse("Show private 3 D view"));
        assertEquals("help", VoiceCommands.parse("Start the tour"));
    }

    @Test public void lateRecognitionCannotSurviveFocusLoss() {
        VoiceEvents events = new VoiceEvents();
        int first = events.epoch();
        events.send(first, "listening");
        events.invalidate();
        assertNull(events.poll());
        events.send(events.epoch(), "ready");
        events.send(first, "vr");
        assertEquals("ready", events.poll());
        assertNull(events.poll());
    }

    @Test public void ignoresAmbiguityNegationAndMutation() {
        for (String s : new String[] {null, "", "No", "soil".repeat(46), "Show soil and trees",
                "Don't show contours", "Do not go home", "Disable VR", "Pair headset", "Delete all",
                "Save project", "Reveal my profile", "Set my location", "What is the water depth?"}) {
            assertEquals("unknown", VoiceCommands.parse(s));
        }
    }
}

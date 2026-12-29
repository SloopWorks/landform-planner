package com.sloopworks.landform;

import org.junit.Test;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

import static org.junit.Assert.*;

public final class LandformCommandsTest {
    @Test public void blockedWorkerRetainsOnlyLatestMotionAndAllUserActions() {
        // Simulate a single-thread executor waiting for a slow HTTP read.
        ArrayDeque<Runnable> waiting = new ArrayDeque<>();
        LandformCommands commands = new LandformCommands(waiting::add);
        List<String> received = new ArrayList<>();
        for (int i = 1; i <= 100; i++) {
            int sample = i;
            assertTrue(commands.submit(1, () -> received.add("point " + sample)));
            assertTrue(commands.submit(2, () -> received.add("view " + sample)));
        }
        assertTrue(commands.submit(1, () -> received.add("clear")));
        assertEquals(1, waiting.size());
        assertTrue(commands.submit(0, () -> received.add("stop")));
        assertTrue(commands.submit(6, () -> received.add("view + preview")));
        assertTrue(commands.submit(4, () -> received.add("preview")));
        assertTrue(commands.submit(0, () -> received.add("save")));
        assertTrue(commands.submit(4, () -> received.add("end preview")));
        assertEquals(5, waiting.size());
        while (!waiting.isEmpty()) waiting.remove().run();
        assertEquals(List.of("view 100", "clear", "stop", "view + preview", "preview", "save",
            "end preview"), received);
    }

    @Test public void saturatedControlQueueReportsRejectionButAllowsPointerClear() {
        ArrayDeque<Runnable> waiting = new ArrayDeque<>();
        LandformCommands commands = new LandformCommands(waiting::add);
        for (int i = 0; i < 24; i++) assertTrue(commands.submit(0, () -> {}));
        assertFalse(commands.submit(0, () -> fail("Rejected task ran")));
        assertTrue(commands.submit(1, () -> {}));
        while (!waiting.isEmpty()) waiting.remove().run();
        assertTrue(commands.submit(0, () -> {}));
    }
}

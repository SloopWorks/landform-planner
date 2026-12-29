package com.sloopworks.landform;

import java.util.LinkedHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

/** Queue user actions in order. While HTTP blocks the worker, keep only the newest
 * pointer, view and preview between actions. Only the worker parses commands. */
final class LandformCommands {
    private final Executor worker;
    private int actions;
    private LinkedHashMap<Integer, Runnable> motion;

    LandformCommands(Executor worker) { this.worker = worker; }

    // Match Bridge.hpp. A zero mask is an ordered action, never a replaceable sample.
    synchronized boolean submit(int fields, Runnable command) {
        try {
            if (fields == 0) {
                if (actions >= 24) return false;
                motion = null;
                actions++;
                worker.execute(() -> {
                    synchronized (this) { actions--; }
                    command.run();
                });
            } else {
                var batch = motion;
                if (batch == null) {
                    batch = new LinkedHashMap<>();
                    motion = batch;
                    batch.put(fields, command);
                    var ready = batch;
                    worker.execute(() -> {
                        synchronized (this) { if (motion == ready) motion = null; }
                        ready.values().forEach(Runnable::run);
                    });
                } else {
                    // A combined view + preview supersedes both, a view alone must
                    // preserve an earlier preview. Always apply the newest event last.
                    batch.keySet().removeIf(previous -> (previous & fields) == previous);
                    batch.put(fields, command);
                }
            }
            return true;
        } catch (RejectedExecutionException stopped) {
            if (fields == 0) actions--;
            motion = null;
            return false;
        }
    }
}

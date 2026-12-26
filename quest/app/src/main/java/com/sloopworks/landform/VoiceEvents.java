package com.sloopworks.landform;

/** One pending status or command. Losing XR focus discards both queued and late results. */
final class VoiceEvents {
    private int epoch;
    private String next;

    synchronized int epoch() { return epoch; }

    synchronized void invalidate() {
        epoch++;
        next = null;
    }

    synchronized void send(int expected, String value) {
        if (expected == epoch) next = value;
    }

    synchronized String poll() {
        String value = next;
        next = null;
        return value;
    }
}

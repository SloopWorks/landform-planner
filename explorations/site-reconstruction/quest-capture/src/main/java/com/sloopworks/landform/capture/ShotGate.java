package com.sloopworks.landform.capture;

/** One grant per shutter press. Discard callbacks racing cancellation or activity pause. */
final class ShotGate {
    private enum Stage { OPENING, ARMED, REQUESTED, ENCODING, CLOSED }
    private Stage stage = Stage.OPENING;

    static boolean accepts(Integer source, Integer position, int preferred) {
        return source != null && source == 0 && position != null && position == preferred
            && (preferred == 0 || preferred == 1);
    }

    private synchronized boolean move(Stage from, Stage to) {
        if (stage != from) return false;
        stage = to;
        return true;
    }

    boolean ready() { return move(Stage.OPENING, Stage.ARMED); }
    boolean request() { return move(Stage.ARMED, Stage.REQUESTED); }
    boolean receive() { return move(Stage.REQUESTED, Stage.ENCODING); }
    synchronized boolean closed() { return stage == Stage.CLOSED; }
    synchronized void close() { stage = Stage.CLOSED; }
}

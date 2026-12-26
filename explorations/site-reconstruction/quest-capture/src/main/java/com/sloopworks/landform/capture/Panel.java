package com.sloopworks.landform.capture;

/** Single source for enabling controls on the 2D panel, also exercised on the host. */
record Panel(boolean idle, boolean primary, boolean cancel, boolean files) {
    static Panel controls(boolean camera, boolean armed, boolean review, boolean exporting,
                          boolean agreed, boolean hasFrames, boolean full) {
        boolean idle = !camera && !review && !exporting;
        return new Panel(idle,
            !exporting && (review || (camera && armed) || (idle && agreed && !full)),
            !exporting && (camera || review), idle && hasFrames);
    }
}

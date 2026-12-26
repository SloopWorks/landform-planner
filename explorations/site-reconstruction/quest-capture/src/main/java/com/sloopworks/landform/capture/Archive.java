package com.sloopworks.landform.capture;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

/** Ephemeral drafts. Only an explicit export writes them to storage. */
final class Archive {
    static final int LIMIT = 48;
    static final int MAX_JPEG = 4 << 20;
    static final int MAX_PAYLOAD = 191 << 20; // Reserve 1 MiB for the manifest and ZIP overhead.

    /** Camera2 characteristics in their original reference frames. Absent values stay absent. */
    record Calibration(float[] intrinsics, float[] distortion, float[] rotation,
                       float[] translationM, Integer poseReference, Integer sensorOrientation,
                       int[] activeArray, int[] preCorrectionArray, Integer timestampSource) {
        private static void vector(List<String> fields, String key, float[] v, int size) {
            if (v == null || v.length != size) return;
            for (float a : v) if (!Float.isFinite(a) || Math.abs(a) >= 1e8) return;
            fields.add("\"" + key + "\":" + Arrays.toString(v));
        }

        private static void rect(List<String> fields, String key, int[] v) {
            if (v != null && v.length == 4 && v[2] > v[0] && v[3] > v[1]) {
                for (int a : v) if (Math.abs((long)a) >= 100000000L) return;
                fields.add("\"" + key + "\":" + Arrays.toString(v));
            }
        }

        String json() {
            List<String> fields = new ArrayList<>();
            if (intrinsics != null && intrinsics.length == 5 && intrinsics[0] > 0 && intrinsics[1] > 0) {
                vector(fields, "intrinsics", intrinsics, 5);
            }
            vector(fields, "distortion", distortion, 5);
            if (rotation != null && rotation.length == 4) {
                double squared = 0;
                for (float a : rotation) squared += (double) a * a;
                if (Math.abs(Math.sqrt(squared)-1) < .0099) vector(fields, "rotation", rotation, 4);
            }
            vector(fields, "translationM", translationM, 3);
            if (poseReference != null && poseReference >= 0) fields.add("\"poseReference\":" + poseReference);
            if (sensorOrientation != null && sensorOrientation >= 0 && sensorOrientation < 360
                && sensorOrientation % 90 == 0) fields.add("\"sensorOrientation\":" + sensorOrientation);
            rect(fields, "activeArray", activeArray);
            rect(fields, "preCorrectionArray", preCorrectionArray);
            if (timestampSource != null && timestampSource >= 0) fields.add("\"timestampSource\":" + timestampSource);
            return "{" + String.join(",", fields) + "}";
        }
    }

    record Frame(String eye, long timestampNs, int width, int height, Calibration calibration,
                 byte[] jpeg) {
        Frame {
            if (!"left".equals(eye) && !"right".equals(eye)) throw new IllegalArgumentException();
            if (timestampNs <= 0 || width < 200 || height < 200 || width > 1728 || height > 1728
                || width % 2 != 0 || height % 2 != 0 || calibration == null) {
                throw new IllegalArgumentException();
            }
            if (jpeg == null || jpeg.length < 4 || jpeg.length > MAX_JPEG
                || jpeg[0] != -1 || jpeg[1] != (byte) 0xd8
                || jpeg[jpeg.length - 2] != -1 || jpeg[jpeg.length - 1] != (byte) 0xd9) {
                throw new IllegalArgumentException();
            }
        }

        String name(int index) {
            return String.format(Locale.ROOT, "frame_%04d_%d.jpg", index + 1, timestampNs);
        }

        String json(int index) {
            return "{\"file\":\"" + name(index) + "\",\"eye\":\"" + eye +
                "\",\"timestampNs\":\"" + timestampNs + "\",\"width\":" + width +
                ",\"height\":" + height + ",\"calibration\":" + calibration.json() + "}";
        }
    }

    private final List<Frame> frames = new ArrayList<>();
    private final long budget;
    private int total;

    Archive(long budget) {
        this.budget = Math.min(budget, MAX_PAYLOAD);
    }

    int size() { return frames.size(); }
    int bytes() { return total; }
    boolean full() { return size() >= LIMIT || total >= budget; }
    Frame last() { return frames.isEmpty() ? null : frames.get(size()-1); }

    boolean add(Frame frame) {
        if (full() || total + frame.jpeg.length > budget) return false;
        if (last() != null && (frame.timestampNs <= last().timestampNs ||
            !last().eye.equals(frame.eye) || last().width != frame.width ||
            last().height != frame.height || !last().calibration.json().equals(frame.calibration.json()))) return false;
        frames.add(frame);
        total += frame.jpeg.length;
        return true;
    }

    void undo() {
        if (size() != 0) total -= frames.remove(size()-1).jpeg.length;
    }

    void clear() {
        frames.clear();
        total = 0;
    }

    String manifest() {
        List<String> rows = new ArrayList<>();
        for (int i = 0; i < size(); i++) rows.add(frames.get(i).json(i));
        return "{\"format\":\"landform.quest.capture\",\"version\":1,\"frames\":[" +
            String.join(",", rows) + "]}";
    }

    private static void writeEntry(ZipOutputStream zip, String file, byte[] data) throws IOException {
        ZipEntry entry = new ZipEntry(file);
        entry.setTime(315619200000L); // Fixed date so the entry doesn't carry the user's wall clock.
        zip.putNextEntry(entry);
        zip.write(data);
        zip.closeEntry();
    }

    void write(OutputStream output) throws IOException {
        if (size() == 0) throw new IllegalStateException("No accepted frames");
        try (ZipOutputStream zip = new ZipOutputStream(output)) {
            zip.setLevel(0); // JPEG data is already compressed.
            writeEntry(zip, "manifest.json", manifest().getBytes(StandardCharsets.UTF_8));
            for (int i = 0; i < size(); i++) {
                Frame frame = frames.get(i);
                writeEntry(zip, frame.name(i), frame.jpeg);
            }
        }
    }
}

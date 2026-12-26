package com.sloopworks.landform.capture;

import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.List;
import java.util.Locale;
import javax.imageio.ImageIO;

final class Host {
    static final Archive.Calibration EMPTY = new Archive.Calibration(
        null, null, null, null, null, null, null, null, null);

    static Archive.Frame synthetic(BufferedImage image, int index) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        if (image == null || !ImageIO.write(image, "jpg", out)) throw new IllegalArgumentException();
        int w = image.getWidth(), h = image.getHeight();
        Archive.Calibration calibration = new Archive.Calibration(
            new float[]{w,w,w/2f,h/2f,0},new float[5],new float[]{0,0,0,1},
            new float[]{.03f,0,0}, 0, 0, new int[]{0,0,w,h}, new int[]{0,0,w,h}, 1);
        return new Archive.Frame("left", 1000000000000L+index*2000000000L,
            w, h, calibration, out.toByteArray());
    }

    public static void main(String[] args) throws Exception {
        ImageIO.setUseCache(false);
        if (args.length == 0) {
            HostTest.run();
            return;
        }
        if (args.length != 2) throw new IllegalArgumentException("Expected synthetic JPEG directory and new ZIP path");
        Archive archive = new Archive(Archive.MAX_PAYLOAD);
        List<Path> files;
        try (var listing = Files.list(Path.of(args[0]))) {
            files = listing.filter(p -> Files.isRegularFile(p)
                && p.getFileName().toString().toLowerCase(Locale.ROOT).matches(".+\\.jpe?g"))
                .sorted().limit(Archive.LIMIT + 1).toList();
        }
        if (files.isEmpty() || files.size() > Archive.LIMIT) throw new IllegalArgumentException("Provide 1–48 synthetic JPEGs");
        for (Path input : files) {
            if (!archive.add(synthetic(ImageIO.read(input.toFile()),archive.size()))) {
                throw new IllegalArgumentException("Inconsistent dimensions or archive limit");
            }
        }
        try (var out = Files.newOutputStream(Path.of(args[1]), StandardOpenOption.CREATE_NEW)) {
            archive.write(out);
        }
        System.out.println("Synthetic ZIP written with " + archive.size() + " images.");
    }
}

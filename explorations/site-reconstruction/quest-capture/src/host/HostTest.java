package com.sloopworks.landform.capture;

import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.zip.ZipInputStream;

final class HostTest {
    static void run() throws Exception {
        // Replay without consent, explicit Start, opening, armed, review, full and export.
        assert Panel.controls(false,false,false,false,false,false,false).equals(new Panel(true,false,false,false));
        assert Panel.controls(false,false,false,false,true,false,false).equals(new Panel(true,true,false,false));
        assert Panel.controls(true,false,false,false,true,true,false).equals(new Panel(false,false,true,false));
        assert Panel.controls(true,true,false,false,true,true,false).equals(new Panel(false,true,true,false));
        assert Panel.controls(false,false,true,false,false,true,false).equals(new Panel(false,true,true,false));
        assert Panel.controls(false,false,false,false,true,true,true).equals(new Panel(true,false,false,true));
        assert Panel.controls(false,false,false,true,true,true,false).equals(new Panel(false,false,false,false));
        assert !ShotGate.accepts(null,0,0) && !ShotGate.accepts(0,null,1);
        assert !ShotGate.accepts(1,0,0) && !ShotGate.accepts(0,2,2);
        assert !ShotGate.accepts(0,1,0) && ShotGate.accepts(0,1,1) && ShotGate.accepts(0,0,0);
        for (int stop = 0; stop < 4; stop++) {
            ShotGate gate = new ShotGate();
            assert !gate.receive() && !gate.request();
            if (stop > 0) assert gate.ready() && !gate.receive() && !gate.ready();
            if (stop > 1) assert gate.request() && !gate.request();
            if (stop > 2) assert gate.receive() && !gate.receive();
            gate.close();
            assert gate.closed() && !gate.ready() && !gate.request() && !gate.receive();
        }
        BufferedImage image = new BufferedImage(320, 240, BufferedImage.TYPE_INT_RGB);
        Archive batch = new Archive(Archive.MAX_PAYLOAD);
        Archive.Frame first = Host.synthetic(image, 0);
        assert batch.add(first);
        assert !batch.add(first);
        assert !batch.add(Host.synthetic(new BufferedImage(200,200,BufferedImage.TYPE_INT_RGB), 1));
        assert !new Archive(first.jpeg().length-1).add(first);
        for (int i=1; i<48; i++) assert batch.add(Host.synthetic(image,i));
        assert batch.full() && !batch.add(Host.synthetic(image,48));
        batch.undo();
        assert batch.add(Host.synthetic(image,49));
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        batch.write(bytes);
        try (var zip = new ZipInputStream(new ByteArrayInputStream(bytes.toByteArray()))) {
            assert "manifest.json".equals(zip.getNextEntry().getName());
            String body = new String(zip.readAllBytes(), StandardCharsets.UTF_8);
            assert body.equals(batch.manifest());
            assert body.contains("\"intrinsics\":[320.0, 320.0, 160.0, 120.0, 0.0]");
            for (int i=0; i<48; i++) {
                assert Host.synthetic(image,i==47?49:i).name(i).equals(zip.getNextEntry().getName());
                assert Arrays.equals(zip.readAllBytes(), first.jpeg());
            }
            assert zip.getNextEntry()==null;
        }
        batch.clear();
        assert batch.size()==0 && batch.bytes()==0;
        assert Host.EMPTY.json().equals("{}");
        var invalid = new Archive.Calibration(new float[]{-1,1,1,1,1}, new float[]{Float.NaN,0,0,0,0},
            new float[4],new float[]{Float.POSITIVE_INFINITY,0,0},-1,91,
            new int[]{0,0,-1,20},new int[]{0,0,2000000000,20},-2);
        assert invalid.json().equals("{}");
        assert batch.add(new Archive.Frame("right",9007199254740993L,320,240,Host.EMPTY,first.jpeg()));
        assert batch.manifest().contains("\"timestampNs\":\"9007199254740993\"") && batch.manifest().contains("\"calibration\":{}");
        assert !batch.add(new Archive.Frame("left",9007199254740994L,320,240,Host.EMPTY,first.jpeg()));
        assert !batch.add(new Archive.Frame("right",9007199254740994L,320,240,first.calibration(),first.jpeg()));
        boolean bad = false;
        try { new Archive.Frame("right",0L,320,240,Host.EMPTY,first.jpeg()); }
        catch (IllegalArgumentException e) { bad = true; }
        assert bad;
        bad = false;
        try { new Archive.Frame("right",2L,320,240,Host.EMPTY,new byte[Archive.MAX_JPEG+1]); }
        catch (IllegalArgumentException e) { bad = true; }
        assert bad;
        byte[] luma = new byte[320*240];
        assert Planes.advise(luma,320,240)==Planes.Advice.DARK;
        Arrays.fill(luma,(byte)235);
        assert Planes.advise(luma,320,240)==Planes.Advice.BRIGHT;
        Arrays.fill(luma,(byte)137);
        assert Planes.advise(luma,320,240)==Planes.Advice.LOW_DETAIL;
        for (int i=0; i<luma.length; i++) luma[i]=(byte)((i/8%2==0)?80:185);
        assert Planes.advise(luma,320,240)==Planes.Advice.REVIEW;
        byte[] nv21 = new byte[12];
        Planes.copy(ByteBuffer.wrap(new byte[]{1,2,3,4,0,0,5,6,7,8}),6,1,4,2,nv21,0,1);
        ByteBuffer uv = ByteBuffer.wrap(new byte[]{10,9,12,11});
        Planes.copy(uv,4,2,2,1,nv21,9,2);
        uv.position(1);
        Planes.copy(uv,4,2,2,1,nv21,8,2);
        assert Arrays.equals(nv21,new byte[]{1,2,3,4,5,6,7,8,9,10,11,12});
        System.out.println("Panel, lens selection, shutter, cancellation, archive, quotas, metadata and YUV checks passed.");
    }
}

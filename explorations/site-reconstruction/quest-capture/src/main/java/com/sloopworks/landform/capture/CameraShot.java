package com.sloopworks.landform.capture;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageFormat;
import android.graphics.Rect;
import android.graphics.YuvImage;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureFailure;
import android.hardware.camera2.CaptureRequest;
import android.hardware.camera2.params.OutputConfiguration;
import android.hardware.camera2.params.SessionConfiguration;
import android.hardware.camera2.params.StreamConfigurationMap;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.Looper;
import android.util.Size;
import java.io.ByteArrayOutputStream;
import java.util.Arrays;
import java.util.List;

/** A camera session with no repeating request. Only the shutter button can acquire an image. */
final class CameraShot {
    interface Listener {
        void ready();
        void review(Archive.Frame frame, Bitmap preview, Planes.Advice advice);
        void failed();
    }

    private static final CameraCharacteristics.Key<Integer> SOURCE =
        new CameraCharacteristics.Key<>("com.meta.extra_metadata.camera_source", Integer.class);
    private static final CameraCharacteristics.Key<Integer> POSITION =
        new CameraCharacteristics.Key<>("com.meta.extra_metadata.position", Integer.class);
    private static final List<Size> SIZES =
        List.of(new Size(1728,1728), new Size(1280,1280), new Size(1280,960));

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Handler worker;
    private final Listener listener;
    private final Runnable timeout = this::fail;
    private CameraDevice device;
    private CameraCaptureSession session;
    private ImageReader reader;
    private final ShotGate gate = new ShotGate();

    CameraShot(Handler worker, Listener listener) {
        this.worker = worker;
        this.listener = listener;
    }

    private static int[] rect(Rect r) {
        return r == null ? null : new int[]{r.left,r.top,r.right,r.bottom};
    }

    private static <T> T optional(CameraCharacteristics c, CameraCharacteristics.Key<T> k) {
        try { return c.get(k); }
        catch (IllegalArgumentException | SecurityException e) { return null; }
    }

    private static Archive.Calibration calibration(CameraCharacteristics c) {
        return new Archive.Calibration(
            optional(c, CameraCharacteristics.LENS_INTRINSIC_CALIBRATION),
            optional(c, CameraCharacteristics.LENS_DISTORTION),
            optional(c, CameraCharacteristics.LENS_POSE_ROTATION),
            optional(c, CameraCharacteristics.LENS_POSE_TRANSLATION),
            optional(c, CameraCharacteristics.LENS_POSE_REFERENCE),
            optional(c, CameraCharacteristics.SENSOR_ORIENTATION),
            rect(optional(c, CameraCharacteristics.SENSOR_INFO_ACTIVE_ARRAY_SIZE)),
            rect(optional(c, CameraCharacteristics.SENSOR_INFO_PRE_CORRECTION_ACTIVE_ARRAY_SIZE)),
            optional(c, CameraCharacteristics.SENSOR_INFO_TIMESTAMP_SOURCE));
    }

    // Caller checks both Camera2 and Horizon runtime grants on the explicit Start action.
    @SuppressLint("MissingPermission")
    void arm(Context context) {
        try {
            CameraManager manager = context.getSystemService(CameraManager.class);
            String[] ids = manager.getCameraIdList();
            for (int position = 0; position <= 1; position++) {
                for (String id : ids) {
                    CameraCharacteristics c = manager.getCameraCharacteristics(id);
                    if (!ShotGate.accepts(optional(c, SOURCE), optional(c, POSITION), position)) continue;
                    StreamConfigurationMap map = c.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP);
                    Size[] outputs = map == null ? null : map.getOutputSizes(ImageFormat.YUV_420_888);
                    if (outputs == null) continue;
                    for (Size size : SIZES) {
                        if (!Arrays.asList(outputs).contains(size)) continue;
                        String eye = position == 0 ? "left" : "right";
                        Archive.Calibration params = calibration(c);
                        reader = ImageReader.newInstance(size.getWidth(), size.getHeight(),
                            ImageFormat.YUV_420_888, 2);
                        reader.setOnImageAvailableListener(r -> receive(r, eye, params), worker);
                        main.postDelayed(timeout, 10000);
                        manager.openCamera(id, state, main);
                        return;
                    }
                }
            }
        } catch (CameraAccessException | RuntimeException ignored) {
            // No sensitive information or Android camera identifiers in errors.
        }
        fail();
    }

    private final CameraDevice.StateCallback state = new CameraDevice.StateCallback() {
        @Override public void onOpened(CameraDevice camera) {
            if (gate.closed()) { camera.close(); return; }
            device = camera;
            try {
                camera.createCaptureSession(new SessionConfiguration(
                    SessionConfiguration.SESSION_REGULAR,
                    List.of(new OutputConfiguration(reader.getSurface())), main::post,
                    new CameraCaptureSession.StateCallback() {
                        @Override public void onConfigured(CameraCaptureSession s) {
                            if (!gate.ready()) { s.close(); return; }
                            session = s;
                            main.removeCallbacks(timeout);
                            main.postDelayed(timeout, 30000);
                            listener.ready();
                        }
                        @Override public void onConfigureFailed(CameraCaptureSession s) { fail(); }
                    }));
            } catch (CameraAccessException | RuntimeException e) { fail(); }
        }

        @Override public void onDisconnected(CameraDevice c) { c.close(); fail(); }
        @Override public void onError(CameraDevice c, int code) { c.close(); fail(); }
    };

    void shutter() {
        if (session == null || !gate.request()) return;
        main.removeCallbacks(timeout);
        main.postDelayed(timeout, 10000);
        try {
            CaptureRequest.Builder b = device.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
            b.addTarget(reader.getSurface());
            session.capture(b.build(), new CameraCaptureSession.CaptureCallback() {
                @Override public void onCaptureFailed(CameraCaptureSession s, CaptureRequest r,
                                                      CaptureFailure f) { fail(); }
            }, main);
        } catch (CameraAccessException | RuntimeException e) { fail(); }
    }

    private void receive(ImageReader source, String eye, Archive.Calibration calibration) {
        if (gate.closed()) return;
        try (Image image = source.acquireNextImage()) {
            if (image == null || !gate.receive()) return;
            int w = image.getWidth(), h = image.getHeight();
            if (!image.getCropRect().equals(new Rect(0,0,w,h)) ||
                !SIZES.contains(new Size(w,h))) throw new IllegalArgumentException();
            byte[] nv21 = new byte[w*h*3/2];
            Image.Plane[] planes = image.getPlanes();
            for (int k = 0; k < 3; k++) {
                Image.Plane plane = planes[k];
                int step = k == 0 ? 1 : 2;
                Planes.copy(plane.getBuffer(), plane.getRowStride(), plane.getPixelStride(),
                    w/step, h/step, nv21, k == 0 ? 0 : w*h+(2-k), step);
            }
            if (gate.closed()) return;
            Planes.Advice advice = Planes.advise(nv21,w,h);
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            if (!new YuvImage(nv21, ImageFormat.NV21, w, h, null)
                .compressToJpeg(new Rect(0,0,w,h), 95, bytes)) throw new IllegalArgumentException();
            Archive.Frame frame = new Archive.Frame(eye,image.getTimestamp(),w,h,calibration,bytes.toByteArray());
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inSampleSize = 2;
            Bitmap preview = BitmapFactory.decodeByteArray(frame.jpeg(),0,frame.jpeg().length,options);
            if (preview == null) throw new IllegalArgumentException();
            main.post(() -> {
                if (gate.closed()) return;
                close();
                listener.review(frame, preview, advice);
            });
        } catch (RuntimeException e) { main.post(this::fail); }
    }

    private void fail() {
        if (gate.closed()) return;
        close();
        listener.failed();
    }

    void close() {
        if (gate.closed()) return;
        gate.close();
        main.removeCallbacks(timeout);
        if (session != null) session.close();
        if (device != null) device.close();
        if (reader != null) worker.post(reader::close);
    }
}

package com.sloopworks.landform.capture;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.MediaStore;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.IOException;
import java.io.OutputStream;

public final class MainActivity extends Activity implements CameraShot.Listener {
    private static final String HEADSET = "horizonos.permission.HEADSET_CAMERA";
    private final HandlerThread thread = new HandlerThread("keyframes");
    private final Archive draft = new Archive(Runtime.getRuntime().maxMemory()/3);
    private Handler worker;
    private CameraShot shot;
    private Archive.Frame candidate;
    private boolean armed, saving;
    private TextView status, count;
    private CheckBox agreement;
    private Button start, stop, undo, clear, export, guide;
    private ImageView preview;
    private ScrollView panel;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        thread.start();
        worker = new Handler(thread.getLooper());
        panel = new ScrollView(this);
        panel.setBackgroundColor(0xff102724);
        LinearLayout body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(26),dp(18),dp(26),dp(26));
        panel.addView(body);
        LinearLayout header = row(body);
        TextView title = text(header,R.string.title,27);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        title.setLayoutParams(new LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,2));
        guide = button(header,R.string.guide,v -> showGuide());
        count = text(body,R.string.count,16);
        status = text(body,R.string.off,19);
        status.setTextColor(0xff9ce7bd);
        preview = new ImageView(this);
        preview.setContentDescription(getString(R.string.preview));
        preview.setScaleType(ImageView.ScaleType.FIT_CENTER);
        body.addView(preview,ViewGroup.LayoutParams.MATCH_PARENT,dp(195));
        LinearLayout actions = row(body);
        start = button(actions,R.string.start,v -> primary());
        stop = button(actions,R.string.stop,v -> reset(R.string.off));
        agreement = new CheckBox(this);
        agreement.setText(R.string.consent);
        agreement.setTextSize(17);
        agreement.setTextColor(0xffeefff4);
        agreement.setPadding(dp(9),dp(10),dp(4),dp(10));
        agreement.setOnCheckedChangeListener((v,checked) -> refresh());
        body.addView(agreement);
        text(body,R.string.intro,16).setTextColor(0xfff5d99a);
        text(body,R.string.privacy,16);
        text(body,R.string.disclosure,15);
        LinearLayout files = row(body);
        undo = button(files,R.string.undo,v -> { draft.undo(); reset(R.string.off); });
        clear = button(files,R.string.clear,v -> confirmClear());
        export = button(files,R.string.export,v -> confirmExport());
        setContentView(panel);
        refresh();
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private TextView text(LinearLayout body, int id, int sp) {
        TextView view = new TextView(this);
        view.setText(id);
        view.setTextSize(sp);
        view.setTextColor(0xffe7f5ef);
        view.setPadding(0,dp(4),0,dp(7));
        body.addView(view);
        return view;
    }

    private LinearLayout row(LinearLayout body) {
        LinearLayout row = new LinearLayout(this);
        body.addView(row);
        return row;
    }

    private Button button(LinearLayout row, int id, View.OnClickListener action) {
        Button b = new Button(this);
        b.setText(id);
        b.setTextSize(17);
        b.setAllCaps(false);
        b.setMinHeight(dp(56));
        b.setOnClickListener(action);
        row.addView(b,new LinearLayout.LayoutParams(0,ViewGroup.LayoutParams.WRAP_CONTENT,1));
        return b;
    }

    private void refresh() {
        Panel controls = Panel.controls(shot != null, armed, candidate != null, saving,
            agreement.isChecked(), draft.size() > 0, draft.full());
        count.setText(getString(R.string.count,draft.size(),draft.bytes()/1048576.0));
        agreement.setVisibility(controls.idle() ? View.VISIBLE : View.GONE);
        preview.setVisibility(candidate == null ? View.GONE : View.VISIBLE);
        start.setText(candidate != null ? R.string.keep : shot != null ? R.string.shutter : R.string.start);
        guide.setEnabled(controls.idle());
        start.setEnabled(controls.primary());
        stop.setText(candidate != null ? R.string.discard : R.string.stop);
        stop.setEnabled(controls.cancel());
        undo.setEnabled(controls.files());
        clear.setEnabled(controls.files());
        export.setEnabled(controls.files());
    }

    private boolean allowed() {
        return checkSelfPermission(HEADSET)==PackageManager.PERMISSION_GRANTED
            && checkSelfPermission(Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED;
    }

    private void primary() {
        if (saving || !hasWindowFocus()) return;
        if (candidate != null) {
            reset(draft.add(candidate) ? R.string.off : R.string.reject);
        } else if (shot != null && armed) {
            if (!allowed()) { reset(R.string.grant_error); return; }
            armed = false;
            status.setText(R.string.busy);
            refresh();
            shot.shutter();
        } else if (shot == null && agreement.isChecked() && !draft.full()) {
            if (!allowed()) {
                agreement.setChecked(false);
                requestPermissions(new String[]{Manifest.permission.CAMERA,HEADSET},1);
                return;
            }
            status.setText(R.string.opening);
            shot = new CameraShot(worker,this);
            refresh();
            panel.scrollTo(0,0);
            shot.arm(this);
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request,permissions,results);
        if (request == 1) reset(allowed() ? R.string.grant_ok : R.string.grant_error);
    }

    @Override public void ready() {
        armed = true;
        status.setText(R.string.ready);
        refresh();
    }

    @Override public void review(Archive.Frame frame, Bitmap image, Planes.Advice advice) {
        shot = null;
        if (!hasWindowFocus() || !allowed()) { reset(R.string.off); return; }
        candidate = frame;
        preview.setImageBitmap(image);
        String prompt = getString(R.string.review,frame.eye(),frame.width(),frame.height());
        int hint = switch (advice) {
            case DARK -> R.string.dark;
            case BRIGHT -> R.string.bright;
            case LOW_DETAIL -> R.string.low_detail;
            case REVIEW -> R.string.compare;
        };
        status.setText(getString(R.string.review_hint,prompt,getString(hint)));
        refresh();
        panel.scrollTo(0,0);
    }

    @Override public void failed() { reset(R.string.shot_error); }

    private void reset(int message) {
        if (shot != null) shot.close();
        shot = null;
        armed = false;
        candidate = null;
        preview.setImageDrawable(null);
        agreement.setChecked(false);
        status.setText(message);
        refresh();
    }

    private void showGuide() {
        agreement.setChecked(false);
        ScrollView scroll = new ScrollView(this);
        LinearLayout steps = new LinearLayout(this);
        steps.setOrientation(LinearLayout.VERTICAL);
        steps.setPadding(dp(24),dp(10),dp(24),dp(12));
        scroll.addView(steps);
        int[][] cards = {{R.string.step1,R.string.check}, {R.string.step2,R.string.permission},
            {R.string.step3,R.string.position}, {R.string.step4,R.string.inspect},
            {R.string.step5,R.string.transfer}};
        for (int[] card : cards) {
            text(steps,card[0],19).setTextColor(0xff9ce7bd);
            text(steps,card[1],16);
        }
        new AlertDialog.Builder(this).setTitle(R.string.guide_title).setView(scroll)
            .setPositiveButton(android.R.string.ok,null).show();
    }

    private void confirmClear() {
        new AlertDialog.Builder(this).setMessage(R.string.clear_prompt)
            .setNegativeButton(android.R.string.cancel,null)
            .setPositiveButton(R.string.clear,(dialog,which) -> {
                draft.clear();
                reset(R.string.off);
            }).show();
    }

    private void confirmExport() {
        new AlertDialog.Builder(this).setTitle(R.string.export_title)
            .setMessage(R.string.export_prompt)
            .setNegativeButton(android.R.string.cancel,null)
            .setPositiveButton(R.string.export,(dialog,which) -> {
                saving = true;
                reset(R.string.exporting);
                panel.scrollTo(0,0);
                worker.post(() -> {
                    boolean ok = saveLocal(getContentResolver());
                    runOnUiThread(() -> {
                        saving = false;
                        if (!isDestroyed()) reset(ok ? R.string.exported : R.string.export_error);
                    });
                });
            }).show();
    }

    private boolean saveLocal(ContentResolver resolver) {
        Uri target = null;
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME,"Landform-keyframes.zip");
            values.put(MediaStore.Downloads.MIME_TYPE,"application/zip");
            values.put(MediaStore.Downloads.RELATIVE_PATH,Environment.DIRECTORY_DOWNLOADS + "/Landform");
            values.put(MediaStore.Downloads.IS_PENDING,1);
            target = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI,values);
            if (target == null) return false;
            try (OutputStream out = resolver.openOutputStream(target,"w")) {
                if (out == null) throw new IOException();
                draft.write(out);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING,0);
            if (resolver.update(target,values,null,null)!=1) throw new IOException();
            return true;
        } catch (IOException | RuntimeException e) {
            if (target != null) {
                try { resolver.delete(target,null,null); }
                catch (RuntimeException ignored) { /* A pending item remains hidden until expiry. */ }
            }
            return false;
        }
    }

    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused && (shot != null || candidate != null)) reset(R.string.off);
    }

    @Override protected void onPause() {
        if (!saving) reset(R.string.off);
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (shot != null) shot.close();
        thread.quitSafely();
        super.onDestroy();
    }
}

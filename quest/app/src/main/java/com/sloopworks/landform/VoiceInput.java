package com.sloopworks.landform;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import java.util.ArrayList;

/** One tap, one local recognition. Only allowlisted events cross to the OpenXR thread. */
final class VoiceInput {
    static final int PERMISSION = 401;
    private static final long LIMIT_MS = 10_000;
    private final Activity activity;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final VoiceEvents events = new VoiceEvents();
    private int listening;
    private SpeechRecognizer recognizer;
    private boolean active, asking;
    private String permissionNotice;
    private final Runnable timeout = () -> finish("retry");

    VoiceInput(Activity activity) {
        this.activity = activity;
    }

    // OpenXR can lose focus without the Android activity pausing. Invalidate any
    // queued start and any pending command before posting cleanup to the UI.
    void cancel() {
        events.invalidate();
        main.post(() -> {
            release();
            if (active) status();
        });
    }

    void listen() {
        int request = events.epoch();
        main.post(() -> {
            if (active && request == events.epoch() && recognizer == null && !asking) start(request);
        });
    }

    String poll() {
        return events.poll();
    }

    // All Android recognizer calls and listener callbacks stay on the main thread.
    void resume() {
        active = true;
        status();
    }

    void pause() {
        active = false;
        events.invalidate();
        release();
    }

    private boolean supported() {
        try {
            return activity.getPackageManager().hasSystemFeature(PackageManager.FEATURE_MICROPHONE)
                && SpeechRecognizer.isOnDeviceRecognitionAvailable(activity);
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    private void status() {
        int request = events.epoch();
        if (!supported()) events.send(request, "unavailable");
        else if (asking) events.send(request, "permission");
        else if (permissionNotice != null) events.send(request, permitted() ? "granted" : "denied");
        else events.send(request, "ready");
    }

    private boolean permitted() {
        return activity.checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    void permissionResult(boolean granted) {
        asking = false;
        // A system prompt can interrupt XR. Never resume recording automatically.
        permissionNotice = granted ? "granted" : "denied";
        if (active) events.send(events.epoch(), permissionNotice);
    }

    private void start(int request) {
        listening = request;
        permissionNotice = null;
        if (!supported()) {
            events.send(request, "unavailable");
            return;
        }
        try {
            if (!permitted()) {
                asking = true;
                events.send(request, "permission");
                activity.requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, PERMISSION);
                return;
            }
            // A general recognizer can ignore EXTRA_PREFER_OFFLINE. Never fall back to it.
            recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(activity);
            recognizer.setRecognitionListener(new Listener(request, recognizer));
            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false)
                .putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            if (request != events.epoch()) {
                release();
                return;
            }
            events.send(request, "listening");
            main.postDelayed(timeout, LIMIT_MS);
            recognizer.startListening(intent);
        } catch (RuntimeException failure) {
            asking = false;
            finish(failure instanceof SecurityException ? "denied" : "unavailable");
        }
    }

    private void finish(String result) {
        release();
        if (active) events.send(listening, result);
    }

    private void release() {
        main.removeCallbacks(timeout);
        SpeechRecognizer previous = recognizer;
        recognizer = null;
        if (previous == null) return;
        // The system service may have exited. Always attempt both cleanup steps.
        try { previous.cancel(); } catch (RuntimeException disconnected) { }
        try { previous.destroy(); } catch (RuntimeException disconnected) { }
    }

    private final class Listener implements RecognitionListener {
        private final int request;
        private final SpeechRecognizer owner;

        Listener(int request, SpeechRecognizer owner) {
            this.request = request;
            this.owner = owner;
        }

        private boolean current() {
            return active && request == events.epoch() && recognizer == owner;
        }

        @Override public void onResults(Bundle results) {
            if (!current()) return;
            ArrayList<String> matches = results == null ? null
                : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
            String intent = VoiceCommands.parse(matches == null || matches.isEmpty() ? null : matches.get(0));
            if (current()) finish(intent);
        }

        @Override public void onError(int code) {
            if (!current()) return;
            if (code == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) finish("denied");
            else if (code == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED
                    || code == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE
                    || code == SpeechRecognizer.ERROR_NETWORK
                    || code == SpeechRecognizer.ERROR_NETWORK_TIMEOUT) finish("unavailable");
            else finish("retry");
        }

        @Override public void onReadyForSpeech(Bundle params) {}
        @Override public void onBeginningOfSpeech() {}
        @Override public void onRmsChanged(float rms) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() {}
        @Override public void onPartialResults(Bundle partial) {}
        @Override public void onEvent(int type, Bundle params) {}
    }
}

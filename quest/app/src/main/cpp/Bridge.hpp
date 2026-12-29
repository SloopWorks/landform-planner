#pragma once
#include "World.hpp"
#include <GLES3/gl3.h>
#include <android/bitmap.h>
#include <android/log.h>
#include <jni.h>
#include <stdexcept>
#define LFLOG(...) __android_log_print(ANDROID_LOG_INFO, "Landform", __VA_ARGS__)

namespace land {
struct Bridge {
    JNIEnv* env;
    jobject activity;
    JavaVM* vm;
    jmethodID state, display, snapshot, scene, image, label, command, revokePhoto;
    jmethodID listenAction, cancelAction, voiceEvent, seenGuide, doneGuide, getLayout, setLayout;
    jmethodID openSiteAction, siteData;
    void check() {
        if (env->ExceptionCheck()) {
            env->ExceptionClear();
            throw std::runtime_error("Activity bridge failed");
        }
    }
    Bridge(JNIEnv* e, jobject activity) : env(e), activity(activity) {
        env->GetJavaVM(&vm);
        auto c = env->GetObjectClass(activity);
        state = env->GetMethodID(c, "stateXR", "()I");
        display = env->GetMethodID(c, "displayXR", "(JJ)Z");
        snapshot = env->GetMethodID(c, "snapshotXR", "(J)[B");
        scene = env->GetMethodID(c, "sceneXR", "(J)[B");
        image = env->GetMethodID(c, "imageXR", "()Landroid/graphics/Bitmap;");
        label = env->GetMethodID(c, "labelXR", "([B)Landroid/graphics/Bitmap;");
        revokePhoto = env->GetMethodID(c, "interruptPhotoXR", "()V");
        command = env->GetMethodID(c, "commandXR", "([BI)Z");
        openSiteAction = env->GetMethodID(c, "openSiteXR", "()V");
        siteData = env->GetMethodID(c, "siteXR", "()[B");
        listenAction = env->GetMethodID(c, "listenXR", "()V");
        cancelAction = env->GetMethodID(c, "cancelVoiceXR", "()V");
        voiceEvent = env->GetMethodID(c, "voiceXR", "()Ljava/lang/String;");
        seenGuide = env->GetMethodID(c, "guideSeenXR", "(I)Z");
        doneGuide = env->GetMethodID(c, "guideDoneXR", "(I)V");
        getLayout = env->GetMethodID(c, "layoutXR", "()[F");
        setLayout = env->GetMethodID(c, "saveLayoutXR", "([F)V");
        env->DeleteLocalRef(c);
        check();
    }
    void listen() {
        env->CallVoidMethod(activity, listenAction);
        check();
    }
    void openSite() {
        env->CallVoidMethod(activity, openSiteAction);
        check();
    }
    optional<string> site() { return copy((jbyteArray)env->CallObjectMethod(activity, siteData)); }
    void cancelVoice() {
        env->CallVoidMethod(activity, cancelAction);
        check();
    }
    string voice() {
        // Only ASCII command IDs and status codes. No audio or transcripts.
        auto result = static_cast<jstring>(env->CallObjectMethod(activity, voiceEvent));
        check();
        if (!result)
            return {};
        const char* chars = env->GetStringUTFChars(result, nullptr);
        check();
        string event(chars);
        env->ReleaseStringUTFChars(result, chars);
        env->DeleteLocalRef(result);
        return event;
    }
    PanelLayout readLayout() {
        auto raw = static_cast<jfloatArray>(env->CallObjectMethod(activity, getLayout));
        check();
        if (!raw)
            return {};
        PanelLayout::Values values{};
        if (env->GetArrayLength(raw) == jsize(values.size()))
            env->GetFloatArrayRegion(raw, 0, values.size(), values.data());
        env->DeleteLocalRef(raw);
        check();
        return PanelLayout::restore(values);
    }
    void saveLayout(const PanelLayout& layout) {
        const auto values = layout.values();
        auto raw = env->NewFloatArray(values.size());
        check();
        env->SetFloatArrayRegion(raw, 0, values.size(), values.data());
        check();
        env->CallVoidMethod(activity, setLayout, raw);
        env->DeleteLocalRef(raw);
        check();
    }
    bool guideSeen(int edition) {
        bool seen = env->CallBooleanMethod(activity, seenGuide, jint(edition));
        check();
        return seen;
    }
    void guideDone(int edition) {
        env->CallVoidMethod(activity, doneGuide, jint(edition));
        check();
    }
    int lifecycle() {
        int s = env->CallIntMethod(activity, state);
        check();
        return s;
    }
    bool canDisplay(const World& world) {
        bool allowed =
            env->CallBooleanMethod(activity, display, jlong(world.sceneVersion), jlong(world.version));
        check();
        return allowed;
    }
    optional<string> read(jmethodID method, long long version) {
        return copy((jbyteArray)env->CallObjectMethod(activity, method, jlong(version)));
    }
    optional<string> copy(jbyteArray data) {
        check();
        if (!data)
            return {};
        string raw(env->GetArrayLength(data), ' ');
        env->GetByteArrayRegion(data, 0, raw.size(), reinterpret_cast<jbyte*>(raw.data()));
        env->DeleteLocalRef(data);
        check();
        return raw;
    }
    jbyteArray bytes(const Json& data) {
        string text = data.dump();
        auto raw = env->NewByteArray(text.size());
        check();
        env->SetByteArrayRegion(raw, 0, text.size(), reinterpret_cast<const jbyte*>(text.data()));
        check();
        return raw;
    }
    void interruptPhoto() {
        env->CallVoidMethod(activity, revokePhoto);
        check();
    }
    bool send(const Json& data) {
        // Classify before serialization. The Android UI and XR threads never parse commands.
        int fields = 0;
        if (data.at("op") == "cursor")
            fields = 1;
        else if (data.at("op") == "live" && data.at("type") == "motion")
            fields = (data.contains("view") ? 2 : 0) | (data.contains("sketch") ? 4 : 0);
        auto raw = bytes(data);
        bool accepted = env->CallBooleanMethod(activity, command, raw, jint(fields));
        env->DeleteLocalRef(raw);
        check();
        return accepted;
    }
    bool texture(GLuint id, const Json* info = nullptr) {
        jobject bmp;
        if (info) {
            auto raw = bytes(*info);
            bmp = env->CallObjectMethod(activity, label, raw);
            env->DeleteLocalRef(raw);
        } else
            bmp = env->CallObjectMethod(activity, image);
        check();
        if (!bmp)
            return false;
        AndroidBitmapInfo b{};
        void* pixels = nullptr;
        if (AndroidBitmap_getInfo(env, bmp, &b) != 0 || b.format != ANDROID_BITMAP_FORMAT_RGBA_8888 ||
            AndroidBitmap_lockPixels(env, bmp, &pixels) != 0) {
            env->DeleteLocalRef(bmp);
            check();
            return false;
        }
        glBindTexture(GL_TEXTURE_2D, id);
        glPixelStorei(GL_UNPACK_ROW_LENGTH, b.stride / 4);
        glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA8, b.width, b.height, 0, GL_RGBA, GL_UNSIGNED_BYTE, pixels);
        glPixelStorei(GL_UNPACK_ROW_LENGTH, 0);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_WRAP_T, GL_CLAMP_TO_EDGE);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MAG_FILTER, GL_LINEAR);
        glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, info ? GL_LINEAR : GL_LINEAR_MIPMAP_LINEAR);
        if (!info)
            glGenerateMipmap(GL_TEXTURE_2D);
        AndroidBitmap_unlockPixels(env, bmp);
        env->DeleteLocalRef(bmp);
        return true;
    }
};
} // namespace land

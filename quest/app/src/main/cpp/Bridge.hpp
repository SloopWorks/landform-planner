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
    jmethodID state, display, snapshot, scene, image, label, command;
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
        command = env->GetMethodID(c, "commandXR", "([B)V");
        env->DeleteLocalRef(c);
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
        auto data = (jbyteArray)env->CallObjectMethod(activity, method, jlong(version));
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
    void send(const Json& data) {
        auto raw = bytes(data);
        env->CallVoidMethod(activity, command, raw);
        env->DeleteLocalRef(raw);
        check();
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

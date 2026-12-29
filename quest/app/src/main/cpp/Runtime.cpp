#include "Renderer.hpp"
#include <EGL/egl.h>
#include <EGL/eglext.h>
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>
#include <thread>
#include <cstring>

namespace land {
using namespace std::chrono_literals;
constexpr XrPosef identity = {{0, 0, 0, 1}, {0, 0, 0}};
constexpr auto stereo = XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO;
static void require(bool ok, const char* reason) {
    if (!ok) {
        LFLOG("Failed: %s", reason);
        throw std::runtime_error(reason);
    }
}
static void verify(XrResult result, const char* call) {
    if (XR_FAILED(result)) {
        LFLOG("OpenXR: %s returned %d", call, result);
        throw std::runtime_error("OpenXR");
    }
}
#define CHECK(x) verify((x), #x)
template <typename T> static T function(XrInstance instance, const char* name) {
    PFN_xrVoidFunction f{};
    CHECK(xrGetInstanceProcAddr(instance, name, &f));
    return reinterpret_cast<T>(f);
}
static V point(XrVector3f p) {
    return {p.x, p.y, p.z};
}
static V rotate(XrQuaternionf q, V p) {
    V u{q.x, q.y, q.z};
    return p + cross(u, cross(u, p) + p * q.w) * 2;
}

struct Context {
    EGLDisplay display = EGL_NO_DISPLAY;
    EGLConfig config{};
    EGLSurface surface = EGL_NO_SURFACE;
    EGLContext context = EGL_NO_CONTEXT;
    void init() {
        display = eglGetDisplay(EGL_DEFAULT_DISPLAY);
        require(eglInitialize(display, nullptr, nullptr), "eglInitialize");
        EGLint attr[] = {EGL_RED_SIZE,
                         8,
                         EGL_GREEN_SIZE,
                         8,
                         EGL_BLUE_SIZE,
                         8,
                         EGL_ALPHA_SIZE,
                         8,
                         EGL_RENDERABLE_TYPE,
                         EGL_OPENGL_ES3_BIT_KHR,
                         EGL_SURFACE_TYPE,
                         EGL_PBUFFER_BIT | EGL_WINDOW_BIT,
                         EGL_NONE};
        EGLint count = 0;
        require(eglChooseConfig(display, attr, &config, 1, &count) && count > 0, "eglChooseConfig");
        EGLint opts[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
        context = eglCreateContext(display, config, EGL_NO_CONTEXT, opts);
        EGLint size[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
        surface = eglCreatePbufferSurface(display, config, size);
        require(context && surface && eglMakeCurrent(display, surface, surface, context), "eglMakeCurrent");
        LFLOG("Graphics %s", glGetString(GL_VERSION));
    }
    ~Context() {
        if (display) {
            eglMakeCurrent(display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
            if (context)
                eglDestroyContext(display, context);
            if (surface)
                eglDestroySurface(display, surface);
            eglTerminate(display);
        }
    }
};

struct Eye {
    XrSwapchain chain{};
    int width{}, height{};
    GLuint depth{};
    vector<GLuint> targets;
    void init(XrSession session, XrViewConfigurationView info, int64_t format) {
        width = info.recommendedImageRectWidth;
        height = info.recommendedImageRectHeight;
        XrSwapchainCreateInfo create{XR_TYPE_SWAPCHAIN_CREATE_INFO};
        create.format = format;
        create.usageFlags = XR_SWAPCHAIN_USAGE_COLOR_ATTACHMENT_BIT | XR_SWAPCHAIN_USAGE_SAMPLED_BIT;
        create.faceCount = create.arraySize = create.mipCount = create.sampleCount = 1;
        create.width = width;
        create.height = height;
        CHECK(xrCreateSwapchain(session, &create, &chain));
        uint32_t count = 0;
        CHECK(xrEnumerateSwapchainImages(chain, 0, &count, nullptr));
        vector<XrSwapchainImageOpenGLESKHR> images(count, {XR_TYPE_SWAPCHAIN_IMAGE_OPENGL_ES_KHR});
        CHECK(xrEnumerateSwapchainImages(chain, count, &count, (XrSwapchainImageBaseHeader*)images.data()));
        glGenRenderbuffers(1, &depth);
        glBindRenderbuffer(GL_RENDERBUFFER, depth);
        glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT24, width, height);
        targets.resize(count);
        glGenFramebuffers(count, targets.data());
        for (uint32_t i = 0; i < count; ++i) {
            glBindFramebuffer(GL_FRAMEBUFFER, targets[i]);
            glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, images[i].image, 0);
            glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, depth);
            require(glCheckFramebufferStatus(GL_FRAMEBUFFER) == GL_FRAMEBUFFER_COMPLETE,
                    "swapchain framebuffer");
        }
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
    }
    void paint(Renderer& renderer, const XrView& view, XrCompositionLayerProjectionView& output) {
        XrSwapchainImageAcquireInfo acquire{XR_TYPE_SWAPCHAIN_IMAGE_ACQUIRE_INFO};
        uint32_t index;
        CHECK(xrAcquireSwapchainImage(chain, &acquire, &index));
        XrSwapchainImageWaitInfo wait{XR_TYPE_SWAPCHAIN_IMAGE_WAIT_INFO};
        wait.timeout = XR_INFINITE_DURATION;
        CHECK(xrWaitSwapchainImage(chain, &wait));
        glBindFramebuffer(GL_FRAMEBUFFER, targets.at(index));
        auto q = view.pose.orientation;
        auto f = view.fov;
        auto camera = Matrix::view(point(view.pose.position), rotate(q, {1, 0, 0}), rotate(q, up),
                                   rotate(q, {0, 0, 1}));
        renderer.draw(Matrix::projection(f.angleLeft, f.angleRight, f.angleDown, f.angleUp) * camera, width,
                      height);
        const GLenum transient[] = {GL_DEPTH_ATTACHMENT};
        glInvalidateFramebuffer(GL_FRAMEBUFFER, 1, transient);
        glBindFramebuffer(GL_FRAMEBUFFER, 0);
        glFlush();
        XrSwapchainImageReleaseInfo release{XR_TYPE_SWAPCHAIN_IMAGE_RELEASE_INFO};
        CHECK(xrReleaseSwapchainImage(chain, &release));
        output = {XR_TYPE_COMPOSITION_LAYER_PROJECTION_VIEW};
        output.pose = view.pose;
        output.fov = view.fov;
        output.subImage = {chain, {{0, 0}, {width, height}}, 0};
    }
    void close() {
        if (depth)
            glDeleteRenderbuffers(1, &depth);
        if (!targets.empty())
            glDeleteFramebuffers(targets.size(), targets.data());
        if (chain)
            xrDestroySwapchain(chain);
    }
};
struct Controls {
    struct Hand {
        XrAction aim{}, trigger{}, stick{}, primary{}, secondary{};
        XrSpace space{};
        TouchTrigger select;
    };
    Hand hands[2]{};
    XrActionSet set{};
    XrInstance instance{};
    XrSession session{};
    XrHandTrackerEXT trackers[2]{};
    HandGestures gestures[2];
    void cancelGestures() {
        for (auto& hand : gestures)
            hand.cancel();
    }
    PFN_xrLocateHandJointsEXT locateHand{};
    PFN_xrDestroyHandTrackerEXT destroyHand{};
    void setupHands() {
        auto create = function<PFN_xrCreateHandTrackerEXT>(instance, "xrCreateHandTrackerEXT");
        locateHand = function<PFN_xrLocateHandJointsEXT>(instance, "xrLocateHandJointsEXT");
        destroyHand = function<PFN_xrDestroyHandTrackerEXT>(instance, "xrDestroyHandTrackerEXT");
        for (int i = 0; i < 2; i++) {
            XrHandTrackerCreateInfoEXT info{XR_TYPE_HAND_TRACKER_CREATE_INFO_EXT};
            info.hand = i ? XR_HAND_RIGHT_EXT : XR_HAND_LEFT_EXT;
            info.handJointSet = XR_HAND_JOINT_SET_DEFAULT_EXT;
            if (XR_FAILED(create(session, &info, &trackers[i])))
                trackers[i] = XR_NULL_HANDLE;
        }
        LFLOG("Hand aim available: %d", trackers[0] != nullptr && trackers[1] != nullptr);
    }
    void sampleHands(Inputs& input, XrSpace origin, XrTime time, float dt) {
        for (int i = 0; i < 2; i++) {
            if (!trackers[i])
                continue;
            XrHandJointsLocateInfoEXT info{XR_TYPE_HAND_JOINTS_LOCATE_INFO_EXT};
            info.baseSpace = origin;
            info.time = time;
            XrHandJointLocationEXT joints[XR_HAND_JOINT_COUNT_EXT]{};
            XrHandTrackingAimStateFB aim{XR_TYPE_HAND_TRACKING_AIM_STATE_FB};
            XrHandJointLocationsEXT positions{XR_TYPE_HAND_JOINT_LOCATIONS_EXT, &aim};
            positions.jointCount = XR_HAND_JOINT_COUNT_EXT;
            positions.jointLocations = joints;
            constexpr auto system =
                XR_HAND_TRACKING_AIM_SYSTEM_GESTURE_BIT_FB | XR_HAND_TRACKING_AIM_MENU_PRESSED_BIT_FB;
            if (XR_FAILED(locateHand(trackers[i], &info, &positions)) || !positions.isActive ||
                !(aim.status & XR_HAND_TRACKING_AIM_VALID_BIT_FB) || (aim.status & system)) {
                gestures[i].cancel();
                continue;
            }
            Source side = i ? RightHand : LeftHand;
            input.pointers[side].ray =
                Ray{point(aim.aimPose.position), rotate(aim.aimPose.orientation, {0, 0, -1})};
            auto held = [&](XrHandTrackingAimFlagsFB bit) { return (aim.status & bit) != 0; };
            // Measure the fingers themselves, not the moving projection on the terrain.
            const auto& tip = joints[XR_HAND_JOINT_INDEX_TIP_EXT];
            const auto& thumb = joints[XR_HAND_JOINT_THUMB_TIP_EXT];
            // Fingertips can occlude each other in a pinch. Use their valid
            // joint estimates only while this hand has a tracked position.
            auto palm = joints[XR_HAND_JOINT_PALM_EXT].locationFlags;
            optional<V> grip;
            if ((tip.locationFlags & thumb.locationFlags & XR_SPACE_LOCATION_POSITION_VALID_BIT) &&
                ((palm | tip.locationFlags | thumb.locationFlags) & XR_SPACE_LOCATION_POSITION_TRACKED_BIT))
                grip = (point(tip.pose.position) + point(thumb.pose.position)) * .5f;
            gestures[i].sample(input, side,
                               {held(XR_HAND_TRACKING_AIM_INDEX_PINCHING_BIT_FB),
                                held(XR_HAND_TRACKING_AIM_MIDDLE_PINCHING_BIT_FB),
                                held(XR_HAND_TRACKING_AIM_RING_PINCHING_BIT_FB),
                                held(XR_HAND_TRACKING_AIM_LITTLE_PINCHING_BIT_FB)},
                               dt, grip);
        }
    }
    vector<XrActionSuggestedBinding> bindings;
    XrPath path(const string& name) {
        XrPath p{};
        CHECK(xrStringToPath(instance, name.c_str(), &p));
        return p;
    }
    void init(XrInstance xr, XrSession s) {
        instance = xr;
        session = s;
        XrActionSetCreateInfo ci{XR_TYPE_ACTION_SET_CREATE_INFO};
        std::strcpy(ci.actionSetName, "planning");
        std::strcpy(ci.localizedActionSetName, "Planning");
        CHECK(xrCreateActionSet(instance, &ci, &set));
        for (int i = 0; i < 2; ++i) {
            string side = i ? "right" : "left";
            auto action = [&](string key, string component, XrActionType type) {
                XrActionCreateInfo info{XR_TYPE_ACTION_CREATE_INFO};
                string name = side + "_" + key;
                std::strcpy(info.actionName, name.c_str());
                std::strcpy(info.localizedActionName, name.c_str());
                info.actionType = type;
                XrAction a{};
                CHECK(xrCreateAction(set, &info, &a));
                bindings.push_back({a, path("/user/hand/" + side + "/input/" + component)});
                return a;
            };
            auto& h = hands[i];
            h.aim = action("aim", "aim/pose", XR_ACTION_TYPE_POSE_INPUT);
            h.trigger = action("trigger", "trigger/value", XR_ACTION_TYPE_FLOAT_INPUT);
            h.stick = action("stick", "thumbstick", XR_ACTION_TYPE_VECTOR2F_INPUT);
            h.primary = action("primary", i ? "a/click" : "x/click", XR_ACTION_TYPE_BOOLEAN_INPUT);
            h.secondary = action("secondary", i ? "b/click" : "y/click", XR_ACTION_TYPE_BOOLEAN_INPUT);
        }
        XrInteractionProfileSuggestedBinding profile{XR_TYPE_INTERACTION_PROFILE_SUGGESTED_BINDING};
        profile.interactionProfile = path("/interaction_profiles/oculus/touch_controller");
        profile.countSuggestedBindings = bindings.size();
        profile.suggestedBindings = bindings.data();
        CHECK(xrSuggestInteractionProfileBindings(instance, &profile));
        XrSessionActionSetsAttachInfo attach{XR_TYPE_SESSION_ACTION_SETS_ATTACH_INFO};
        attach.countActionSets = 1;
        attach.actionSets = &set;
        CHECK(xrAttachSessionActionSets(session, &attach));
        for (auto& h : hands) {
            XrActionSpaceCreateInfo info{XR_TYPE_ACTION_SPACE_CREATE_INFO};
            info.action = h.aim;
            info.poseInActionSpace = identity;
            CHECK(xrCreateActionSpace(session, &info, &h.space));
        }
    }
    void sample(Inputs& input, XrSpace origin, XrTime time, float dt) {
        XrActiveActionSet activeSet{set, XR_NULL_PATH};
        XrActionsSyncInfo sync{XR_TYPE_ACTIONS_SYNC_INFO};
        sync.countActiveActionSets = 1;
        sync.activeActionSets = &activeSet;
        if (xrSyncActions(session, &sync) != XR_SUCCESS) {
            cancelGestures();
            return;
        }
        auto button = [&](XrAction action) {
            XrActionStateGetInfo get{XR_TYPE_ACTION_STATE_GET_INFO};
            get.action = action;
            XrActionStateBoolean state{XR_TYPE_ACTION_STATE_BOOLEAN};
            CHECK(xrGetActionStateBoolean(session, &get, &state));
            return state.isActive && state.changedSinceLastSync && state.currentState;
        };
        input.menu = button(hands[1].primary);
        input.back = button(hands[1].secondary);
        input.finish = button(hands[0].primary);
        input.reset = button(hands[0].secondary);
        for (int i = 0; i < 2; i++) {
            auto& pointer = input.pointers[i ? RightTouch : LeftTouch];
            auto& h = hands[i];
            XrActionStateGetInfo get{XR_TYPE_ACTION_STATE_GET_INFO};
            get.action = h.stick;
            XrActionStateVector2f stick{XR_TYPE_ACTION_STATE_VECTOR2F};
            CHECK(xrGetActionStateVector2f(session, &get, &stick));
            if (stick.isActive) {
                if (i) {
                    input.turn = stick.currentState.x;
                    input.zoom = stick.currentState.y;
                } else {
                    input.east = stick.currentState.x;
                    input.north = stick.currentState.y;
                }
            }
            get.action = h.aim;
            XrActionStatePose pose{XR_TYPE_ACTION_STATE_POSE};
            CHECK(xrGetActionStatePose(session, &get, &pose));
            if (pose.isActive) {
                XrSpaceLocation loc{XR_TYPE_SPACE_LOCATION};
                constexpr auto valid = XR_SPACE_LOCATION_ORIENTATION_VALID_BIT |
                                       XR_SPACE_LOCATION_POSITION_VALID_BIT |
                                       XR_SPACE_LOCATION_POSITION_TRACKED_BIT;
                if (xrLocateSpace(h.space, origin, time, &loc) == XR_SUCCESS &&
                    (loc.locationFlags & valid) == valid)
                    pointer.ray = Ray{point(loc.pose.position), rotate(loc.pose.orientation, {0, 0, -1})};
            }
            get.action = h.trigger;
            XrActionStateFloat t{XR_TYPE_ACTION_STATE_FLOAT};
            CHECK(xrGetActionStateFloat(session, &get, &t));
            h.select.sample(pointer, t.isActive, t.currentState);
        }
        if (locateHand)
            sampleHands(input, origin, time, dt);
    }
    void close() {
        for (auto tracker : trackers)
            if (tracker)
                destroyHand(tracker);
        for (auto& h : hands)
            if (h.space)
                xrDestroySpace(h.space);
    }
};
struct Runtime {
    Context graphics;
    XrInstance instance{};
    XrSystemId system{};
    XrSession session{};
    XrSpace origin{};
    Controls controls;
    Eye eyes[2];
    XrPassthroughFB camera{};
    XrPassthroughLayerFB layer{};
    bool stage = false, srgb = false, running = false, focused = false, exiting = false, first = true;
#ifndef NDEBUG
    bool handSeen = false, pinchSeen = false, handSelected = false;
    bool pairSeen = false, tableGripSeen = false;
#endif
    PFN_xrDestroyPassthroughFB destroyCamera{};
    PFN_xrDestroyPassthroughLayerFB destroyLayer{};
    PFN_xrPassthroughStartFB start{};
    PFN_xrPassthroughPauseFB pause{};
    bool cameraActive = false;
    void initCamera() {
        auto create = function<PFN_xrCreatePassthroughFB>(instance, "xrCreatePassthroughFB");
        auto createLayer = function<PFN_xrCreatePassthroughLayerFB>(instance, "xrCreatePassthroughLayerFB");
        destroyCamera = function<PFN_xrDestroyPassthroughFB>(instance, "xrDestroyPassthroughFB");
        destroyLayer = function<PFN_xrDestroyPassthroughLayerFB>(instance, "xrDestroyPassthroughLayerFB");
        start = function<PFN_xrPassthroughStartFB>(instance, "xrPassthroughStartFB");
        pause = function<PFN_xrPassthroughPauseFB>(instance, "xrPassthroughPauseFB");
        XrPassthroughCreateInfoFB info{XR_TYPE_PASSTHROUGH_CREATE_INFO_FB};
        if (XR_FAILED(create(session, &info, &camera)))
            return;
        XrPassthroughLayerCreateInfoFB lc{XR_TYPE_PASSTHROUGH_LAYER_CREATE_INFO_FB};
        lc.passthrough = camera;
        lc.flags = XR_PASSTHROUGH_IS_RUNNING_AT_CREATION_BIT_FB;
        lc.purpose = XR_PASSTHROUGH_LAYER_PURPOSE_RECONSTRUCTION_FB;
        if (XR_FAILED(createLayer(session, &lc, &layer)))
            layer = XR_NULL_HANDLE;
    }
    void init(Bridge& bridge) {
        auto initialize = function<PFN_xrInitializeLoaderKHR>(XR_NULL_HANDLE, "xrInitializeLoaderKHR");
        XrLoaderInitInfoAndroidKHR loader{XR_TYPE_LOADER_INIT_INFO_ANDROID_KHR};
        loader.applicationVM = bridge.vm;
        loader.applicationContext = bridge.activity;
        CHECK(initialize(reinterpret_cast<XrLoaderInitInfoBaseHeaderKHR*>(&loader)));
        uint32_t n;
        CHECK(xrEnumerateInstanceExtensionProperties(nullptr, 0, &n, nullptr));
        vector<XrExtensionProperties> extensions(n, {XR_TYPE_EXTENSION_PROPERTIES});
        CHECK(xrEnumerateInstanceExtensionProperties(nullptr, n, &n, extensions.data()));
        auto available = [&](const char* name) {
            for (auto& e : extensions)
                if (!std::strcmp(e.extensionName, name))
                    return true;
            return false;
        };
        bool mr = available(XR_FB_PASSTHROUGH_EXTENSION_NAME);
        bool hands = available(XR_EXT_HAND_TRACKING_EXTENSION_NAME) &&
                     available(XR_FB_HAND_TRACKING_AIM_EXTENSION_NAME);
        vector<const char*> enabled = {XR_KHR_ANDROID_CREATE_INSTANCE_EXTENSION_NAME,
                                       XR_KHR_OPENGL_ES_ENABLE_EXTENSION_NAME};
        if (mr)
            enabled.push_back(XR_FB_PASSTHROUGH_EXTENSION_NAME);
        if (hands) {
            enabled.push_back(XR_EXT_HAND_TRACKING_EXTENSION_NAME);
            enabled.push_back(XR_FB_HAND_TRACKING_AIM_EXTENSION_NAME);
        }
        XrInstanceCreateInfoAndroidKHR android{XR_TYPE_INSTANCE_CREATE_INFO_ANDROID_KHR};
        android.applicationVM = bridge.vm;
        android.applicationActivity = bridge.activity;
        XrInstanceCreateInfo ci{XR_TYPE_INSTANCE_CREATE_INFO, &android};
        ci.enabledExtensionCount = enabled.size();
        ci.enabledExtensionNames = enabled.data();
        std::strcpy(ci.applicationInfo.applicationName, "Landform Planner");
        std::strcpy(ci.applicationInfo.engineName, "Landform");
        ci.applicationInfo.apiVersion = XR_MAKE_VERSION(1, 0, 0);
        ci.applicationInfo.applicationVersion = 1;
        CHECK(xrCreateInstance(&ci, &instance));
        XrSystemGetInfo sys{XR_TYPE_SYSTEM_GET_INFO};
        sys.formFactor = XR_FORM_FACTOR_HEAD_MOUNTED_DISPLAY;
        CHECK(xrGetSystem(instance, &sys, &system));
        auto requirements = function<PFN_xrGetOpenGLESGraphicsRequirementsKHR>(
            instance, "xrGetOpenGLESGraphicsRequirementsKHR");
        XrGraphicsRequirementsOpenGLESKHR req{XR_TYPE_GRAPHICS_REQUIREMENTS_OPENGL_ES_KHR};
        CHECK(requirements(instance, system, &req));
        graphics.init();
        XrGraphicsBindingOpenGLESAndroidKHR bind{XR_TYPE_GRAPHICS_BINDING_OPENGL_ES_ANDROID_KHR};
        bind.display = graphics.display;
        bind.config = graphics.config;
        bind.context = graphics.context;
        XrSessionCreateInfo sc{XR_TYPE_SESSION_CREATE_INFO, &bind};
        sc.systemId = system;
        CHECK(xrCreateSession(instance, &sc, &session));
        XrReferenceSpaceCreateInfo space{XR_TYPE_REFERENCE_SPACE_CREATE_INFO};
        space.poseInReferenceSpace = identity;
        space.referenceSpaceType = XR_REFERENCE_SPACE_TYPE_STAGE;
        stage = XR_SUCCEEDED(xrCreateReferenceSpace(session, &space, &origin));
        if (!stage) {
            space.referenceSpaceType = XR_REFERENCE_SPACE_TYPE_LOCAL;
            CHECK(xrCreateReferenceSpace(session, &space, &origin));
        }
        controls.init(instance, session);
        if (hands)
            controls.setupHands();
        XrViewConfigurationView sizes[2] = {{XR_TYPE_VIEW_CONFIGURATION_VIEW},
                                            {XR_TYPE_VIEW_CONFIGURATION_VIEW}};
        CHECK(xrEnumerateViewConfigurationViews(instance, system, stereo, 2, &n, sizes));
        require(n == 2, "stereo");
        CHECK(xrEnumerateSwapchainFormats(session, 0, &n, nullptr));
        vector<int64_t> formats(n);
        CHECK(xrEnumerateSwapchainFormats(session, n, &n, formats.data()));
        srgb = std::find(formats.begin(), formats.end(), GL_SRGB8_ALPHA8) != formats.end();
        for (int i = 0; i < 2; i++)
            eyes[i].init(session, sizes[i], srgb ? GL_SRGB8_ALPHA8 : GL_RGBA8);
        if (mr)
            initCamera();
        LFLOG("OpenXR stereo %dx%d per eye, stage %d, passthrough %d", eyes[0].width, eyes[0].height, stage,
              layer != nullptr);
    }
    void pauseCamera() {
        if (!cameraActive)
            return;
        pause(camera);
        cameraActive = false;
    }
    void events(Renderer& renderer, Bridge& bridge) {
        auto& world = renderer.world;
        XrEventDataBuffer data{XR_TYPE_EVENT_DATA_BUFFER};
        while (xrPollEvent(instance, &data) == XR_SUCCESS) {
            switch (data.type) {
            case XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED: {
                auto state = reinterpret_cast<XrEventDataSessionStateChanged*>(&data)->state;
                LFLOG("Session state %d", state);
                if (focused && state != XR_SESSION_STATE_FOCUSED) {
                    bridge.cancelVoice();
                    controls.cancelGestures();
                    renderer.interrupt();
                }
                focused = state == XR_SESSION_STATE_FOCUSED;
                if (state == XR_SESSION_STATE_READY && !running) {
                    XrSessionBeginInfo begin{XR_TYPE_SESSION_BEGIN_INFO};
                    begin.primaryViewConfigurationType = stereo;
                    CHECK(xrBeginSession(session, &begin));
                    running = true;
                } else if (state == XR_SESSION_STATE_STOPPING && running) {
                    pauseCamera();
                    CHECK(xrEndSession(session));
                    running = false;
                    renderer.interrupt();
                } else if (state == XR_SESSION_STATE_EXITING || state == XR_SESSION_STATE_LOSS_PENDING)
                    exiting = true;
                break;
            }
            case XR_TYPE_EVENT_DATA_PASSTHROUGH_STATE_CHANGED_FB: {
                auto flags = reinterpret_cast<XrEventDataPassthroughStateChangedFB*>(&data)->flags;
                if (flags & (XR_PASSTHROUGH_STATE_CHANGED_REINIT_REQUIRED_BIT_FB |
                             XR_PASSTHROUGH_STATE_CHANGED_NON_RECOVERABLE_ERROR_BIT_FB |
                             XR_PASSTHROUGH_STATE_CHANGED_RECOVERABLE_ERROR_BIT_FB)) {
                    pauseCamera();
                    world.disableCamera();
                }
                break;
            }
            case XR_TYPE_EVENT_DATA_INSTANCE_LOSS_PENDING:
                exiting = true;
                break;
            case XR_TYPE_EVENT_DATA_REFERENCE_SPACE_CHANGE_PENDING:
                world.reset();
                break;
            default:
                break;
            }
            data = {XR_TYPE_EVENT_DATA_BUFFER};
        }
    }
    XrTime lastDisplay{};
    void frame(Renderer& renderer, bool resumed) {
        XrFrameWaitInfo wait{XR_TYPE_FRAME_WAIT_INFO};
        XrFrameState state{XR_TYPE_FRAME_STATE};
        CHECK(xrWaitFrame(session, &wait, &state));
        XrFrameBeginInfo begin{XR_TYPE_FRAME_BEGIN_INFO};
        CHECK(xrBeginFrame(session, &begin));
        auto time = state.predictedDisplayTime;
        XrCompositionLayerPassthroughFB bg{XR_TYPE_COMPOSITION_LAYER_PASSTHROUGH_FB};
        bg.layerHandle = layer;
        XrCompositionLayerProjection projection{XR_TYPE_COMPOSITION_LAYER_PROJECTION};
        XrCompositionLayerProjectionView projected[2]{};
        const XrCompositionLayerBaseHeader* stack[2]{};
        uint32_t count = 0;
        auto& world = renderer.world;
        if (resumed && state.shouldRender) {
            XrView views[2] = {{XR_TYPE_VIEW}, {XR_TYPE_VIEW}};
            XrViewLocateInfo info{XR_TYPE_VIEW_LOCATE_INFO};
            info.viewConfigurationType = stereo;
            info.displayTime = time;
            info.space = origin;
            XrViewState tracking{XR_TYPE_VIEW_STATE};
            uint32_t n;
            CHECK(xrLocateViews(session, &info, &tracking, 2, &n, views));
            constexpr auto valid = XR_VIEW_STATE_ORIENTATION_VALID_BIT | XR_VIEW_STATE_POSITION_VALID_BIT |
                                   XR_VIEW_STATE_POSITION_TRACKED_BIT;
            if (n == 2 && (tracking.viewStateFlags & valid) == valid) {
                Inputs input{};
                input.head = (point(views[0].pose.position) + point(views[1].pose.position)) * .5f;
                input.forward = (rotate(views[0].pose.orientation, {0, 0, -1}) +
                                 rotate(views[1].pose.orientation, {0, 0, -1}))
                                    .unit();
                float dt = std::clamp(state.predictedDisplayPeriod * 1e-9f, .005f, .05f);
                if (focused)
                    controls.sample(input, origin, time, dt);
                else
                    controls.cancelGestures();
                renderer.step(input, dt, lastDisplay ? (time - lastDisplay) * 1e-9f : 0.f);
                lastDisplay = time;
#ifndef NDEBUG
                // Local one-time diagnostics only. No poses, button IDs or study data.
                if (!handSeen && (input.pointers[LeftHand].ray || input.pointers[RightHand].ray)) {
                    LFLOG("Hand pointer tracked");
                    handSeen = true;
                }
                if (!pinchSeen && (input.pointers[LeftHand].click || input.pointers[RightHand].click)) {
                    LFLOG("Index pinch detected");
                    pinchSeen = true;
                }
                if (!pairSeen && input.pointers[LeftHand].ray && input.pointers[RightHand].ray) {
                    LFLOG("Both hand pointers tracked");
                    pairSeen = true;
                }
                if (!tableGripSeen && world.holdingTable()) {
                    LFLOG("Two-hand table gesture engaged");
                    tableGripSeen = true;
                }
                if (!handSelected && world.handControlPressed) {
                    LFLOG("Hand selected a UI control");
                    handSelected = true;
                }
#endif
                if (layer && world.passthrough() != cameraActive) {
                    if (world.passthrough()) {
                        cameraActive = XR_SUCCEEDED(start(camera));
                        if (!cameraActive) {
                            LFLOG("Passthrough start unavailable");
                            world.disableCamera();
                        }
                    } else
                        pauseCamera();
                }
                if (cameraActive && world.passthrough()) {
                    stack[count++] = reinterpret_cast<XrCompositionLayerBaseHeader*>(&bg);
                    projection.layerFlags = XR_COMPOSITION_LAYER_BLEND_TEXTURE_SOURCE_ALPHA_BIT;
                }
                projection.space = origin;
                projection.viewCount = 2;
                projection.views = projected;
                for (int i = 0; i < 2; i++)
                    eyes[i].paint(renderer, views[i], projected[i]);
                stack[count++] = reinterpret_cast<XrCompositionLayerBaseHeader*>(&projection);
            } else {
                controls.cancelGestures();
                renderer.interrupt();
            }
        } else {
            controls.cancelGestures();
            pauseCamera();
            renderer.interrupt();
        }
        XrFrameEndInfo end{XR_TYPE_FRAME_END_INFO};
        end.displayTime = time;
        end.environmentBlendMode = XR_ENVIRONMENT_BLEND_MODE_OPAQUE;
        end.layerCount = count;
        end.layers = stack;
        CHECK(xrEndFrame(session, &end));
        if (first && count) {
            LFLOG("First stereo frame submitted, layers %u, GL error %u", count, glGetError());
            first = false;
        }
    }
    void run(Bridge& bridge) {
        while (bridge.lifecycle() == 0)
            std::this_thread::sleep_for(10ms);
        if (bridge.lifecycle() < 0)
            return;
        init(bridge);
        Renderer renderer(bridge, layer != nullptr, stage, srgb);
        while (!exiting) {
            events(renderer, bridge);
            int lifecycle = bridge.lifecycle();
            if (exiting || lifecycle < 0)
                break;
            if (running)
                frame(renderer, lifecycle > 0);
            else
                std::this_thread::sleep_for(10ms);
        }
    }
    ~Runtime() {
        pauseCamera();
        if (running)
            xrRequestExitSession(session);
        if (layer)
            destroyLayer(layer);
        if (camera)
            destroyCamera(camera);
        for (auto& eye : eyes)
            eye.close();
        controls.close();
        if (origin)
            xrDestroySpace(origin);
        if (session)
            xrDestroySession(session);
        if (controls.set)
            xrDestroyActionSet(controls.set);
        if (instance)
            xrDestroyInstance(instance);
    }
};
} // namespace land
extern "C" JNIEXPORT jboolean JNICALL Java_com_sloopworks_landform_MainActivity_runXR(JNIEnv* env,
                                                                                      jobject activity) {
    try {
        land::Bridge bridge(env, activity);
        land::Runtime runtime;
        runtime.run(bridge);
        return JNI_TRUE;
    } catch (const std::exception&) {
        // Exceptions can contain user-provided JSON. Record no payloads or pairing secrets.
        LFLOG("Spatial session ended unexpectedly");
        return JNI_FALSE;
    }
}

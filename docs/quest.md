# Landform on Quest 3 and 3S

The native Android app opens the public Transou terrain offline. The first view places an aerial-textured, shaded relief model about 1.2 m ahead of you. Open **View** to change scale, exaggeration, height or mode. Unsupported passthrough falls back to the VR studio. The APK is a developer build for sideloading. Treat hardware usability, field placement and performance as experimental until you have completed the headset checks below.

## First session

Use the headset in a clear, stationary space with tracking and the system boundary enabled. Aim at the surface to see the controller or hand ray, then select a point to read its elevation and a nearby visible feature. Press **A** or pinch thumb to middle finger to open the panel. The panel stays in place while you look around. Close and reopen it to bring it back in front.

| Action | Touch Plus | Hands when hand tracking is active |
| --- | --- | --- |
| Select or inspect | Trigger on either controller | Aim and pinch index to thumb |
| Open or close panel | A | Middle pinch |
| Cancel, undo last draft vertex or return from field | B | Ring pinch |
| Save a multi-vertex sketch | X or Edit → Save path | Middle pinch, then select Save path |
| Recenter and reset to a table | Y | Little finger pinch |
| Pan table | Left stick | Recenter |
| Zoom or rotate | Right stick | View → next page |
| Raise or lower | View → next page | View → next page |

- **View** switches between the passthrough tabletop and opaque VR studio. **Walk here in VR** lets you select a surface point and teleport to it at full scale. Select again to change viewpoints. Select **Aerial** to compare the image and elevation shading. Relief exaggeration only applies on the table.
- **Layers** pages through the exported geometry, including keylines, contours, runoff and available atlas features. Each headset can independently hide layers. Lines draw through terrain for planning, so a line can belong to the far side of a hill. Aerial, terrain gaps and the visibility of individual vector layers are independent.
- **Edit** cycles a short list of labels and colors. Select a pin or sketch a path on the terrain. Paths need 2–256 vertices. The app saves pins immediately and waits for confirmation to save a path. **Delete latest** asks for confirmation and selects the latest mark you may remove. Owners can remove any mark, editors can remove their own, and viewers can point. Detailed survey, grading and keyline computations stay in the browser.
- **Team** pairs with a signed-in browser. Select **Pair with phone**, open the displayed Landform address on a trusted device, and approve only the matching code. Choose a project you own or can access. Grant or revoke access on the web. Save a study on the web first if the list is empty. **Local demo** leaves a project. **Sign out** ends the headset session.

## Work together

Opening a project shares presence with its participants. Choose **Edit → Share pointer**, then select a point to send a local model coordinate to the team. Cancel pointing to clear it. Participants appear as colored, named avatars near their last shared point or above the table. The headset draws up to 12. Everyone shares the project revision, pins, sketched lines and pointers. Physical placement, camera view and layer toggles remain local. Room refresh is periodic, so updates can take several seconds.

The app uses the same identity across phone, laptop and headset. Integrating [Meta Avatars](https://developers.meta.com/vr/documentation/unity/meta-avatars-config-project/) would require additional platform dependencies and permissions. The cross-device name and color representation works with an ordinary Landform account.

The headset keeps the access token in memory. Sign out before handing it to someone else. After pause the prior private frame stays hidden while the app rechecks account access. Network failures on resume return to the demo. Demo edits use local app preferences and are excluded from Android backup. The app requests internet, OpenXR and optional hand tracking. Passthrough runs in the compositor. No camera frames, room geometry or controller poses are sent to the service.

## Field alignment

Use a controlled test site with two known marks. Keep the headset user stationary within a safe tracked area. Use a separate observer. Stop if tracking, visibility or the system boundary becomes unreliable. This is an advisory visualization with no survey accuracy guarantee. Never use it for staking, excavation, navigation or safety decisions.

1. Confirm the scene allows field placement. Synthetic terrain, coarse sources and older scenes with no eligibility indicator display **Overview only** and disable both manual flags and field mode. Identify two visible marks at least 3 m apart on the model. A must be at the tracked floor level. Both marks should be reachable by downward rays from your stationary position. Prefer a nearly level pair. Use **Edit → Set flags A + B** to replace a saved reference pair for the current scene.
2. Choose **View → Field · review A + B**. It requires both passthrough and a tracked stage. The suggested gold A and mint B marks appear on the table. Select the terrain only after confirming that both match known physical marks. Cancel with B or ring pinch if uncertain. Aim first at the physical base of A, then B. Each selection intersects a horizontal plane. B's height comes from the DEM difference. There is no independent vertical measurement or ground-height check.
3. A fixes translation. The direction to B fixes yaw. The model uses 0.3048 m per foot with no vertical exaggeration. A horizontal spacing mismatch larger than 3% of the baseline, bounded to 0.25–0.65 m, rejects the placement. This consistency check cannot detect incorrect matches of the same length.
4. The aerial mesh disappears in field mode, leaving the chosen vectors over passthrough. Check an independent third landmark. Press **Y** to leave or restart if anything drifts. Loss of head tracking or recentering invalidates the placement. Spatial alignment is session-local.

## Build and verify

From the repository root use Node 24 and install dependencies with `npm ci`. Set `JAVA_HOME` to JDK 17 and `ANDROID_HOME` to the SDK. Install Android SDK platform 35, platform tools, NDK 27.2.12479018 and CMake 3.22.1. The Gradle wrapper downloads Gradle 8.13. Dependency setup needs internet. The app targets API 34 and arm64. The build regenerates the public demo through `scripts/quest-demo.mjs`. Keep private studies out of generated assets.

```sh
cd quest
./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug
cmake -S app/src/main/cpp -B app/build/host -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build app/build/host
ctest --test-dir app/build/host -V
node app/src/test/shaders.mjs
```

The host checks need CMake, Ninja, a C++20 compiler and Playwright Chromium (`npx playwright install chromium`). CMake verifies the SHA-256 of the pinned JSON parser. JVM tests exercise pairing, expiry, revocation, revision changes, roles and offline behavior. The C++ checks cover the generated demo, ray picking, null heights, model matrices, controls and calibration. The shader check compiles and links the actual GLSL ES source with WebGL2. All three leave OpenXR hardware verification to a separate pass.

Connect a developer-enabled headset, approve USB debugging in the headset, and select its serial from `adb devices -l`. Set `QUEST_SERIAL` in your shell. Keep the headset awake, complete any system dialogs and run from `quest/`.

```sh
adb -s "$QUEST_SERIAL" install -r app/build/outputs/apk/debug/app-debug.apk
adb -s "$QUEST_SERIAL" shell am start -a android.intent.action.MAIN -c com.oculus.intent.category.VR -n com.sloopworks.landform/.MainActivity
adb -s "$QUEST_SERIAL" logcat -s Landform
```

Check for **OpenXR stereo**, **First stereo frame submitted** with GL error zero, and **Scene uploaded**. A successful install or cached activity launch alone does not establish rendering. On each target model, inspect both eyes, aerial orientation, contrast, table manipulation, Touch and hands, VR teleport, tracked floor placement, rejected flag mismatch, recentering, pause and resume. Pair a second client, check pointer position and saved annotations in each direction, then verify viewer restrictions, owner revocation and logout. Check actual frame timing on hardware before making performance claims.

## Quest 3S device check

A sideloaded debug build with the native sources in `3e31f63` ran the public demo on a Quest 3S. After the system boundary prompt, OpenXR reached focused state, reported a tracked stage and hand aim support, and submitted two layers at 1680 × 1760 per eye. The first submitted frame reported GL error zero. The renderer then confirmed the aerial texture upload. The headset reported about 72 frames per second in a short steady sample at a 72 Hz target. There were stale frames during startup. This is a single launch check, with no sustained performance guarantee.

The automated desktop, mobile and Java client journey covers pairing, access grants, shared edits and revocation. It runs on a host computer. Hardware tests still need to cover the Quest 3, physical alignment at independent landmarks, interaction comfort and multiple headsets in the same space.

## Implementation references

The Android activity delegates networking to one Java worker. The native render thread receives immutable versions, parses updated data and prepares the terrain on a background task, then uploads changed buffers and textures. The [platform plan](platform-plan.md) describes the shared property contract. OpenXR owns the two eye projections and swapchains. GLES 3 draws the indexed elevation surface, textured panels and instanced line strips. See Meta’s [manifest requirements](https://developers.meta.com/vr/documentation/native/android/mobile-native-manifest/?device=QUEST), [passthrough API](https://developers.meta.com/vr/documentation/native/android/mobile-passthrough/), [hand tracking declarations](https://developers.meta.com/vr/essentials/app-compatibility/) and [hand ray guidance](https://developers.meta.com/vr/design/indirect_interactions_bp/).

# Landform Capture for Quest 3 and 3S

This developer experiment is a separate Android panel, package `com.sloopworks.landform.capture`. It takes a single forward-facing RGB photo on command. It has no account, internet, microphone, location, hand tracking, scene access or headset pose collection. The [desktop lab](../README.md) reconstructs multiple overlapping views and checks measured landmarks. **A photo from this app has no verified site position.** No headset has been tested for this experiment.

## Stationary capture guide

Use a controlled, well-lit setup with the system boundary enabled, clear of people, obstacles and direct sunlight. A small textured test target with known marks is a good first subject. Keep a separate observer present. Read the [Quest 3](https://www.meta.com/ph/legal/quest/health-and-safety-warnings/quest-3/) or [Quest 3S safety guidance](https://www.meta.com/ph/legal/quest/health-and-safety-warnings/quest-3s/). Stop if visibility, the boundary or system tracking is unreliable. Remove the headset before changing stations. For a property walk, use phone photos or clips.

| Panel state | What to do |
| --- | --- |
| **Camera off** | Open **Guide** at any time while idle. This never requests permissions. Confirm you are stationary and have permission to photograph the target. Exclude people, hands, private room details and sensitive materials. |
| **Start camera** | Allow the two camera permissions if you choose. After a prompt, confirm the setup again and press **Start camera**. Denying either grant leaves capture off. Enable system passthrough and free the camera if another app is using it. |
| **Camera on** | Hold still and press **Take one photo**. There is no live view, repeating request or automatic shutter. **Stop camera** cancels. An unused open camera closes after 30 seconds. Opening and acquisition each time out after 10 seconds. |
| **Review** | The camera closes. Check the actual field of view, sharpness and privacy. A local hint flags mostly bright or dark views and images with few clear edges. It can mistake a uniform surface for blur. It never removes a photo, detects overlap or certifies quality. Select **Keep photo** or **Discard photo**. Focus loss or pause cancels the capture and discards an unaccepted preview. |
| **Draft** | Repeat with overlapping, distinct views. Remove the headset between stations. **Undo last** drops the newest kept photo. A single viewpoint or pure rotation gives insufficient parallax. Drafts live only in activity memory. A process restart or activity recreation loses them. |
| **Export ZIP** | Confirm an unencrypted local copy in **Downloads → Landform**. Transfer it privately to your computer, drop the original ZIP into the lab and review its measured marks and independent checks. **Clear draft** does not remove exports. Delete each copy separately after use. |

An export contains 1–48 frames, at most 4 MiB each. The draft holds up to 191 MiB of JPEGs or one third of the app heap, whichever is smaller, keeping the ZIP under 192 MiB. The desktop solve needs at least five distinct usable views. Keep the same lens, stream size and calibration throughout a draft. If the clock goes backwards or characteristics change, the new frame is rejected. Export the existing draft before beginning another.

## Build and host checks

From this folder, set `JAVA_HOME` to JDK 17 and `ANDROID_HOME` to an SDK with platform 36 and build tools 35.0.0. The project uses the repository's Gradle 8.13 wrapper with its own settings and no runtime dependencies. To populate a clean build cache, run `../../../quest/gradlew --project-dir . assembleDebug lintDebug` once with dependency download available. Then run these checks.

```sh
./verify.sh
cd ../lab
TEST_QUEST_ZIP=1 uv run --offline --python 3.12 --with-requirements requirements.txt python -m unittest -v test_headset
```

`verify.sh` exercises the panel state, shutter and cancellation, rejection of unknown or virtual lenses, padded and interleaved YUV planes, lighting and edge prompts, metadata omissions, exact timestamps, order and limits. It builds `build/outputs/apk/debug/QuestCapture-debug.apk`, runs Android lint, checks the APK signature and enforces exactly the two camera permissions. Run `./host.sh` for the JDK-only tests. `./host.sh /absolute/synthetic-jpg-dir /absolute/new.zip` creates a test ZIP with fictional calibration and times using the production archive writer. Use synthetic JPEGs only, all the same even dimensions from 200 through 1728 pixels per side. The host writer sorts input filenames and encodes fresh JPEGs.

**Hardware checks still required.** On both headset models confirm launcher panel size and text legibility, select controls with each controller and system hand input, replay and dismiss the guide, deny and revoke permissions, exercise missing passthrough and camera contention, cancel an in-flight photo, let the timeout expire and remove the headset before switching stations. Verify single-shot delivery, color ordering, sensor timestamps across camera reopen, resolution, raw orientation, principal point, local export and deletion against a known target. Check that Home, loss of focus and resume never trigger an exposure. Test only with explicit authorization. No installation or recording occurs during these host checks.

## Camera access and data rules

Meta's [Passthrough Camera API overview](https://developers.meta.com/vr/documentation/android-apps/spatial-sdk/spatial-sdk-pca-overview/) lists Horizon OS v74+, system passthrough and either camera permission. The [direct Camera2 walkthrough](https://developers.meta.com/vr/documentation/android-apps/spatial-sdk/spatial-sdk-pca-kotlin-api/) describes v76+ and both permissions. This prototype follows the [Android sample](https://github.com/meta-quest/Meta-Passthrough-Camera-API-Samples/blob/main/app/src/main/AndroidManifest.xml), requires Android 14+ and checks both `horizonos.permission.HEADSET_CAMERA` and `android.permission.CAMERA`. The latter is broader and can include the avatar camera. Only Meta vendor source 0 and position 0 or 1 are accepted. The left lens is preferred. Missing vendor tags fail closed.

The app uses the first advertised YUV420 size from 1728×1728, 1280×1280 and 1280×960. Meta documents the larger square sizes from Horizon OS v209 and v83 respectively. The camera image covers a subset of passthrough. A background thread repacks the three planes to NV21 and [encodes a JPEG](https://developer.android.com/reference/android/graphics/YuvImage) without adding EXIF. The app writes only after export confirmation using [MediaStore Downloads](https://developer.android.com/training/data-storage/shared/media). Downloads can be accessible to others with device access. Avoid shared or synced folders.

Meta treats camera imagery as Device User Data under its [Developer Data Use Policy](https://developers.meta.com/vr/policy/data-use/). Use only for the person's requested local reconstruction. Keep originals and derivatives private. Do not send them to the project API, external models, analytics or collaborators. Before distribution, review permitted purposes, restrictions on combining data, consent, privacy notice, retention, deletion and sharing obligations. Validate account restrictions through the intended distribution path. Meta cautions that a developer installation can differ from normal account enforcement. This experiment does not establish distribution compliance.

## Version 1 archive

The root contains only `manifest.json` and sequential, timestamped JPEGs. This synthetic example shows the minimum fields.

```json
{
  "format": "landform.quest.capture",
  "version": 1,
  "frames": [{
    "file": "frame_0001_1000000000000.jpg",
    "eye": "left",
    "timestampNs": "1000000000000",
    "width": 1280,
    "height": 960,
    "calibration": {}
  }]
}
```

`eye` is `left` or `right`. [Image timestamps](https://developer.android.com/reference/android/media/Image#getTimestamp()) are decimal nanosecond strings in the sensor clock domain. Keep their exact integer values. Never interpret them as UTC or assume synchronization with another device. All fields within `calibration` are optional. Unknown and malformed values are omitted. The [Camera2 characteristics](https://developer.android.com/reference/android/hardware/camera2/CameraCharacteristics) describe the lens and sensor.

| Key | Interpretation |
| --- | --- |
| `intrinsics`, `distortion` | Five numbers each. The first holds fx, fy, cx, cy and skew in the pre-correction array. The second carries Camera2 lens distortion coefficients. Do not directly apply either to processed JPEGs without confirming crop and correction. |
| `activeArray`, `preCorrectionArray` | Integer rectangles in left, top, right, bottom order. |
| `rotation`, `translationM`, `poseReference` | Static lens orientation quaternion in x, y, z, w order, translation in metres and Android's pose reference enum. These cannot locate a camera on the property. |
| `sensorOrientation`, `timestampSource` | Sensor orientation in degrees and Android's timestamp source enum. |

### Future spatial integration

The [passthrough camera API](https://developers.meta.com/horizon/documentation/unity/unity-pca-overview/) provides access to forward images. Meta [lists the Quest 3S as supporting the Depth API](https://developers.meta.com/vr/documentation/unreal/unreal-depthapi-overview/). Environmental depth is designed for local occlusion. Check availability, timing and quality at run time. These sources do not carry a surveyed position. No permission for room data is requested by the current panel.

The documented Android Camera2 path supplies neither a tracked headset pose at exposure nor a registered depth image for this panel. Keep v1 untracked. A future immersive implementation could use [MRUK's PassthroughCameraAccess.GetCameraPose](https://developers.meta.com/vr/reference/mruk/v209/class_meta_x_r_passthrough_camera_access/) with the matching image timestamp, or [OpenXR space location](https://developers.meta.com/vr/documentation/native/android/mobile-openxr-frames/) after establishing sensor-to-runtime time conversion and the calibrated lens-to-head transform. Reject unknown clock mappings, invalid pose flags, tracking loss, recentering and stale poses. A predicted display pose is unsuitable for a previous exposure.

For stereo, verify concurrent streaming support, pair exposures by validated common time, check skew, rectify against per-eye calibration and reject unmatched or low-texture areas. For [OpenXR environment depth](https://developers.meta.com/vr/documentation/native/android/mobile-depth/), separately check runtime support and request `com.oculus.permission.USE_SCENE` only after explicit opt-in. Reproject with the depth image's own pose, time and field of view. For an outdoor route, consider [ARCore camera poses](https://developers.google.com/ar/reference/java/com/google/ar/core/Camera#getPose()) from a phone while tracking is valid. Keep [raw depth and confidence](https://developers.google.com/ar/develop/java/depth/raw-depth) separate from filled pixels. A new archive version, privacy review and independently surveyed checks would be required before using any of this for placement.

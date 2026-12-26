# Field AR on a phone

## Camera and heading

Open the study over HTTPS in the phone browser. Choose the camera control when ready. Grant camera access and, if prompted, orientation access. Hold the phone with the rear camera looking toward a ground flag. A sight line almost straight up or down has no reliable compass direction.

A north-referenced reading can carry compass error. A relative reading starts from an arbitrary orientation. For either kind, stand at the known point A, hold the lens at the entered height above A and sight the base of B. A different spot or a restarted session needs a new sighting. Without orientation access, use manual aim and keep the phone still while checking a view. The handheld camera by itself cannot detect translation as you walk.

The [orientation specification](https://www.w3.org/TR/orientation-event/#worked-example) defines the rotation from the phone's natural axes into the world. Landform rotates the rear optical axis, derives its horizontal bearing and pitch, and corrects roll using [screen orientation](https://www.w3.org/TR/screen-orientation/) or the [legacy iOS angle](https://developer.apple.com/documentation/webkitjs/domwindow/1632568-orientation). A camera or browser that rotates or crops video differently can still introduce alignment error. The [Apple orientation reference](https://developer.apple.com/documentation/webkitjs/deviceorientationevent) describes why magnetic heading and relative angles differ. Landform treats an orientation as absolute only when the event explicitly says so.

If the browser supplies two sensor streams, an absolute reading has priority during the first 180 ms of usable relative readings. The session then keeps one event stream. A circular filter smooths small changes across north. Significant changes arrive at the browser's discretion. A stationary device can stop emitting events, so a quiet interval alone does not invalidate a sighting. An unusable subsequent reading clears the pose. If movement and the overlay disagree, stop and realign. After five seconds with no initial usable sample the camera can still be used manually. A later valid reading can restore sensor control.

## Flag map and printed targets

The locator shows grid north at the top. The blue wedge indicates viewing direction and horizontal lens angle. Its length is illustrative. On the flag map, select A or B and tap mapped terrain to move that flag. Zoom centers on the selected point. Confirm the locations independently before aiming.

The downloadable HTML opens offline. Print both pages, fold each target through the lower crosshair, and center that mark on the ground point. The yellow striped A marks the observer and the blue checkered B marks the sight. Alignment is manual. The file contains the study name, grid offsets and any available WGS84 coordinates, so share it only with intended recipients.

## Location

Location is a separate choice. The [browser location watch](https://developer.mozilla.org/en-US/docs/Web/API/Geolocation/watchPosition) requests high accuracy, which a device might be unable to deliver. Its [reported horizontal accuracy](https://developer.mozilla.org/en-US/docs/Web/API/GeolocationCoordinates/accuracy) is in meters. The phone module accepts only finite coordinates with positive accuracy and a valid acquisition time. A fix expires 15 seconds after [acquisition](https://developer.mozilla.org/en-US/docs/Web/API/GeolocationPosition/timestamp). New fixes can restore the watch. The alignment controls separately check terrain coverage and the size of the uncertainty. A location fix is insufficient for precise layout.

## Permissions and privacy

Camera and [orientation permissions](https://developer.mozilla.org/en-US/docs/Web/API/DeviceOrientationEvent/requestPermission_static) are requested from the camera gesture. The camera requests the [environment-facing lens](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/facingMode), no microphone and [muted inline playback](https://webkit.org/blog/6784/new-video-policies-for-ios/). A missing or unsuitable camera leaves the study usable for rehearsal. If access was denied, check the browser's site settings before retrying.

The sensor module keeps the media stream in the video element. It neither records nor uploads frames, fixes or motion readings. Browser and operating-system location services have their own policies. Stopping the phone session or hiding the page releases capture and location watches. A stream delivered after cancellation is immediately stopped. Returning to the page requires a fresh gesture.

## Reproducible checks

Run `node --test tests/ar-phone.test.mjs tests/ar-flags.test.mjs tests/ar-map.test.mjs` from the project root. Before relying on a particular handset, check portrait and landscape roll against the horizon, aim at two independently measured ground points, test a pause and return, then confirm camera and location use end after closing. Verify placement on the ground before marking a construction line.

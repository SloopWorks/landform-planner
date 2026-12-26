#!/bin/sh
# Host-only build. No hardware connection or installation.
set -eu
cd "$(dirname "$0")"
: "${JAVA_HOME:?Set JAVA_HOME to JDK 17}"
: "${ANDROID_HOME:?Set ANDROID_HOME to the Android SDK}"
./host.sh
../../../quest/gradlew --offline --project-dir . assembleDebug lintDebug
apk=build/outputs/apk/debug/QuestCapture-debug.apk
tools="$ANDROID_HOME/build-tools/35.0.0"
"$tools/apksigner" verify "$apk"
permissions=$("$tools/aapt" dump permissions "$apk" | grep '^uses-permission' | sort)
expected="uses-permission: name='android.permission.CAMERA'
uses-permission: name='horizonos.permission.HEADSET_CAMERA'"
test "$expected" = "$permissions" || { echo "Unexpected APK permissions"; exit 1; }
echo "Verified debug signature and two camera permissions."

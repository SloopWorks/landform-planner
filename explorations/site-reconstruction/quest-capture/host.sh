#!/bin/sh
set -eu
cd "$(dirname "$0")"
compiler="${JAVA_HOME:+$JAVA_HOME/bin/}javac"
runtime="${JAVA_HOME:+$JAVA_HOME/bin/}java"
src=src/main/java/com/sloopworks/landform/capture
mkdir -p build/host
"$compiler" --release 17 -d build/host "$src/Archive.java" "$src/Planes.java" "$src/ShotGate.java" "$src/Panel.java" src/host/*.java
exec "$runtime" -ea -Djava.awt.headless=true -cp build/host com.sloopworks.landform.capture.Host "$@"

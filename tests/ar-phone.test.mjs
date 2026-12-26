import assert from "node:assert/strict";
import test from "node:test";
import { createPhone, rearPose, filterPose } from "../landscape/ar-phone.ts";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + " ≠ " + b);
const d = Math.PI / 180;

test("rear optical axis accounts for portrait, landscape, inverted and tilted phones", () => {
  const pose = (a, b = 90, c = 0, angle = 0) =>
    rearPose({ alpha: a, beta: b, gamma: c, absolute: true }, angle);
  for (const [alpha, heading] of [
    [0, 0],
    [270, 90],
    [180, 180],
    [90, 270],
  ]) {
    close(pose(alpha).heading, heading);
    close(pose(alpha).roll, 0);
    close(pose(alpha).pitch, 0);
  }
  close(pose(90, 0, -90, 90).heading, 0);
  close(pose(90, 0, -90, 90).roll, 0);
  close(pose(270, 0, 90, -90).heading, 0);
  close(pose(270, 0, 90, 270).roll, 0);
  close(pose(180, -90, 0, 180).roll, 0);
  close(pose(0, 65).pitch, -25);
  close(pose(0, 115).pitch, 25);
  close(pose(0, 90, -13).heading, 13);
  close(pose(0, 60, 90).roll, 30);
  for (const values of [
    [null],
    [0, null],
    [0, 90, null],
    [0, 0],
    [0, 178],
    [0, 90, 0, NaN],
    [Infinity],
    [0, 190],
    [360, 90, 91],
  ]) {
    assert.equal(pose(...values), undefined);
  }
});

test("projected world axes match the full device rotation at off-axis screen angles", () => {
  // Compose the elementary rotations independently. From the camera pose,
  // recover the forward, right and up basis of the displayed video in ENU.
  for (const [alpha, beta, gamma] of [
    [88, 34, -31],
    [213, -129, 52],
    [70, 91, 19],
    [213, 126, 22],
  ]) {
    const sin = (x) => Math.sin(x * d),
      cos = (x) => Math.cos(x * d);
    const rx = ([x, y, z], a) => [x, y * cos(a) - z * sin(a), y * sin(a) + z * cos(a)];
    const ry = ([x, y, z], a) => [x * cos(a) + z * sin(a), y, -x * sin(a) + z * cos(a)];
    const rz = ([x, y, z], a) => [x * cos(a) - y * sin(a), x * sin(a) + y * cos(a), z];
    for (const angle of [0, 90, 180, 270]) {
      const { heading, pitch, roll } = rearPose({ alpha, beta, gamma, absolute: false }, angle);
      for (const [camera, screen] of [
        [
          [0, 1, 0],
          [0, 0, -1],
        ],
        [
          [1, 0, 0],
          [1, 0, 0],
        ],
        [
          [0, 0, 1],
          [0, 1, 0],
        ],
      ]) {
        const expected = rz(rx(ry(rz(screen, -angle), gamma), beta), alpha);
        rz(rx(ry(camera, roll), pitch), -heading).forEach((n, i) => close(n, expected[i]));
      }
    }
  }
});

test("smoothing handles north and roll wraps without lagging a fast turn or a new reference", () => {
  const last = { heading: 359, pitch: 10, roll: 179, absolute: false };
  const next = { heading: 1, pitch: 12, roll: -179, absolute: false };
  const eased = filterPose(last, next, 17);
  assert.ok(eased.heading > 359 && eased.heading < 360);
  assert.ok(eased.roll > 179 && eased.roll < 180);
  assert.ok(eased.pitch > 10 && eased.pitch < 12);
  assert.equal(filterPose(last, next, 1000), next);
  assert.equal(filterPose(last, { ...next, absolute: true }, 16).heading, 1);
  assert.equal(filterPose(last, { ...next, heading: 125 }, 16).heading, 125);
});

function setup(t) {
  const screen = new EventTarget(),
    win = new EventTarget(),
    doc = new EventTarget();
  const video = Object.assign(new EventTarget(), {
    paused: true,
    srcObject: null,
    pause() {
      this.paused = true;
    },
    async play() {
      this.paused = false;
    },
  });
  const tracks = [],
    watches = [],
    calls = [],
    changes = [];
  const makeStream = (facingMode = "environment") => {
    const track = Object.assign(new EventTarget(), {
      stop() {
        this.stopped = true;
      },
      getSettings() {
        return { facingMode };
      },
      stopped: false,
    });
    tracks.push(track);
    return { getTracks: () => [track], getVideoTracks: () => [track] };
  };
  const nav = {
    mediaDevices: {
      async getUserMedia(options) {
        calls.push(options);
        return makeStream();
      },
    },
    geolocation: {
      watchPosition(success, error, options) {
        const id = watches.length;
        watches.push({ success, error, options, cleared: false });
        return id;
      },
      clearWatch(id) {
        watches[id].cleared = true;
      },
    },
  };
  doc.hidden = false;
  win.screen = { orientation: screen };
  screen.angle = 0;
  win.isSecureContext = true;
  win.DeviceOrientationEvent = {};
  let now = Date.parse("2024-02-09T07:38Z"),
    serial = 0;
  const timers = new Map();
  t.mock.method(Date, "now", () => now);
  win.setTimeout = (fn, ms) => {
    timers.set(++serial, { fn, at: now + ms });
    return serial;
  };
  win.clearTimeout = (id) => timers.delete(id);
  const tick = (ms) => {
    now += ms;
    for (const [id, { fn, at }] of timers)
      if (at <= now) {
        timers.delete(id);
        fn();
      }
  };
  t.after(() => phone.stop());
  for (const [key, value] of Object.entries({ window: win, document: doc, navigator: nav })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
  const sample = (
    a = 0,
    b = 90,
    c = 0,
    absolute = false,
    kind = absolute ? "deviceorientationabsolute" : "deviceorientation",
  ) => win.dispatchEvent(Object.assign(new Event(kind), { alpha: a, beta: b, gamma: c, absolute }));
  const fix = (lat = 36, lon = -80, accuracy = 5, timestamp = now) => ({
    timestamp,
    coords: { latitude: lat, longitude: lon, accuracy },
  });
  const phone = createPhone(video, (s) => changes.push(s));
  return {
    win,
    doc,
    video,
    nav,
    makeStream,
    tracks,
    watches,
    calls,
    changes,
    sample,
    fix,
    phone,
    tick,
    timers,
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("camera starts only on demand, requests no audio, and uses a stable orientation source", async (t) => {
  const { phone, calls, video, watches, tracks, sample, tick, win, timers } = setup(t);
  assert.deepEqual(calls, []);
  assert.equal(watches.length, 0);
  phone.start();
  phone.start();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].audio, false);
  assert.deepEqual(calls[0].video.facingMode, { exact: "environment" });
  await settle();
  assert.equal(phone.state().camera, "live");
  assert.ok(video.playsInline && video.muted);
  sample(35);
  sample(90, 0, -90, true);
  tick(5001);
  assert.equal(phone.state().motion, "absolute");
  close(phone.state().pose.heading, 0);
  close(phone.state().pose.roll, -90);
  win.screen.orientation.angle = 90;
  win.screen.orientation.dispatchEvent(new Event("change"));
  close(phone.state().pose.roll, 0);
  sample(135);
  close(phone.state().pose.heading, 0);
  sample(0, 0, 0, true);
  assert.equal(phone.state().motion, "stale");
  assert.equal(phone.state().pose, undefined);
  sample(0, 90, 0, true);
  assert.ok(phone.state().pose.absolute);
  assert.equal(watches.length, 0);
  phone.stop();
  assert.equal(video.srcObject, null);
  assert.ok(tracks[0].stopped);
  assert.equal(timers.size, 0);
  sample(40);
  assert.equal(phone.state().motion, "idle");
});

test("motion permission is requested synchronously and denial leaves the camera usable", async (t) => {
  const { phone, win, calls, sample } = setup(t);
  win.DeviceOrientationEvent.requestPermission = async () => {
    calls.push("permission");
    return "denied";
  };
  phone.start();
  assert.equal(calls[0], "permission");
  await settle();
  sample(30, 90, 0, true);
  assert.equal(phone.state().motion, "denied");
  assert.equal(phone.state().camera, "live");
  assert.equal(phone.state().pose, undefined);
});

test("relative-only, late and stationary readings retain their reference", async (t) => {
  const { phone, win, sample, tick } = setup(t);
  win.DeviceOrientationEvent.requestPermission = async () => "granted";
  phone.start();
  await settle();
  tick(5001);
  assert.equal(phone.state().motion, "unavailable");
  sample(200);
  sample(null);
  tick(181);
  assert.equal(phone.state().pose, undefined);
  sample(270);
  tick(181);
  sample(0, 90, 0, true);
  tick(60000);
  assert.equal(phone.state().motion, "relative");
  assert.equal(phone.state().pose.absolute, false);
  close(phone.state().pose.heading, 90);
});

test("hidden tab releases sensors and ignores capture, motion permission and location results arriving later", async (t) => {
  const { phone, doc, video, makeStream, tracks, watches, nav, win, fix, tick, sample, timers } = setup(t);
  const camera = Promise.withResolvers(),
    permission = Promise.withResolvers();
  nav.mediaDevices.getUserMedia = () => camera.promise;
  win.DeviceOrientationEvent.requestPermission = () => permission.promise;
  phone.locate();
  phone.start();
  doc.hidden = true;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(phone.state().camera, "paused");
  assert.equal(phone.state().location, "idle");
  assert.ok(watches[0].cleared);
  camera.resolve(makeStream());
  permission.resolve("granted");
  watches[0].success(fix());
  await settle();
  tick(40000);
  sample(0, 90, 0, true);
  assert.equal(timers.size, 0);
  assert.ok(tracks[0].stopped);
  assert.equal(video.srcObject, null);
  assert.equal(phone.state().pose, undefined);
  assert.equal(phone.state().fix, undefined);
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(phone.state().camera, "paused");
});

test("a superseded pending video play cannot clear a new camera or publish a late error", async (t) => {
  const { phone, video, tracks } = setup(t);
  const first = Promise.withResolvers();
  video.play = () => first.promise;
  phone.start();
  await settle();
  assert.equal(phone.state().camera, "starting");
  phone.stop();
  video.play = async () => {
    video.paused = false;
  };
  phone.start();
  await settle();
  first.reject(new Error("late camera rejection"));
  await settle();
  assert.ok(tracks[0].stopped);
  assert.equal(phone.state().camera, "live");
  assert.equal(video.srcObject.getTracks()[0], tracks[1]);
  tracks[1].dispatchEvent(new Event("ended"));
  assert.equal(phone.state().camera, "paused");
  assert.equal(video.srcObject, null);
});

test("camera failures and gesture retries never leave a front or timed-out stream attached", async (t) => {
  const { phone, win, video, tracks, nav, makeStream, tick, timers } = setup(t);
  win.isSecureContext = false;
  phone.start();
  assert.equal(phone.state().camera, "unavailable");
  win.isSecureContext = true;
  nav.mediaDevices.getUserMedia = async () => {
    throw new DOMException("sensitive detail", "NotAllowedError");
  };
  phone.start();
  await settle();
  assert.equal(phone.state().camera, "denied");
  assert.doesNotMatch(phone.state().message, /sensitive/);
  nav.mediaDevices.getUserMedia = async () => makeStream("user");
  phone.start();
  await settle();
  assert.equal(phone.state().camera, "unavailable");
  assert.ok(tracks[0].stopped);
  const late = Promise.withResolvers();
  nav.mediaDevices.getUserMedia = () => late.promise;
  phone.start();
  tick(30001);
  late.resolve(makeStream());
  await settle();
  assert.equal(phone.state().camera, "error");
  assert.ok(tracks[1].stopped);
  assert.equal(video.srcObject, null);
  assert.equal(timers.size, 0);
});

test("GPS is opt-in, expires from acquisition time, rejects invalid accuracy and clears independently", async (t) => {
  const { phone, watches, fix, tick, win, tracks } = setup(t);
  phone.start();
  await settle();
  phone.locate();
  assert.equal(phone.state().location, "waiting");
  const w = watches[0];
  assert.ok(w.options.enableHighAccuracy);
  w.success(fix(36, -80, 0));
  assert.equal(phone.state().fix, undefined);
  w.success(fix(36, -80, 3, Date.now() - 4000));
  assert.equal(phone.state().fix.accuracyM, 3);
  w.success(fix(35, -79, 1, Date.now() - 12000));
  assert.equal(phone.state().fix.lat, 36);
  tick(10999);
  assert.equal(phone.state().location, "live");
  tick(1);
  assert.equal(phone.state().location, "stale");
  assert.equal(phone.state().fix, undefined);
  w.success(fix());
  phone.stopLocation();
  w.success(fix());
  assert.equal(phone.state().location, "idle");
  assert.ok(w.cleared);
  assert.equal(phone.state().camera, "live");
  phone.locate();
  watches[1].error({ code: 1 });
  assert.equal(phone.state().location, "denied");
  assert.ok(watches[1].cleared);
  phone.locate();
  watches[2].success(fix());
  win.dispatchEvent(new Event("pagehide"));
  assert.equal(phone.state().fix, undefined);
  assert.ok(tracks[0].stopped && watches[2].cleared);
});

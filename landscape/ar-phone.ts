/** Phone pose is the optical axis of the rear camera in displayed screen coordinates.
 * Angles are degrees. Positive roll tilts the screen clockwise as viewed by the user. */
export interface PhonePose {
  heading: number;
  pitch: number;
  roll: number;
  absolute: boolean;
}

export interface PhoneFix {
  lon: number;
  lat: number;
  accuracyM: number;
  timestamp: number;
}

export interface PhoneState {
  camera: "idle" | "starting" | "live" | "denied" | "unavailable" | "paused" | "error";
  motion: "idle" | "waiting" | "absolute" | "relative" | "denied" | "unavailable" | "stale";
  location: "idle" | "waiting" | "live" | "stale" | "denied" | "unavailable";
  pose?: PhonePose;
  fix?: PhoneFix;
  message: string;
}

type Angles = Pick<DeviceOrientationEvent, "alpha" | "beta" | "gamma" | "absolute">;
const rad = Math.PI / 180;
const wrap = (v: number) => ((v % 360) + 360) % 360;
const signed = (v: number) => wrap(v + 180) - 180;
const maxAge = 15000;

/** W3C intrinsic Z-X′-Y″ rotation. Project device -Z onto East, North and Up.
 * Device +X and +Y projected onto Up provide screen roll, including at beta = 90.
 * The compass bearing of the device top is not a bearing of the camera. */
export function rearPose(
  { alpha, beta, gamma, absolute }: Angles,
  screenAngle: number,
): PhonePose | undefined {
  if (
    alpha === null ||
    beta === null ||
    gamma === null ||
    ![alpha, beta, gamma, screenAngle].every(Number.isFinite)
  )
    return;
  if (alpha < 0 || alpha > 360 || Math.abs(beta) > 180 || Math.abs(gamma) > 90) return;
  const a = alpha * rad,
    b = beta * rad,
    c = gamma * rad;
  const ca = Math.cos(a),
    sa = Math.sin(a),
    cb = Math.cos(b),
    sb = Math.sin(b),
    cc = Math.cos(c),
    sc = Math.sin(c);
  const east = -ca * sc - sa * sb * cc,
    north = -sa * sc + ca * sb * cc,
    up = -cb * cc;
  const horizontal = Math.hypot(east, north);
  if (horizontal < 0.08) return; // Looking almost straight down or up makes a bearing indeterminate.
  return {
    heading: wrap(Math.atan2(east, north) / rad),
    pitch: Math.atan2(up, horizontal) / rad,
    roll: signed(Math.atan2(cb * sc, sb) / rad + screenAngle),
    absolute: absolute === true,
  };
}

export function filterPose(last: PhonePose | undefined, next: PhonePose, elapsedMs: number): PhonePose {
  if (!last || next.absolute !== last.absolute || elapsedMs >= 250) return next;
  const yaw = signed(next.heading - last.heading),
    roll = signed(next.roll - last.roll),
    pitch = next.pitch - last.pitch;
  // Ease out small jitters. Track a deliberate pan without carrying a long lag.
  const motion = Math.max(Math.abs(yaw), Math.abs(pitch), Math.abs(roll));
  const weight = Math.min(1, Math.max(0.2, 1 - Math.exp(-elapsedMs / 48), motion / 12));
  return {
    heading: wrap(last.heading + weight * yaw),
    pitch: last.pitch + weight * pitch,
    roll: signed(last.roll + weight * roll),
    absolute: next.absolute,
  };
}

type CameraIssue = Exclude<PhoneState["camera"], "idle" | "starting" | "live">;
const cameraMessage = {
  denied: "Camera access is off. Allow it in site settings and try again.",
  unavailable: "Rear camera unavailable. Open the secure site on a phone with a rear camera.",
  error: "Camera could not start. Close other camera apps and try again.",
  paused: "Camera paused. Start it again when ready.",
};
function cameraIssue(error: unknown): CameraIssue {
  switch ((error as { name?: string })?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "OverconstrainedError":
      return "unavailable";
    default:
      return "error";
  }
}

type Update = (patch: Partial<PhoneState>) => void;

function orientation(signal: AbortSignal, update: Update) {
  // Call directly from the button gesture before any await. Safari requires
  // transient user activation. Permission failure still permits manual aim.
  const sensor = window.DeviceOrientationEvent as
    | (typeof DeviceOrientationEvent & {
        requestPermission?: (absolute?: boolean) => Promise<string>;
      })
    | undefined;
  if (!sensor) {
    update({ motion: "unavailable" });
    return;
  }
  const listen = () => {
    if (signal.aborted) return;
    let stream: string | undefined,
      last: PhonePose | undefined,
      previous = 0;
    let pending: Angles | undefined, current: Angles | undefined;
    let fallback: number | undefined;
    const waiting = window.setTimeout(() => {
      if (!stream) update({ motion: "unavailable" });
    }, 5000);
    const show = (raw: Angles, rotate = false) => {
      const next = rearPose(raw, window.screen?.orientation?.angle ?? window.orientation ?? 0);
      if (!next) {
        if (last || stream) update({ motion: "stale", pose: undefined });
        last = undefined;
        return;
      }
      const now = performance.now();
      last = filterPose(rotate ? undefined : last, next, now - previous);
      previous = now;
      update({ motion: last.absolute ? "absolute" : "relative", pose: last });
    };
    function accept(type: string, raw: Angles) {
      stream = type;
      current = raw;
      window.clearTimeout(waiting);
      window.clearTimeout(fallback);
      show(raw);
    }
    function sample(event: DeviceOrientationEvent) {
      if (signal.aborted || (stream && stream !== event.type)) return;
      const raw: Angles = {
        alpha: event.alpha,
        beta: event.beta,
        gamma: event.gamma,
        absolute: event.absolute,
      };
      if (stream) {
        accept(event.type, raw);
        return;
      }
      if (!rearPose(raw, 0)) {
        // A withdrawn reading before the first grace period expires cannot
        // subsequently establish a sighting from the earlier sample.
        if (event.type === "deviceorientation") {
          pending = undefined;
          window.clearTimeout(fallback);
          fallback = undefined;
        }
        return;
      }
      // Chromium may emit both north-referenced and relative streams. Lock
      // one per session so a second reference frame cannot reset a sighting.
      if (raw.absolute) {
        accept(event.type, raw);
        return;
      }
      if (event.type === "deviceorientationabsolute") return;
      pending = raw;
      fallback ??= window.setTimeout(() => {
        if (pending && !stream && !signal.aborted) accept("deviceorientation", pending);
      }, 180);
    }
    const rotate = () => {
      if (current) show(current, true);
    };
    window.addEventListener("deviceorientation", sample, { signal });
    window.addEventListener("deviceorientationabsolute", sample as EventListener, { signal });
    window.screen?.orientation?.addEventListener?.("change", rotate, { signal });
    window.addEventListener("orientationchange", rotate, { signal });
    signal.addEventListener(
      "abort",
      () => {
        window.clearTimeout(waiting);
        window.clearTimeout(fallback);
      },
      { once: true },
    );
  };
  const deny = () => {
    if (!signal.aborted) update({ motion: "denied", pose: undefined });
  };
  try {
    if (sensor.requestPermission) {
      sensor.requestPermission(true).then((result) => (result === "granted" ? listen() : deny()), deny);
    } else listen();
  } catch {
    deny();
  }
}

/** The owner calls start() and locate() from separate explicit user actions.
 * Camera pixels remain in the video element. No frame reads, recording, storage
 * or network I/O are needed to compute the pose. */
export function createPhone(video: HTMLVideoElement, onChange: (state: PhoneState) => void) {
  const initial = (): PhoneState => ({ camera: "idle", motion: "idle", location: "idle", message: "" });
  let state = initial();
  let camera: AbortController | undefined, gps: AbortController | undefined;
  const update: Update = (patch) => {
    state = { ...state, ...patch };
    onChange(state);
  };
  function stop() {
    camera?.abort();
    gps?.abort();
    camera = gps = undefined;
    state = initial();
    onChange(state);
  }
  // A background page must not keep capture or a location watch alive,
  // even when the permission prompt or playback promise has yet to settle.
  function lifecycle(signal: AbortSignal) {
    function pause() {
      if (signal.aborted) return;
      const capturing = !!camera;
      camera?.abort();
      gps?.abort();
      camera = gps = undefined;
      state = initial();
      if (capturing) update({ camera: "paused", message: cameraMessage.paused });
      else onChange(state);
    }
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.hidden) pause();
      },
      { signal },
    );
    window.addEventListener("pagehide", pause, { signal });
  }
  function start() {
    if (camera) return;
    if (document.hidden || !window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      const issue = document.hidden ? "paused" : "unavailable";
      update({ camera: issue, message: cameraMessage[issue] });
      return;
    }
    const job = (camera = new AbortController());
    const { signal } = job;
    lifecycle(signal);
    function fail(issue: CameraIssue) {
      if (signal.aborted) return;
      job.abort();
      camera = undefined;
      update({ camera: issue, motion: "idle", pose: undefined, message: cameraMessage[issue] });
    }
    update({ camera: "starting", message: "", motion: "waiting", pose: undefined });
    if (signal.aborted) return;
    orientation(signal, update);
    if (signal.aborted) return;
    const timeout = window.setTimeout(() => fail("error"), 30000);
    signal.addEventListener("abort", () => window.clearTimeout(timeout), { once: true });
    async function open() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { exact: "environment" },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
            frameRate: { ideal: 30 },
          },
        });
        const discard = () => {
          for (const track of stream.getTracks()) track.stop();
        };
        if (signal.aborted) {
          discard();
          return;
        }
        signal.addEventListener(
          "abort",
          () => {
            discard();
            if (video.srcObject === stream) {
              video.pause();
              video.srcObject = null;
            }
          },
          { once: true },
        );
        const track = stream.getVideoTracks()[0];
        if (!track || track.readyState === "ended") {
          fail("error");
          return;
        }
        const facing = track.getSettings?.().facingMode;
        if (facing && facing !== "environment") {
          fail("unavailable");
          return;
        }
        track.addEventListener("ended", () => fail("paused"), { signal });
        video.addEventListener("error", () => fail("error"), { signal });
        video.muted = true;
        video.playsInline = true;
        video.srcObject = stream;
        await video.play();
        if (signal.aborted) return;
        window.clearTimeout(timeout);
        if (track.muted || video.paused) {
          fail("paused");
          return;
        }
        track.addEventListener("mute", () => fail("paused"), { signal });
        video.addEventListener(
          "pause",
          () => {
            if (video.paused) fail("paused");
          },
          { signal },
        );
        update({ camera: "live" });
      } catch (error) {
        fail(cameraIssue(error));
      }
    }
    void open();
  }
  function stopLocation() {
    gps?.abort();
    gps = undefined;
    update({ location: "idle", fix: undefined });
  }
  function locate() {
    gps?.abort();
    gps = undefined;
    if (document.hidden || !window.isSecureContext || !navigator.geolocation) {
      update({ location: "unavailable", fix: undefined });
      return;
    }
    const job = (gps = new AbortController()),
      { signal } = job;
    lifecycle(signal);
    update({ location: "waiting", fix: undefined });
    if (signal.aborted) return;
    const geo = navigator.geolocation;
    let expiry: number | undefined,
      newest = 0;
    const stale = () => {
      if (!signal.aborted) update({ location: "stale", fix: undefined });
    };
    const fail = (denied: boolean) => {
      if (signal.aborted) return;
      job.abort();
      gps = undefined;
      update({ location: denied ? "denied" : "unavailable", fix: undefined });
    };
    function position({ coords, timestamp }: GeolocationPosition) {
      if (signal.aborted) return;
      const { latitude: lat, longitude: lon, accuracy: accuracyM } = coords;
      const age = Date.now() - timestamp;
      if (
        ![lon, lat, timestamp, accuracyM].every(Number.isFinite) ||
        Math.abs(lat) > 90 ||
        Math.abs(lon) > 180 ||
        timestamp <= 0 ||
        age < 0 ||
        accuracyM <= 0
      ) {
        stale();
        return;
      }
      if (timestamp < newest) return;
      newest = timestamp;
      window.clearTimeout(expiry);
      if (age >= maxAge) {
        stale();
        return;
      }
      expiry = window.setTimeout(stale, maxAge - age);
      update({ location: "live", fix: { lat, lon, timestamp, accuracyM } });
    }
    signal.addEventListener("abort", () => window.clearTimeout(expiry), { once: true });
    try {
      const id = geo.watchPosition(position, (error) => fail(error.code === 1), {
        enableHighAccuracy: true,
        maximumAge: 0,
        timeout: 15000,
      });
      if (signal.aborted) geo.clearWatch(id);
      else signal.addEventListener("abort", () => geo.clearWatch(id), { once: true });
    } catch (error) {
      fail(cameraIssue(error) === "denied");
    }
  }
  return { start, stop, locate, stopLocation, state: () => state };
}

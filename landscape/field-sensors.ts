import type { Point } from "../shared/project.ts";
import { createPhone, rearPose, type PhoneFix, type PhoneState } from "./ar-phone.ts";

export type ProjectFix = (fix: PhoneFix) => { point: Point; correction: number } | undefined;

export function cameraPosition(project: ProjectFix, fix?: PhoneFix, now = Date.now()) {
  if (!fix) return;
  const { lon, lat, accuracyM, timestamp } = fix;
  if (
    ![lat, lon, accuracyM, timestamp].every(Number.isFinite) ||
    Math.abs(lat) > 90 ||
    Math.abs(lon) > 180 ||
    timestamp <= 0 ||
    now < timestamp ||
    now - timestamp >= 15000 ||
    accuracyM <= 0 ||
    accuracyM > 25
  )
    return;
  // Approval belongs to the active map, including its outline and data gaps.
  const position = project(fix);
  if (position?.point.every(Number.isFinite)) return { ...position, accuracyM: Math.ceil(accuracyM) };
  return undefined;
}

export const degrees = (value: number) => ((Math.round(value) % 360) + 360) % 360;

// No GPS travel direction or relative orientation can establish camera aim.
// Expire a stalled sensor before a photo or the start of a recording.
export function cameraHeading(event: DeviceOrientationEvent, screenAngle: number) {
  const pose = rearPose(event, screenAngle);
  return pose?.absolute ? degrees(pose.heading) : undefined;
}

type Reading = { bearing: number; at: number };
export function currentHeading(reading?: Reading, now = performance.now()) {
  if (reading && now >= reading.at && now - reading.at < 3000) return reading.bearing;
  return undefined;
}

export function fieldSensors(
  root: HTMLElement,
  video: HTMLVideoElement,
  project: ProjectFix,
  existing: boolean,
  rear: boolean,
  signal: AbortSignal,
) {
  const gps = root.querySelector<HTMLButtonElement>('[data-camera="gps"]')!;
  const direction = root.querySelector<HTMLButtonElement>('[data-camera="direction"]')!;
  const positionText = gps.querySelector("small")!;
  const angleText = direction.querySelector("small")!;
  const arrow = direction.querySelector("svg")!;
  const location = createPhone(video, displayFix);
  let motion: AbortController | undefined;
  let reading: Reading | undefined;
  let directionStatus = rear ? "Off" : "Needs rear camera";

  function displayFix(state: PhoneState) {
    const { fix } = state;
    const waiting = {
      idle: "Off",
      waiting: "Finding position…",
      denied: "Access denied",
      unavailable: "Unavailable",
      stale: "Fix expired",
      live: "Outside study or gap",
    };
    let text = waiting[state.location];
    if (fix) {
      const age = Math.floor((Date.now() - fix.timestamp) / 1000);
      if (fix.accuracyM > 25) text = "Over ±25 m";
      else if (cameraPosition(project, fix)) text = `±${Math.ceil(fix.accuracyM)} m · ${age} s ago`;
    }
    gps.setAttribute("aria-pressed", String(["live", "waiting", "stale"].includes(state.location)));
    positionText.textContent = text;
  }
  function displayDirection() {
    const bearing = currentHeading(reading);
    const text = bearing !== undefined ? bearing + "°" : reading ? "Reading expired" : directionStatus;
    if (angleText.textContent !== text) {
      arrow.style.transform = "rotate(" + (bearing ?? 0) + "deg)";
      angleText.textContent = text;
    }
    direction.setAttribute("aria-pressed", String(!!motion));
  }
  function stopDirection(status: string) {
    motion?.abort();
    motion = reading = undefined;
    directionStatus = status;
    displayDirection();
  }
  function startDirection() {
    const sensor = window.DeviceOrientationEvent as
      | (typeof DeviceOrientationEvent & { requestPermission?: (absolute?: boolean) => Promise<string> })
      | undefined;
    if (!sensor) return stopDirection("Unavailable");
    motion = new AbortController();
    const session = motion.signal;
    directionStatus = "Finding north…";
    displayDirection();
    const denied = () => {
      if (!session.aborted) stopDirection("Access denied");
    };
    const listen = () => {
      if (session.aborted) return;
      let stream: string | undefined;
      const sample = (event: DeviceOrientationEvent) => {
        if (session.aborted || (stream && event.type !== stream)) return;
        const bearing = cameraHeading(event, window.screen?.orientation?.angle ?? window.orientation ?? 0);
        if (bearing !== undefined) stream = event.type;
        reading = bearing === undefined ? undefined : { bearing, at: performance.now() };
        directionStatus = event.absolute ? "Aim forward" : "Set on review";
        displayDirection();
      };
      window.addEventListener("deviceorientationabsolute", sample as EventListener, { signal: session });
      window.addEventListener("deviceorientation", sample, { signal: session });
      const timer = window.setTimeout(() => {
        if (!stream) {
          directionStatus = "Set on review";
          displayDirection();
        }
      }, 5000);
      session.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    };
    try {
      if (sensor.requestPermission)
        sensor.requestPermission(true).then((value) => (value === "granted" ? listen() : denied()), denied);
      else listen();
    } catch {
      denied();
    }
  }
  gps.hidden = existing;
  displayFix(location.state());
  direction.disabled = !rear;
  displayDirection();
  gps.addEventListener(
    "click",
    () => {
      if (existing) return;
      if (gps.getAttribute("aria-pressed") === "true") location.stopLocation();
      else location.locate();
    },
    { signal },
  );
  direction.addEventListener(
    "click",
    () => {
      if (!rear) return;
      if (motion) stopDirection("Off");
      else startDirection();
    },
    { signal },
  );
  const timer = window.setInterval(() => {
    if (!existing) displayFix(location.state());
    displayDirection();
  }, 1000);
  signal.addEventListener(
    "abort",
    () => {
      window.clearInterval(timer);
      location.stop();
      stopDirection("Off");
    },
    { once: true },
  );
  return () => ({
    capturedAt: Date.now(),
    bearing: currentHeading(reading),
    position: existing ? undefined : cameraPosition(project, location.state().fix),
  });
}

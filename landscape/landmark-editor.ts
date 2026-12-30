import { overviewDate } from "./imagery-date.ts";
import { sourceTime, type CameraDates } from "../shared/camera-dates.ts";
import type { GaussianView } from "../shared/gaussian.ts";
import type { PhotoAnchor } from "../shared/photo-anchors.ts";
import {
  landmark,
  landmarks,
  maxLandmarkBytes,
  type Landmarks,
  type Landmark,
  type Pixel,
} from "../shared/landmarks.ts";
import type { ViewState } from "./view.ts";
import {
  fitLandmarks,
  triangulate,
  projectPixel,
  landmarkSurvey,
  validateLandmarks,
  type LandmarkFit,
} from "./landmark-fit.ts";
import { cameraImages, planImage, referenceLines, planPreview, vintage } from "./landmark-images.ts";
import { viewport, dot, reticle, type ToScreen } from "./landmark-viewport.ts";
import { corners, matchPatch } from "./landmark-vision.ts";
import {
  landmarkShell,
  reviewPanel,
  markFields,
  photoPoint,
  reservedCopy,
  type MapReference,
} from "./landmark-panel.ts";
import { propertyFrame } from "./property-frame.ts";
import { inRing, type Site } from "./model.ts";
import type { XY } from "./types.ts";
import type { Orthophoto } from "./ortho-panel.ts";

type Panel = "edit" | "review";
type State = { data: Landmarks; confirmed: boolean };
type Params = {
  v: ViewState;
  model: GaussianView;
  hash: string;
  station: number;
  initial?: Landmarks;
  references?: Landmarks[];
  photo?: Orthophoto;
  dates?: CameraDates;
  anchor?: PhotoAnchor;
  photoPoints?: readonly PhotoAnchor[];
  done: (draft: Landmarks | undefined, station: number) => void;
};
export async function modelDigest(file: File) {
  if (!globalThis.crypto?.subtle) throw Error("Use a secure context or a local study to bind this model.");
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function validateObservations(data: Landmarks, model: GaussianView, v: ViewState) {
  const frame = propertyFrame(v.site.dataset);
  if (!frame || data.frame !== frame.label) throw Error("The study reference changed.");
  for (const m of data.marks) {
    if (!inRing([m.es[0] / frame.localMetres, m.es[1] / frame.localMetres], v.site.boundary))
      throw Error("Keep landmarks inside this study boundary.");
    for (const p of m.pixels ?? []) {
      const c = model.stations[p.station];
      if (!c || p.x >= c.lens[4] || p.y >= c.lens[5])
        throw Error("A camera pick is outside the recorded image.");
    }
  }
}
function save(data: Landmarks) {
  const blob = new Blob([JSON.stringify(data)], { type: "application/json" });
  if (blob.size > maxLandmarkBytes)
    throw Error("This file is too large. Reduce the number of camera observations.");
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.download = "Private alignment.lflandmarks";
  a.href = url;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
const gold = "#ffca6c",
  mint = "#7bf1d8",
  pink = "#ffb3c2";
function nearest<T>(p: XY, points: T[], xy: (t: T) => XY, distance: number) {
  let match: T | undefined;
  for (const t of points) {
    const [x, y] = xy(t);
    const d = Math.hypot(x - p[0], y - p[1]);
    if (d < distance) {
      distance = d;
      match = t;
    }
  }
  return match;
}
// Use the same duplicate threshold as the fit. Preserve distinct heights
// along a wall. An unknown elevation cannot distinguish two stacked marks.
function samePosition(a: Pick<Landmark, "es" | "up">, b: Pick<Landmark, "es" | "up">) {
  return (
    Math.hypot(a.es[0] - b.es[0], a.es[1] - b.es[1]) < 0.001 &&
    (a.up === undefined || b.up === undefined || Math.abs(a.up - b.up) <= 0.001)
  );
}

// Other visits may supply a mapped target only. A new mark must get its own
// ID and camera observations, even if its source used direct display XYZ.
export function mapReferences(site: Site, current: Landmarks, visits: readonly Landmarks[]) {
  const frame = propertyFrame(site.dataset);
  if (!frame || current.frame !== frame.label || current.marks.length >= 32) return [];
  const options = new Map<string, MapReference>();
  for (const visit of visits) {
    if (visit.sha256 === current.sha256 || visit.frame !== frame.label) continue;
    const record = landmarks.safeParse(visit);
    if (!record.success) continue;
    for (const { label, type, role, source, date, es, up } of record.data.marks) {
      const [e, s] = es;
      if (!inRing([e / frame.localMetres, s / frame.localMetres], site.boundary)) continue;
      if (current.marks.some((m) => samePosition(m, { es, up }))) continue;
      const key = JSON.stringify([label, type, source, date, es, up]);
      if (options.get(key)?.role !== "check")
        options.set(key, {
          label,
          type,
          role,
          source,
          date,
          es: [e, s],
          ...(up === undefined ? {} : { up }),
        });
    }
  }
  // A different label, observation date or source must not offer a reserved
  // position as a fit point in the picker. Do not merge their provenance.
  const all = [...options.values()];
  const checks = all.filter((m) => m.role === "check");
  return all.filter((m) => m.role === "check" || !checks.some((p) => samePosition(p, m)));
}

// The draft stores display XYZ losslessly. Never infer correspondence from a
// reused worksheet ID, user-edited name, near match, or different point role.
function attachedPhoto(
  mark: Landmark | undefined,
  marks: readonly Landmark[],
  photoPoints: readonly PhotoAnchor[] = [],
) {
  if (!mark?.display || !photoPoint(mark)) return;
  const same = (p: Landmark | PhotoAnchor) => p.display?.every((n, i) => n === mark.display![i]);
  if (marks.filter(same).length !== 1) return;
  const photos = photoPoints.filter(same);
  if (photos.length === 1 && photos[0].role === mark.role) return photos[0];
  return undefined;
}

export function matchedPhotoIndex(
  anchor: PhotoAnchor,
  marks: readonly Landmark[],
  photoPoints?: readonly PhotoAnchor[],
) {
  return marks.findIndex((m) => attachedPhoto(m, marks, photoPoints) === anchor);
}

function visibleStation(anchor: PhotoAnchor, model: GaussianView, station: number) {
  const visible = (i: number) => !!projectPixel(model, i, anchor.display);
  return anchor.stations.includes(station) && visible(station) ? station : anchor.stations.find(visible);
}

// Resolve only a camera stop. The photo point has no map position, height or
// map source until the user explicitly supplies those in the editor.
export function photoStation(anchor: PhotoAnchor, draft: Landmarks, model: GaussianView, station: number) {
  if (draft.marks.length >= 32)
    throw Error("Remove a landmark before adding a photo point. The limit is 32.");
  for (const m of draft.marks) {
    let xyz = m.display;
    if (m.pixels) {
      try {
        xyz = triangulate(model, m.pixels).display;
      } catch {
        // A weak existing observation is still editable and has no valid position.
      }
    }
    if (xyz && Math.hypot(...xyz.map((n, i) => n - anchor.display[i])) < 1e-8)
      throw Error("This photo point is already matched. Choose Review alignment to edit it.");
  }
  const first = visibleStation(anchor, model, station);
  if (first === undefined) throw Error("This point falls outside the recorded camera views.");
  return first;
}

export function openLandmarkEditor({
  v,
  model,
  hash,
  initial,
  station,
  done,
  photo,
  dates,
  references,
  anchor: selectedAnchor,
  photoPoints,
}: Params) {
  const d = v.site.dataset,
    frame = propertyFrame(d);
  if (!d || !frame) throw Error("Open a study with a complete projected reference first.");
  const unit = frame.localMetres;
  const relief = photo?.kind === "relief";
  const sourceName = photo?.source ?? (d.aerialCredit || "Study aerial");
  const sourceDate = photo ? photo.date || "Date unknown" : overviewDate(d);
  const width = d.width * unit,
    height = d.height * unit;
  const draft: Landmarks = initial ?? {
    format: "landform-landmarks-1",
    frame: frame.label,
    sha256: hash,
    level: { kind: "horizontal", confirmed: true },
    marks: [],
  };
  validateObservations(draft, model, v);
  // Keep only this editor's original evidence available while trying other
  // methods. The returned draft and private export carry one active method.
  const importedUp = draft.level.kind === "up" ? draft.level : undefined;
  const matched = selectedAnchor ? matchedPhotoIndex(selectedAnchor, draft.marks, photoPoints) : -1;
  if (selectedAnchor) {
    const remaining = matched < 0 ? draft : { ...draft, marks: draft.marks.filter((_, i) => i !== matched) };
    station = photoStation(selectedAnchor, remaining, model, station);
  }
  let data = draft,
    confirmed = !!initial && (initial.level.kind !== "horizontal" || initial.level.confirmed),
    mode: Panel = !selectedAnchor && initial?.marks.length ? "review" : "edit";
  let anchor: PhotoAnchor | undefined;
  let editing = -1,
    reserved = false,
    dirty = false;
  let pixels: Pixel[] = [],
    point: XY | undefined,
    choice: Pixel | undefined;
  let fit: LandmarkFit | undefined,
    reason = "";
  let preview: HTMLCanvasElement | undefined;
  let plan: Awaited<ReturnType<typeof planImage>> | undefined;
  let highlights: XY[] = [];
  const history: State[] = [];
  const refs = referenceLines(v);
  const hasBuildings = refs.lines.length > 0;
  const dialog = document.createElement("dialog");
  dialog.className = "lm-editor";
  dialog.setAttribute("aria-labelledby", "lm-title");
  dialog.innerHTML = landmarkShell(hasBuildings, relief);
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const input = (id: string) => q<HTMLInputElement>("#lm-" + id);
  const button = (id: string) => q<HTMLButtonElement>('[data-lm="' + id + '"]');
  const status = (text = "") => {
    q("#lm-status").textContent =
      text ||
      (relief
        ? "Shaded relief is derived from elevation. Check positions against independent references."
        : "");
  };
  const canvas = (id: string) => q<HTMLCanvasElement>("#lm-" + id);
  const content = q(".lm-content");
  const cameraAction = canvas("camera").getAttribute("aria-label")!;
  function markDirty() {
    dirty = true;
    content.querySelector("#lm-reference-picker")?.remove();
  }
  const images = cameraImages(model);
  if (!selectedAnchor && initial?.marks.length)
    station = initial.marks.find((m) => m.pixels)?.pixels?.[0].station ?? station;
  let current = images.frame(station);
  const lens = () => model.stations[station].lens;
  const lensPoint = (x: number, y: number): XY => [
    (x * lens()[4]) / current.image.width,
    (y * lens()[5]) / current.image.height,
  ];
  const enabled = (id: string) => input(id).checked;
  const showBuildings = () => hasBuildings && enabled("buildings");
  const coords = (p: XY): XY => [p[0] * unit, p[1] * unit];
  const role = (m: Landmark) => (m.role === "fit" ? mint : gold);

  function solve() {
    reason = "Add three or more fit points.";
    fit = undefined;
    preview = undefined;
    if (data.marks.filter((p) => p.role === "fit").length < 3) return;
    if (!confirmed && data.level.kind === "horizontal") {
      reason = "Confirm the level of the fit points or enter their individual heights.";
      return;
    }
    try {
      fit = fitLandmarks(data, model);
      preview = planPreview(model, fit, width, height);
    } catch (e) {
      reason = (e as Error).message;
    }
  }
  function drawMap(ctx: CanvasRenderingContext2D, p: ToScreen, k: number) {
    function line(points: XY[], color: string, closed: boolean, stroke: number) {
      if (!points.length) return;
      ctx.beginPath();
      for (const xy of points) ctx.lineTo(...p(xy));
      if (closed) ctx.closePath();
      ctx.strokeStyle = color;
      ctx.lineWidth = stroke;
      ctx.stroke();
    }
    if (plan) ctx.drawImage(plan.canvas, ...p([0, 0]), width * k, height * k);
    if (preview && enabled("preview")) {
      ctx.globalAlpha = 0.88;
      ctx.drawImage(preview, ...p([0, 0]), width * k, height * k);
      ctx.globalAlpha = 1;
    }
    line(v.site.boundary.map(coords), "#e6fff4bb", true, 1.5);
    if (showBuildings()) {
      for (const l of refs.lines) {
        line(l, "#10242ccb", true, 3.5);
        line(l, "#fffbdc", true, 1.5);
      }
      for (const t of refs.targets) dot(ctx, p(t.point), "#fffbdc");
    }
    if (enabled("hints")) for (const h of plan?.hints ?? []) dot(ctx, p(h), "#bee6ff");
    if (fit) {
      if (enabled("path")) {
        const track = model.stations.map((c) => {
          const [e, , s] = landmarkSurvey(fit!, c.eye);
          return [e, s] as XY;
        });
        line(track, "#0b3338", false, 4);
        line(track, "#7ce3ff", false, 2);
        const cam = model.stations[station],
          end = landmarkSurvey(fit, [
            cam.eye[0] + cam.forward[0],
            cam.eye[1] + cam.forward[1],
            cam.eye[2] + cam.forward[2],
          ]);
        const a = p(track[station]),
          b = p([end[0], end[2]]);
        const theta = Math.atan2(b[1] - a[1], b[0] - a[0]);
        ctx.save();
        ctx.translate(...a);
        ctx.rotate(theta);
        ctx.fillStyle = "#8feaff";
        ctx.beginPath();
        ctx.moveTo(3, 0);
        ctx.lineTo(24, -11);
        ctx.lineTo(24, 11);
        ctx.closePath();
        ctx.globalAlpha = 0.64;
        ctx.fill();
        ctx.restore();
        dot(ctx, a, "#8feaff");
      }
      ctx.setLineDash([5, 4]);
      line(fit.hullESm, "#a8f9c9", true, 1.4);
      ctx.setLineDash([]);
      for (const row of fit.rows) {
        const m = data.marks.find((r) => r.id === row.id)!;
        const [e, , s] = landmarkSurvey(fit, row.display);
        line([m.es, [e, s]], row.outlier ? pink : role(m), false, 2);
        reticle(ctx, p([e, s]), role(m));
      }
    }
    data.marks.forEach((m, i) => {
      if (i !== editing) dot(ctx, p(m.es), role(m), String(i + 1));
    });
    if (point) reticle(ctx, p(point), "white");
  }
  function drawCamera(ctx: CanvasRenderingContext2D, p: ToScreen, k: number) {
    ctx.drawImage(current.image, ...p([0, 0]), lens()[4] * k, lens()[5] * k);
    if (enabled("hints")) for (const h of highlights) dot(ctx, p(h), "#bee6ff");
    data.marks.forEach((m, i) => {
      if (i === editing) return;
      const pixel = m.pixels?.find((x) => x.station === station);
      const xyz = m.display ?? fit?.rows.find((r) => r.id === m.id)?.display;
      const pos = pixel ?? (xyz && projectPixel(model, station, xyz));
      if (pos) {
        ctx.globalAlpha = pixel?.station !== undefined ? 1 : 0.74;
        dot(ctx, p([pos.x, pos.y]), role(m), String(i + 1));
        ctx.globalAlpha = 1;
      }
    });
    const display = anchor?.display ?? data.marks[editing]?.display;
    const obs = display ? projectPixel(model, station, display) : pixels.find((x) => x.station === station);
    if (obs) reticle(ctx, p([obs.x, obs.y]), "white");
    if (choice) reticle(ctx, p([choice.x, choice.y]), gold);
  }
  function pickMap(pos: XY, tol: number) {
    if (mode !== "edit") return status("Choose Add landmark or select a point to edit.");
    const target =
      enabled("snap") && showBuildings() ? nearest(pos, refs.targets, (t) => t.point, tol) : undefined;
    const hint =
      enabled("snap") && enabled("hints") ? nearest(pos, plan?.hints ?? [], (h) => h, tol) : undefined;
    const xy = target?.point ?? hint ?? pos;
    if (!inRing([xy[0] / unit, xy[1] / unit], v.site.boundary))
      return status("Pick inside the study outline.");
    if (!target && !plan) return status("Wait for the study map or enter coordinates.");
    const sourced = plan?.aerial || relief;
    if (!target && photo && sourced) {
      const { canvas } = photo;
      const x = Math.floor((xy[0] * canvas.width) / width),
        y = Math.floor((xy[1] * canvas.height) / height);
      if (!canvas.getContext("2d")!.getImageData(x, y, 1, 1).data[3])
        return status("No local image here. Enter coordinates or pick a covered point.");
    }
    point = xy;
    writeCoordinates();
    input("up").value = "";
    input("source").value = target?.source ?? (sourced ? sourceName : "Study grid");
    input("date").value = (target ? target.date : sourced ? vintage(photo?.date) : null) ?? "";
    if (target && editing < 0 && !anchor) {
      input("name").value = target.label + " " + (data.marks.length + 1);
      input("kind").value = "other";
    }
    status(target ? "Mapped corner selected. Check whether this is a roof edge or a wall." : "");
    markDirty();
    updateXY();
    map.draw();
  }
  function pickCamera(pos: XY, tol: number) {
    if (mode !== "edit") return status("Choose Add landmark or select a point to edit.");
    if (anchor || photoPoint(data.marks[editing]))
      return status("The original photos locate this point. Select the matching position on the map.");
    if (data.marks[editing]?.display)
      return status("This imported feature has direct XYZ. Add a new camera landmark to replace it.");
    const [x, y] =
      enabled("snap") && enabled("hints") ? (nearest(pos, highlights, (p) => p, tol) ?? pos) : pos;
    const others = pixels.filter((p) => p.station !== station);
    if (others.length >= 12) return status("Use up to 12 camera observations per landmark.");
    pixels = [...others, { station, x, y }];
    choice = undefined;
    markDirty();
    status("");
    observations();
    camera.draw();
  }
  const map = viewport({ canvas: canvas("map"), width, height, draw: drawMap, choose: pickMap });
  const frameMarks = () => map.frame(data.marks.map((m) => m.es));
  function controls() {
    q(".lm-side").scrollTop = 0;
    if (matchMedia("(max-width:850px)").matches) q(".lm-side").scrollIntoView({ block: "start" });
  }
  const camera = viewport({
    canvas: canvas("camera"),
    width: lens()[4],
    height: lens()[5],
    draw: drawCamera,
    choose: pickCamera,
  });
  function writeCoordinates() {
    const projected = input("system").value === "grid";
    const units = frame!.projectedMetres === 1 ? "m" : frame!.projectedMetres === 0.3048 ? "ft" : "US ft";
    q("#lm-crs").textContent = frame!.crs + " · " + units;
    q("#lm-datum").textContent = frame!.datum;
    q("#lm-x").textContent = projected ? "Easting (" + units + ")" : "East (m)";
    q("#lm-y").textContent = projected ? "Northing (" + units + ")" : "South (m)";
    const xy = point && projected ? frame!.toProjected([point[0] / unit, point[1] / unit, 0]) : point;
    input("east").value = xy ? String(xy[0]) : "";
    input("south").value = xy ? String(xy[1]) : "";
  }
  function updateXY() {
    q("#lm-xy").textContent = point
      ? "East " + point[0].toFixed(2) + " m · South " + point[1].toFixed(2) + " m"
      : "Pick a corner or enter its coordinates.";
  }
  function observations() {
    if (mode !== "edit") return;
    const here = pixels.some((p) => p.station === station),
      direct = anchor?.display ?? data.marks[editing]?.display;
    button("clear").hidden = !here;
    button("use").hidden = !choice;
    button("suggest").hidden = !!direct || !pixels.length || here;
    q("#lm-hint").textContent = "";
    let rays = anchor
      ? anchor.stations.length + " original photos · " + anchor.maxPx.toFixed(2) + " px worst image error."
      : direct
        ? "Imported 3D point."
        : pixels.length === 0
          ? "Pick this detail in the camera."
          : pixels.length === 1
            ? "Move to another camera with a clear view of the same point."
            : "";
    if (pixels.length >= 2)
      try {
        const { angleDeg, pixelError } = triangulate(model, pixels);
        rays =
          pixels.length +
          " views · " +
          angleDeg.toFixed(1) +
          "° separation · " +
          pixelError.toFixed(1) +
          " px worst error.";
        if (angleDeg < 5) rays += " Choose a wider baseline.";
      } catch (e) {
        rays = (e as Error).message;
      }
    if (direct && !projectPixel(model, station, direct)) rays += " Outside this camera view.";
    q("#lm-rays").textContent = rays;
    q("#lm-shots").innerHTML = (anchor ? anchor.stations : pixels.map((p) => p.station))
      .map(
        (stop) =>
          `<button type="button" data-stop="${stop}" aria-label="Camera ${stop + 1}" aria-pressed="${stop === station}">${stop + 1}</button>`,
      )
      .join("");
  }
  function suggest() {
    const obs = pixels
      .filter((p) => p.station !== station)
      .sort((a, b) => Math.abs(a.station - station) - Math.abs(b.station - station))[0];
    if (!obs) return;
    const src = images.frame(obs.station).pixels;
    const l = model.stations[obs.station].lens;
    let near: { x: number; y: number } | undefined;
    if (pixels.length >= 2)
      try {
        const p = projectPixel(model, station, triangulate(model, pixels).display);
        if (p)
          near = {
            x: (p.x * current.pixels.width) / lens()[4],
            y: (p.y * current.pixels.height) / lens()[5],
          };
      } catch {
        /* the previous pair may be weak */
      }
    const match = matchPatch(
      src,
      (obs.x * src.width) / l[4],
      (obs.y * src.height) / l[5],
      current.pixels,
      near,
    );
    choice = undefined;
    if (match) {
      const [x, y] = lensPoint(match.x, match.y);
      choice = { station, x, y };
    }
    observations();
    q("#lm-hint").textContent = choice
      ? "Review the amber cross. Accept it only if the physical feature matches."
      : "No distinct match. Pick it manually or move closer to the last view.";
    camera.draw();
  }
  function describeStation() {
    const display = anchor?.display ?? data.marks[editing]?.display;
    const location = !display
      ? ""
      : !projectPixel(model, station, display)
        ? " · Point outside view"
        : anchor?.stations.includes(station)
          ? " · Matched photo"
          : " · Projected point";
    canvas("camera").setAttribute(
      "aria-label",
      display ? "Reconstructed camera. Match the fixed cross to the study map." : cameraAction,
    );
    q("#lm-stop").textContent =
      "Camera " +
      (station + 1) +
      " of " +
      model.stations.length +
      " · Reconstructed view" +
      location +
      (dates ? " · " + sourceTime(dates, station) : "");
  }
  function go(next: number) {
    station = Math.min(model.stations.length - 1, Math.max(0, next));
    choice = undefined;
    current = images.frame(station);
    highlights = enabled("hints") ? corners(current.pixels).map((c) => lensPoint(c.x, c.y)) : [];
    input("station").value = String(station);
    describeStation();
    button("next").disabled = station === model.stations.length - 1;
    button("previous").disabled = !station;
    camera.dimensions(lens()[4], lens()[5]);
    map.draw();
    observations();
  }
  function render(tab: Panel, index = -1, pendingAnchor?: PhotoAnchor) {
    status("");
    dirty = false;
    choice = undefined;
    mode = tab;
    const m = data.marks[index];
    reserved = reservedCopy(m);
    anchor = pendingAnchor ?? attachedPhoto(m, data.marks, photoPoints);
    editing = index;
    describeStation();
    for (const id of ["edit", "review"]) button(id).setAttribute("aria-pressed", String(tab === id));
    button("review").textContent = "Review (" + data.marks.length + ")";
    button("export").disabled = !data.marks.length;
    button("frame").disabled = !data.marks.length;
    point = m?.es;
    pixels = m?.pixels?.slice() ?? [];
    if (tab === "edit") {
      const available =
        index < 0 && references?.length
          ? mapReferences(v.site, data, references).filter((r) => !anchor || r.role === anchor.role)
          : [];
      content.innerHTML = markFields(m, data.marks.length + 1, available, pendingAnchor);
      writeCoordinates();
      input("system").onchange = writeCoordinates;
      if (available.length) {
        const picker = q<HTMLSelectElement>("#lm-reference");
        picker.onchange = () => {
          if (
            !picker.isConnected ||
            !picker.value ||
            mode !== "edit" ||
            editing !== -1 ||
            dirty ||
            point ||
            pixels.length
          )
            return;
          const ref = available[Number(picker.value)];
          if (!ref) return;
          point = [...ref.es];
          if (!anchor) input("name").value = ref.label;
          input("kind").value = ref.type;
          if (!anchor) {
            input("role").value = ref.role;
            reserved = ref.role === "check";
            input("role").disabled = reserved;
          }
          input("source").value = ref.source;
          input("date").value = ref.date ?? "";
          input("up").value = ref.up === undefined ? "" : String(ref.up);
          writeCoordinates();
          updateXY();
          markDirty();
          status(
            anchor
              ? "Map point copied. Check the feature and source date before adding it."
              : reserved
                ? "Copied as a reserved check. Verify the source and identify it in two cameras. Count a shared target once when comparing visits."
                : "Map point copied. Check the feature and source date, then mark it in two cameras from this visit.",
          );
          map.frame([...data.marks.map((m) => m.es), point]);
          observations();
        };
      }
      for (const id of ["east", "south"])
        input(id).oninput = () => {
          const a = input("east").valueAsNumber,
            b = input("south").valueAsNumber;
          point = Number.isFinite(a + b) ? [a, b] : undefined;
          if (point && input("system").value === "grid") {
            const [east, south] = frame!.fromProjected([a, b, 0]);
            point = [east * unit, south * unit];
          }
          input("up").value = "";
          input("source").value = anchor || photoPoint(m) ? "" : "Manual reference";
          input("date").value = "";
          if (relief) status();
          updateXY();
          map.draw();
        };
      if (m?.pixels?.length) go(m.pixels[0].station);
      if (m && anchor) {
        const visible = visibleStation(anchor, model, station);
        if (visible !== undefined && visible !== station) go(visible);
      }
      updateXY();
      observations();
    } else {
      content.innerHTML = reviewPanel(data, fit, reason, confirmed, !!importedUp);
      button("undo").disabled = !history.length;
      input("level").onchange = () => {
        const kind = input("level").value;
        if (kind === "up" && importedUp) commit({ ...data, level: importedUp }, true);
        else if (kind === "heights") commit({ ...data, level: { kind } }, true);
        else if (kind === "horizontal") commit({ ...data, level: { kind, confirmed: false } }, false);
        else input("level").value = data.level.kind;
      };
      if (data.level.kind === "horizontal")
        input("horizontal").onchange = () => commit(data, enabled("horizontal"));
    }
    q(".lm-side").scrollTop = 0;
    camera.draw();
    map.draw();
  }
  function commit(next: Landmarks, authorized = confirmed) {
    if (next.level.kind === "horizontal")
      next = { ...next, level: { kind: "horizontal", confirmed: authorized } };
    const validated = validateLandmarks(next, hash, frame!.label);
    validateObservations(validated, model, v);
    history.push({ data, confirmed });
    if (history.length > 12) history.shift();
    data = validated;
    confirmed = authorized;
    solve();
    render("review");
    controls();
  }
  function change(m?: Landmark) {
    const marks = data.marks.slice();
    if (m) marks[editing < 0 ? marks.length : editing] = m;
    else marks.splice(editing, 1);
    const distance = data.distance;
    const keep =
      distance &&
      [distance.a, distance.b].every(
        (id) => id !== data.marks[editing]?.id && marks.some((p) => p.id === id && p.role === "fit"),
      );
    const resetLevel =
      data.level.kind === "horizontal" && !!(m?.role === "fit" || data.marks[editing]?.role === "fit");
    commit({ ...data, marks, distance: keep ? distance : undefined }, confirmed && !resetLevel);
  }
  function storePoint() {
    if (!point) throw Error("Pick a map point or enter east and south.");
    const previous = data.marks[editing];
    if (editing < 0 && data.marks.length >= 32) throw Error("Use up to 32 landmarks.");
    const display = anchor?.display ?? previous?.display;
    const locked = anchor?.role ?? (photoPoint(previous) ? previous.role : reserved ? "check" : undefined);
    if (locked && !input("source").value.trim()) throw Error("Enter the source of this map position.");
    if (!display) {
      if (pixels.length < 2) throw Error("Pick the same feature in another camera.");
      triangulate(model, pixels);
    }
    const parsed = landmark.safeParse({
      id: previous?.id ?? (anchor ? "photo-" : reserved ? "copy-check-" : "") + crypto.randomUUID(),
      type: input("kind").value,
      role: locked ?? input("role").value,
      label: input("name").value.trim(),
      date: input("date").value.trim() || null,
      source: input("source").value.trim(),
      es: point,
      up: input("up").value ? input("up").valueAsNumber : undefined,
      ...(display ? { display } : { pixels }),
    });
    if (!parsed.success)
      throw Error("Check the name, source, height and date. Use YYYY, YYYY-MM or YYYY-MM-DD.");
    change(parsed.data);
  }
  let closed = false;
  function release() {
    if (closed) return;
    closed = true;
    map.destroy();
    camera.destroy();
    images.destroy();
    dialog.close();
    dialog.remove();
  }
  function handle(id: string) {
    if (id === "close") {
      release();

      done(data.marks.length ? data : undefined, station);
    } else if (id === "views") q(".lm-work").scrollTop = 0;
    else if (id === "frame") {
      frameMarks();
      q(".lm-work").scrollTop = 0;
    } else if (id === "edit" || id === "review") {
      render(id);
      controls();
    } else if (id === "export") {
      save(data);
      status("Saved landmark observations. Keep this location file private.");
    } else if (id === "undo") {
      const prev = history.pop();
      if (prev) {
        data = prev.data;
        confirmed = prev.confirmed;
        solve();
        render("review");
      }
    } else if (id === "save") storePoint();
    else if (id === "remove") change();
    else if (id === "cancel") {
      if (anchor && editing < 0) handle("close");
      else render(data.marks.length ? "review" : "edit");
    } else if (id === "scale") {
      const a = input("from").value,
        b = input("to").value,
        metres = input("distance").valueAsNumber;
      if (!a || !b || a === b || !(metres > 0))
        throw Error("Choose two different fit points and a positive horizontal distance.");
      commit({ ...data, distance: { a, b, metres } });
    } else if (id === "auto") commit({ ...data, distance: undefined });
    else if (id === "clear") {
      pixels = pixels.filter((p) => p.station !== station);
      markDirty();
      observations();
      camera.draw();
    } else if (id === "suggest") suggest();
    else if (id === "use" && choice) pickCamera([choice.x, choice.y], 0);
    else if (id === "next" || id === "previous") go(station + (id === "next" ? 1 : -1));
    else if (id.startsWith("map-") || id.startsWith("camera-")) {
      const a = id.startsWith("map") ? map : camera;
      if (id.endsWith("reset")) a.reset();
      else a.resize(id.endsWith("in") ? 1.6 : 1 / 1.6);
    }
  }
  const fail = (e: unknown) => {
    status((e as Error).message);
    controls();
  };
  let pending: (() => void) | undefined;
  function request(next: () => void) {
    if (!dirty) {
      next();
      return;
    }
    pending = next;
    q("#lm-status").innerHTML =
      'Discard this unfinished point? <button type="button" class="button" data-lm="discard">Discard</button> <button type="button" class="button" data-lm="stay">Keep editing</button>';
    controls();
  }
  dialog.onclick = (e) => {
    const target = (e.target as Element).closest<HTMLButtonElement>("button");
    if (!target) return;
    const { lm, point, stop } = target.dataset;
    try {
      if (lm === "stay" || lm === "discard") {
        const action = pending;
        pending = undefined;
        status("");
        if (lm === "discard") {
          dirty = false;
          action?.();
        }
      } else if (point != null)
        request(() => {
          render("edit", Number(point));
          controls();
        });
      else if (stop != null) go(Number(stop));
      else if (lm === "edit" && anchor) controls();
      else if (lm) {
        if (lm === "close" || lm === "edit" || lm === "review") request(() => handle(lm));
        else if (lm === "export" && dirty) {
          status("Add or clear this point before saving.");
          controls();
        } else handle(lm);
      }
    } catch (e) {
      fail(e);
    }
  };
  dialog.oncancel = (e) => {
    e.preventDefault();
    request(() => handle("close"));
  };
  content.oninput = (event) => {
    if (mode === "edit" && event.target !== input("system") && event.target !== input("reference"))
      markDirty();
  };
  for (const id of ["preview", "path"]) input(id).onchange = map.draw;
  input("hints").onchange = () => {
    highlights = enabled("hints") ? corners(current.pixels).map((c) => lensPoint(c.x, c.y)) : [];
    camera.draw();
    map.draw();
  };
  input("station").max = String(model.stations.length - 1);
  input("station").oninput = () => go(input("station").valueAsNumber);
  button("previous").setAttribute("aria-label", "Previous camera");
  button("next").setAttribute("aria-label", "Next camera");
  for (const id of ["map", "camera"])
    for (const cmd of ["in", "out", "reset"])
      button(id + "-" + cmd).setAttribute(
        "aria-label",
        cmd === "reset" ? "Fit " + id : "Zoom " + id + " " + cmd,
      );
  document.body.append(dialog);
  dialog.showModal();
  solve();
  // A mapped wall vertex may differ from the observed roof or casing.
  if (selectedAnchor || relief) input("snap").checked = false;
  render(mode, matched, matched < 0 ? selectedAnchor : undefined);
  go(station);
  if (data.marks.length >= 2) frameMarks();
  let credit = "Preparing study…";
  const buildingDates = [...new Set(refs.targets.map((t) => t.date ?? "Date unknown"))];
  function updateCredit() {
    const visible = showBuildings();
    q("#lm-mapped-key").hidden = !visible || !refs.targets.length;
    const buildings = !hasBuildings
      ? ""
      : !visible
        ? "Mapped buildings hidden"
        : refs.targets.length
          ? `${refs.targets.length} mapped corners (${buildingDates.length === 1 ? buildingDates[0] : "multiple sources"})`
          : "Mapped buildings";
    q("#lm-credit").textContent = [credit, buildings].filter(Boolean).join(" · ");
  }
  if (hasBuildings)
    input("buildings").onchange = () => {
      updateCredit();
      map.draw();
    };
  updateCredit();
  // Shading edges depend on the chosen light direction. Never detect image
  // corners in relief, even if the user turns camera hints and snapping on.
  const background = relief
    ? Promise.resolve({ canvas: photo.canvas, hints: [], aerial: false })
    : planImage(v, width, height, photo?.canvas);
  void background
    .then((image) => {
      if (closed) return;
      plan = image;
      credit =
        image.aerial || relief
          ? [sourceName, sourceDate].join(" · ")
          : "Elevation preview · No aerial";
      updateCredit();
      map.draw();
    })
    .catch(() => {
      if (closed) return;
      credit = "Map background unavailable";
      updateCredit();
    });
  return release;
}

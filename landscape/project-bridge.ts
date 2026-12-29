import { evidenceAtSave } from "./evidence.ts";
import { fieldAngle, fieldPosition } from "./field-observation.ts";
import { fineSurvey } from "../shared/survey.ts";
import { editGrade, gradeInfo, gradeStrokes, replayGrade, surveyDataset } from "./grade.ts";
import { mountWorkspace } from "./workspace.ts";
import { outlinePoints } from "./workspace-paint.ts";
import { sampleDrawing } from "./edit-tools.ts";
import { tracePointOnStudy } from "./flow-inspector.ts";
import type { WorkspaceBridge } from "./workspace-client.ts";
import type { Dataset, Site, Transform } from "./model.ts";
import type { ViewState } from "./view.ts";
import type { Point, Room } from "../shared/project.ts";
import type { ARExtras } from "./ar-layers.ts";
import { base64, restoreProjection } from "./offline-codec.ts";
import { snapshotSchema, type Snapshot } from "../shared/schema.ts";
import { loadStudy } from "./study.ts";
import { studyGeology } from "./geology-study.ts";
import { buildScene } from "./project-scene.ts";
import { canRefine, projectImage } from "./project-imagery.ts";

type Inputs = Pick<
  Snapshot,
  "line" | "layers" | "settings" | "surface" | "interval" | "terrain" | "exaggeration" | "field"
>;
type ProjectSite = Site & {
  location: string;
  projectField?: Snapshot["field"];
};
interface Host extends Omit<
  WorkspaceBridge,
  | "grade"
  | "gradeInfo"
  | "spacing"
  | "positionFix"
  | "gridBearing"
  | "capture"
  | "restore"
  | "name"
  | "showRoom"
  | "outlinePoints"
  | "reviewPath"
> {
  site(): ProjectSite;
  ground: ViewState["ground"];
  applyGradeSurface(dataset: Dataset): void;
  transform(site: Site): Transform | null;
  bundled?: Dataset;
  capture(): Inputs & { view: ViewState; extras: ARExtras };
  apply(site: ProjectSite, data: Snapshot): void;
  display(features: ReturnType<typeof routes>, active: boolean): void;
}

function encodeGrid(dataset: Dataset, aerial?: string) {
  const d = dataset as Dataset & { elevations: Float32Array };
  if (!(d.elevations instanceof Float32Array)) throw Error("This elevation format cannot be saved.");
  return {
    ...dataset,
    aerial,
    samples: base64(new Uint8Array(d.elevations.buffer, d.elevations.byteOffset, d.elevations.byteLength)),
  };
}
function decodeGrid(grid: NonNullable<Snapshot["grid"]>, name: string) {
  const { samples, width, height, ...meta } = grid;
  const bytes = atob(samples);
  if (bytes.length !== meta.columns * meta.rows * 4) throw Error("The saved elevation grid is incomplete.");
  const raw = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) raw[i] = bytes.charCodeAt(i);
  const elevations = new Float32Array(raw.buffer);
  let low = Infinity,
    high = -Infinity;
  for (const z of elevations) {
    if (z === -32768) continue;
    if (!Number.isFinite(z) || z < -50000 || z > 50000) throw Error("Unsupported elevation sample.");
    low = Math.min(low, z);
    high = Math.max(high, z);
  }
  if (high < low) throw Error("No usable elevation samples.");
  return {
    ...meta,
    name,
    width,
    height,
    coverage: [
      [0, 0],
      [width, 0],
      [width, height],
      [0, height],
    ],
    planningAllowed: fineSurvey(meta),
    minimumInterval: Math.max(meta.minimumInterval, (high - low) / 300),
    elevations,
    noData: -32768,
    elevationOffset: 0,
    elevationScale: 1,
  };
}
function routes(room: Room | null) {
  const feature = (id: string, label: string, color: string, points: Point[]) => ({
    id: "team-" + id,
    layer: "team",
    transient: false,
    label,
    color,
    points: points.map(([x, y]) => [x, y] as [number, number]),
    marker: points.length === 1,
    width: points.length === 1 ? 14 : 3.5,
  });
  return room
    ? [
        ...room.annotations.map((a) => ({
          ...feature(a.id, a.label, a.color, a.points),
          version: a.version,
        })),
        ...room.participants.flatMap((p) => [
          ...(p.point ? [{ ...feature(p.id, p.name, p.color, [p.point]), transient: true }] : []),
          ...(p.sketch?.length
            ? [{ ...feature("preview-" + p.id, p.name + " · Preview", p.color, p.sketch), transient: true }]
            : []),
        ]),
      ]
    : [];
}
export function plotRoom(map: SVGSVGElement, team: ReturnType<typeof routes>, scale: number) {
  map.querySelector("[data-project-room]")?.remove();
  if (!team.length) return;
  const ns = "http://www.w3.org/2000/svg";
  const group = document.createElementNS(ns, "g");
  group.setAttribute("data-project-room", "");
  group.setAttribute("pointer-events", "none");
  const occupied: Array<{ left: number; right: number; y: number }> = [];
  for (const { id, points, marker, label, color, transient } of team) {
    const [x, y] = points[0];
    const item = document.createElementNS(ns, "g");
    if (!transient) {
      item.setAttribute("data-edit-mark", id.slice("team-".length));
      item.setAttribute("pointer-events", "visiblePainted");
      item.style.cursor = "pointer";
    }
    group.append(item);
    if (marker && !transient) {
      const flag = document.createElementNS(ns, "path");
      flag.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`);
      flag.setAttribute("d", "M-1.5 0V-26Q4-28 9-26T19-27V-14Q14-12 9-14T1.5-14V0Z");
      flag.setAttribute("fill", color);
      flag.setAttribute("stroke", "white");
      flag.setAttribute("stroke-width", "2.5");
      flag.setAttribute("paint-order", "stroke");
      item.append(flag);
    }
    const mark = document.createElementNS(ns, marker ? "circle" : "polyline");
    if (marker) {
      mark.setAttribute("cx", String(x));
      mark.setAttribute("cy", String(y));
      mark.setAttribute("r", String((transient ? 7 : 5) * scale));
    } else mark.setAttribute("points", points.join(" "));
    if (transient) {
      item.setAttribute("data-live-mark", marker ? "pointer" : "preview");
      if (!marker) {
        mark.setAttribute("stroke-dasharray", 8 * scale + " " + 5 * scale);
        mark.setAttribute("stroke-opacity", ".8");
      }
    }
    mark.setAttribute("fill", marker ? color : "none");
    mark.setAttribute("stroke", marker ? "white" : color);
    mark.setAttribute("stroke-width", String((marker ? 2 : 4) * scale));
    const name = document.createElementNS(ns, "text");
    name.textContent = label.slice(0, 40);
    const left = x + (marker && !transient ? 23 : 9) * scale,
      right = left + name.textContent.length * 8 * scale;
    let baseline = y - 6 * scale;
    while (
      occupied.some((box) => box.left < right && box.right > left && Math.abs(box.y - baseline) < 15 * scale)
    ) {
      baseline += 17 * scale;
    }
    occupied.push({ left, right, y: baseline });
    name.setAttribute("x", String(left));
    name.setAttribute("y", String(baseline));
    name.setAttribute("fill", "#15382d");
    name.setAttribute("stroke", "white");
    name.setAttribute("stroke-width", String(3 * scale));
    name.setAttribute("paint-order", "stroke");
    name.style.font = "600 " + 13 * scale + "px system-ui";
    item.append(mark, name);
  }
  map.append(group);
}

export function connectWorkspace(host: Host) {
  const checkPoint = (point: [number, number]) => {
    if (tracePointOnStudy(point, host.site().boundary)) return host.checkPoint(point);
  };
  return mountWorkspace({
    ...host,
    gradeInfo: () => gradeInfo(host.site().dataset),
    grade(action) {
      const dataset = editGrade(host.site(), action, host.ground);
      host.applyGradeSurface(dataset);
      return gradeInfo(dataset);
    },
    spacing: () => host.site().dataset?.spacing ?? 3.125,
    checkPoint,
    positionFix(fix) {
      const site = host.site();
      return fieldPosition(site.dataset, host.transform(site), (x, y) => checkPoint([x, y]), fix);
    },
    gridBearing(point, degrees) {
      return fieldAngle(host.transform(host.site()), point, degrees);
    },
    reviewPath(points) {
      return sampleDrawing(
        points.length === 1 ? "pin" : "line",
        points.map(([x, y]) => [x, y]),
        host.site(),
        checkPoint,
      );
    },
    outlinePoints: (path) => outlinePoints(path, host.site(), (p) => host.checkPoint(p)),
    name: () => host.site().name,
    showRoom: (room, local) => host.display(routes(room), !!room && !local),
    finerImage: () => canRefine(surveyDataset(host.site().dataset)),
    async capture(finer = false) {
      const { view: active, extras, ...inputs } = host.capture();
      // Freeze the selected controls and completed evidence before any media
      // work. Large grids stay immutable and are shared by reference.
      const view = {
        ...active,
        maps: { ...active.maps },
        data: { ...active.data },
        edits: structuredClone(active.edits),
        atlas: {
          ...active.atlas,
          layers: { ...active.atlas.layers },
          origin: { ...active.atlas.origin },
          visible: [...active.atlas.visible],
        },
      };
      const boundaryKey = JSON.stringify(view.site.boundary);
      const { name, boundary, center } = view.site;
      const evidence = evidenceAtSave(view.atlas, view.site.savedEvidence);

      // Persist the immutable grid for the server's survey identity. The
      // portable scene is sampled from the same proposed view as the map.
      const dataset = surveyDataset(view.site.dataset);
      const kind = !dataset ? "sample" : dataset === host.bundled ? "transou" : "grid";
      const overview = dataset?.aerial;
      // The bundled map can be saved directly from Plan before Landscape has
      // mounted. Reuse its local survey asset without starting remote lookups.
      const [{ image, refined }, study] = await Promise.all([
        projectImage(dataset, finer),
        kind === "transou" && !view.data.lidar ? loadStudy().catch(() => undefined) : undefined,
      ]);
      const source = study ? { ...view, data: { ...view.data, ...study, geology: studyGeology } } : view;
      if (host.site() !== view.site) throw Error("The open study changed before it could be saved.");
      if (
        active.atlas.pending.length ||
        Object.keys(view.atlas.layers).length !== Object.keys(active.atlas.layers).length ||
        Object.entries(view.atlas.layers).some(([id, layer]) => layer !== active.atlas.layers[id]) ||
        surveyDataset(view.site.dataset) !== dataset ||
        dataset?.aerial !== overview ||
        JSON.stringify(view.site.boundary) !== boundaryKey
      )
        throw Error("Map evidence changed. Review it and save again.");
      const result = snapshotSchema.safeParse({
        evidence,
        schemaVersion: 1,
        kind,
        site: { name, boundary, center, location: host.site().location },
        grid: dataset && kind === "grid" ? encodeGrid(dataset, image) : undefined,
        gradeStrokes: gradeStrokes(view.site.dataset),
        edits: view.edits,
        ...inputs,
      });
      if (!result.success) {
        const at = result.error.issues[0].path.slice(0, 2).join(" · ");
        throw Error(
          "Review " + (at || "this survey") + ". These values are outside the supported project format.",
        );
      }
      const preferred = Object.keys(inputs.layers).filter((k) => inputs.layers[k]);
      if (inputs.layers.design) preferred.push("edits", "marks");
      return {
        snapshot: result.data,
        scene: buildScene(source, extras, image, preferred),
        imageNote: finer
          ? refined
            ? "Finer image saved."
            : image
              ? "Overview saved. Finer image unavailable."
              : "No image available."
          : "",
      };
    },
    async restore(raw) {
      const s = snapshotSchema.parse(raw);
      const dataset = s.grid
        ? decodeGrid(s.grid, s.site.name)
        : s.kind === "transou"
          ? host.bundled
          : undefined;
      if (s.kind !== "sample" && !dataset) throw Error("The base survey is unavailable.");
      const site: ProjectSite = {
        ...s.site,
        dataset,
        privateProject: true,
        savedEvidence: s.evidence,
        projectEdits: s.edits,
        projectField: s.field,
      };
      restoreProjection(site, host.transform);
      if (s.gradeStrokes?.length) site.dataset = replayGrade(site, s.gradeStrokes, host.ground);
      host.apply(site, s);
    },
  });
}

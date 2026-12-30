import { evidenceAtSave } from "./evidence.ts";
import { fieldAngle, fieldPosition } from "./field-observation.ts";
import { decodeGrid, encodeGrid } from "./project-grid.ts";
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
import { restoreProjection } from "./offline-codec.ts";
import { snapshotSchema, type Snapshot } from "../shared/schema.ts";
import { loadStudy } from "./study.ts";
import { studyGeology } from "./geology-study.ts";
import { buildScene } from "./project-scene.ts";
import { canRefine, guardProjectImage, projectImage, restoreProjectImage, retainProjectImage } from "./project-imagery.ts";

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
  saved?(keepOriginal: boolean): void;
  ground: ViewState["ground"];
  applyGradeSurface(dataset: Dataset): void;
  transform(site: Site): Transform | null;
  bundled?: Dataset;
  capture(): Inputs & { view: ViewState; extras: ARExtras };
  apply(site: ProjectSite, data: Snapshot): void;
  display(features: ReturnType<typeof routes>, active: boolean, captionKey?: string): void;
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
function overlaps(a: DOMRect, b: DOMRect, padding: number) {
  return (
    a.x < b.x + b.width + padding &&
    b.x < a.x + a.width + padding &&
    a.y < b.y + b.height + padding &&
    b.y < a.y + a.height + padding
  );
}

// The sample address normally sits to the right of its dot. Mirror that
// offset if a flag covers it, or move below the dot near the left edge.
function placeAddress(map: SVGSVGElement, label: SVGTextElement, symbols: DOMRect[], padding: number) {
  const box = label.getBBox();
  const dot = map.querySelector<SVGCircleElement>(".map-address-point");
  if (!dot || !box.width || !symbols.some((s) => overlaps(box, s, padding))) return box;
  const left = 2 * dot.cx.baseVal.value - box.x - box.width;
  const mirrored = new DOMRect(left, box.y, box.width, box.height);
  if (left >= map.viewBox.baseVal.x + padding && !symbols.some((s) => overlaps(mirrored, s, padding))) {
    label.setAttribute("dx", String(left - box.x));
    box.x = left;
  } else {
    const below = dot.cy.baseVal.value + dot.r.baseVal.value + padding;
    label.setAttribute("dy", String(below - box.y));
    box.y = below;
  }
  return box;
}

export function plotRoom(map: SVGSVGElement, team: ReturnType<typeof routes>, scale: number) {
  map.querySelector("[data-project-room]")?.remove();
  const addressLabel = map.querySelector<SVGTextElement>(".map-address-label");
  addressLabel?.removeAttribute("dx");
  addressLabel?.removeAttribute("dy");
  if (!team.length) return;
  const ns = "http://www.w3.org/2000/svg";
  const group = document.createElementNS(ns, "g");
  group.setAttribute("data-project-room", "");
  group.setAttribute("pointer-events", "none");
  const labels: SVGTextElement[] = [];
  const symbols: DOMRect[] = [];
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
      symbols.push(
        transient
          ? new DOMRect(x - 7 * scale, y - 7 * scale, 14 * scale, 14 * scale)
          : new DOMRect(x - 5 * scale, y - 28 * scale, 24 * scale, 33 * scale),
      );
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
    name.setAttribute("x", String(x + (marker && !transient ? 23 : 9) * scale));
    name.setAttribute("y", String(y - 6 * scale));
    name.setAttribute("fill", "#15382d");
    name.setAttribute("stroke", "white");
    name.setAttribute("stroke-width", String(3 * scale));
    name.setAttribute("paint-order", "stroke");
    name.style.font = "600 " + 13 * scale + "px system-ui";
    item.append(mark, name);
    labels.push(name);
  }
  map.append(group);
  // Measure once in SVG coordinates. Account for the white halos without
  // shifting the flags or changing the geometry used for selection.
  const padding = 3 * scale;
  const address = addressLabel && placeAddress(map, addressLabel, symbols, padding);
  const occupied = address?.width ? [address] : [];
  labels
    .map((label) => label.getBBox())
    .forEach((box, index) => {
      const start = box.y;
      for (const other of occupied.sort((a, b) => a.y - b.y)) {
        if (overlaps(box, other, padding)) box.y = other.y + other.height + padding;
      }
      if (box.y > start) labels[index].setAttribute("dy", String(box.y - start));
      occupied.push(box);
    });
}

export function connectWorkspace(host: Host) {
  const checkPoint = (point: [number, number]) => {
    if (tracePointOnStudy(point, host.site().boundary)) return host.checkPoint(point);
    return undefined;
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
    showRoom(room, local) {
      // A rename changes the selected caption without changing any geometry.
      // Keep the comparison key separate from all spatial and export data.
      const active = !!room && !local;
      const captionKey = active
        ? room.roomVersion ?? JSON.stringify([room.layers, room.annotations.map((a) => a.author)])
        : undefined;
      host.display(routes(room), active, captionKey);
    },
    finerImage: () => canRefine(surveyDataset(host.site().dataset)),
    async capture(finer = false, checkWorkspace) {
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
      const evidenceKey = JSON.stringify(evidence);

      // Persist the immutable grid for the server's survey identity. The
      // portable scene is sampled from the same proposed view as the map.
      const dataset = surveyDataset(view.site.dataset);
      const kind = !dataset ? "sample" : dataset === host.bundled ? "transou" : "grid";
      const checkImage = guardProjectImage(dataset);
      function assertCurrent() {
        checkWorkspace?.();
        if (host.site() !== view.site) throw Error("The open study changed before it could be saved.");
        checkImage();
        if (
          active.atlas.pending.length ||
          JSON.stringify(evidenceAtSave(active.atlas, view.site.savedEvidence)) !== evidenceKey ||
          Object.keys(view.atlas.layers).length !== Object.keys(active.atlas.layers).length ||
          Object.entries(view.atlas.layers).some(
            ([id, layer]) => layer !== active.atlas.layers[id] || view.atlas.origin[id] !== active.atlas.origin[id],
          ) ||
          surveyDataset(view.site.dataset) !== dataset ||
          JSON.stringify(view.site.boundary) !== boundaryKey
        )
          throw Error("Map evidence changed. Review it and save again.");
      }
      // The bundled map can be saved directly from Plan before Landscape has
      // mounted. Reuse its local survey asset without starting remote lookups.
      const [{ image, refined }, study] = await Promise.all([
        projectImage(dataset, finer, assertCurrent),
        kind === "transou" && !view.data.lidar ? loadStudy().catch(() => undefined) : undefined,
      ]);
      const source = study ? { ...view, data: { ...view.data, ...study, geology: studyGeology } } : view;
      assertCurrent();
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
        assertCurrent,
        onSaved() {
          // Compare against the bytes accepted by the server, even if the
          // live weather refreshed again while the request was in flight.
          if (host.site() !== view.site) return;
          view.site.savedEvidence = result.data.evidence;
          host.saved?.(!view.site.privateProject && retainProjectImage(dataset, image, refined, checkImage));
        },
        scene: buildScene(source, extras, image, preferred),
        imageNote: !image && dataset?.aerial
          ? "Image omitted. The project and Quest will open without a photograph."
          : finer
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
      if (s.grid && dataset) restoreProjectImage(dataset);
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

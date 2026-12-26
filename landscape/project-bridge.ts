import { fineSurvey } from "../shared/survey.ts";
import { mountWorkspace } from "./workspace.ts";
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

type Inputs = Pick<
  Snapshot,
  "line" | "layers" | "settings" | "surface" | "interval" | "terrain" | "exaggeration" | "field"
>;
type ProjectSite = Site & {
  location: string;
  projectField?: Snapshot["field"];
};
interface Host extends Omit<WorkspaceBridge, "capture" | "restore" | "name" | "showRoom"> {
  site(): ProjectSite;
  transform(site: Site): Transform | null;
  bundled?: Dataset;
  capture(): Inputs & { view: ViewState; extras: ARExtras };
  apply(site: ProjectSite, data: Snapshot): void;
  display(features: ReturnType<typeof routes>, active: boolean): void;
}

async function jpeg(source?: string) {
  if (!source) return;
  try {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = source;
    await image.decode();
    const ratio = Math.min(1, 1536 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * ratio));
    canvas.height = Math.max(1, Math.round(image.height * ratio));
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", 0.82);
    if (url.startsWith("data:image/jpeg") && url.length <= 2400000) return url;
  } catch {
    /* A provider may restrict cross-origin pixels. Preserve the survey. */
  }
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
    label,
    color,
    points: points.map(([x, y]) => [x, y] as [number, number]),
    marker: points.length === 1,
    width: points.length === 1 ? 14 : 3.5,
  });
  return room
    ? [
        ...room.annotations.map((a) => feature(a.id, a.label, a.color, a.points)),
        ...room.participants.flatMap((p) => (p.point ? [feature(p.id, p.name, p.color, [p.point])] : [])),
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
  for (const { points, marker, label, color } of team) {
    const [x, y] = points[0];
    const mark = document.createElementNS(ns, marker ? "circle" : "polyline");
    if (marker) {
      mark.setAttribute("cx", String(x));
      mark.setAttribute("cy", String(y));
      mark.setAttribute("r", String(7 * scale));
    } else mark.setAttribute("points", points.join(" "));
    mark.setAttribute("fill", marker ? color : "none");
    mark.setAttribute("stroke", marker ? "white" : color);
    mark.setAttribute("stroke-width", String((marker ? 2 : 4) * scale));
    const name = document.createElementNS(ns, "text");
    name.textContent = label.slice(0, 40);
    const left = x + 9 * scale,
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
    group.append(mark, name);
  }
  map.append(group);
}

export function connectWorkspace(host: Host) {
  return mountWorkspace({
    ...host,
    name: () => host.site().name,
    showRoom: (room) => host.display(routes(room), !!room),
    async capture() {
      const { view, extras, ...inputs } = host.capture();
      const { dataset, name, boundary, center } = view.site;
      const kind = !dataset ? "sample" : dataset === host.bundled ? "transou" : "grid";
      // The bundled map can be saved directly from Plan before Landscape has
      // mounted. Reuse its local survey asset without starting remote lookups.
      const [image, study] = await Promise.all([
        jpeg(dataset?.aerial),
        kind === "transou" && !view.data.lidar ? loadStudy().catch(() => undefined) : undefined,
      ]);
      const source = study ? { ...view, data: { ...view.data, ...study, geology: studyGeology } } : view;
      if (host.site() !== view.site) throw Error("The open study changed before it could be saved.");
      const result = snapshotSchema.safeParse({
        schemaVersion: 1,
        kind,
        site: { name, boundary, center, location: host.site().location },
        grid: dataset && kind === "grid" ? encodeGrid(dataset, image) : undefined,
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
        projectEdits: s.edits,
        projectField: s.field,
      };
      restoreProjection(site, host.transform);
      host.apply(site, s);
    },
  });
}

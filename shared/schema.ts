import { evidenceSchema } from "./evidence/receipt.ts";
import { z } from "zod";
import { drawable } from "./survey.ts";
import { gradeFits, gradeStrokesSchema } from "./grade.ts";
import { MAX_PROJECT_LAYERS, MAX_PROJECT_MARKS } from "./project.ts";
import {
  IMAGE_TYPES,
  VIDEO_TYPES,
  MEDIA_MAX_FILE,
  MEDIA_MAX_ITEMS,
  MEDIA_MAX_TOTAL,
  filesIn,
} from "./mark-media.ts";
import type { MarkMedia, Point, Scene } from "./project.ts";

const coordinate = z.number().min(-500000).max(500000);
const extent = z.number().positive().max(500000);
const xy = z.tuple([coordinate, coordinate]);
const elevation = z.number().min(-50000).max(50000);
export const pointSchema = z.tuple([coordinate, coordinate, elevation]);
const ring = z.array(xy).min(3).max(2048);
const text = (n = 160) =>
  z
    .string()
    .max(n)
    .regex(/^[^\x00-\x08\x0b-\x1f<>]*$/);
const id = text(220).min(1);
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const jpeg = z
  .string()
  .max(2400000)
  .regex(/^data:image\/jpeg;base64,\/9j\/[a-zA-Z0-9+/]+={0,2}$/);
export const revision = z.number().int().positive();
// The Worker only stores references. Clients validate again before offering an
// explicit choice to contact another site. Never turn a mark into a proxy.
export const mediaUrlSchema = z
  .string()
  .max(1024)
  .regex(/^https:\/\/[^@/?#\\\s]+(?:[/?#][^\s\\<>"\x00-\x1f]*)?$/i)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        !url.port &&
        z.regexes.domain.test(url.hostname) &&
        !/\.(localhost|local|internal|lan|onion|home\.arpa)$/.test(url.hostname)
      );
    } catch {
      return false;
    }
  });
const observation = {
  capturedAt: z.number().int().positive().max(8640000000000000).optional(),
  bearing: z
    .strictObject({
      degrees: z.number().int().min(0).max(359),
      source: z.enum(["compass", "manual"]),
    })
    .optional(),
};
const fileFields = {
  field: z
    .union([
      z.strictObject({
        placement: z.literal("gps"),
        accuracyM: z.number().positive().max(25),
        ...observation,
      }),
      z.strictObject({ placement: z.enum(["map", "mark"]), ...observation }),
    ])
    .optional(),
  fileId: z.uuid().regex(/^[0-9a-f-]+$/),
  bytes: z.number().int().positive().max(MEDIA_MAX_FILE),
};
const markMedia = z.union([
  z.strictObject({
    kind: z.enum(["image", "video", "link"]),
    url: mediaUrlSchema,
  }),
  z.strictObject({ kind: z.literal("image"), mime: z.enum(IMAGE_TYPES), ...fileFields }),
  z.strictObject({ kind: z.literal("video"), mime: z.enum(VIDEO_TYPES), ...fileFields }),
]) satisfies z.ZodType<MarkMedia>;
function validFiles(annotations: { media?: MarkMedia[] }[]) {
  const files = filesIn(annotations);
  return (
    new Set(files.map((m) => m.fileId)).size === files.length &&
    files.reduce((n, m) => n + m.bytes, 0) <= MEDIA_MAX_TOTAL
  );
}
export const annotationSchema = z.strictObject({
  revision,
  id: z.uuid(),
  label: text().trim().min(1),
  color,
  points: z.array(pointSchema).min(1).max(256),
  layerId: z.uuid().optional(),
  note: text(2000).optional(),
  media: z
    .array(markMedia)
    .max(MEDIA_MAX_ITEMS)
    .refine((media) => validFiles([{ media }]))
    .optional(),
});
export const annotationUpdateSchema = annotationSchema.extend({ version: revision });
export const projectLayerSchema = z.strictObject({
  revision,
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^\x00-\x1f<>]+$/)
    .refine((s) => s.toLowerCase() !== "general"),
});
export const layerUpdateSchema = projectLayerSchema.extend({ version: revision });
export const versionedDeleteSchema = z.strictObject({ revision, version: revision });
const draftId = z.uuid().refine((s) => s === s.toLowerCase());
export const projectDraftSchema = z
  .strictObject({
    layers: z
      .array(projectLayerSchema.omit({ revision: true }).extend({ id: draftId }))
      .max(MAX_PROJECT_LAYERS),
    annotations: z
      .array(annotationSchema.omit({ revision: true }).extend({ id: draftId }))
      .max(MAX_PROJECT_MARKS),
  })
  .refine(({ layers, annotations }) => {
    const ids = new Set(layers.map((l) => l.id));
    return (
      ids.size === layers.length &&
      validFiles(annotations) &&
      new Set(layers.map((l) => l.name.toLowerCase())).size === layers.length &&
      new Set(annotations.map((m) => m.id)).size === annotations.length &&
      annotations.every((m) => !m.layerId || ids.has(m.layerId))
    );
  });
export type ProjectDraft = z.infer<typeof projectDraftSchema>;
const path = z.strictObject({
  id,
  color: color.optional(),
  label: text(300).optional(),
  points: z.array(pointSchema).min(2).max(30001),
});
const pin = z.strictObject({
  color: color.optional(),
  label: text(300),
  point: pointSchema,
});
const layer = z.strictObject({
  id,
  title: text(),
  color,
  paths: z.array(path).max(30000),
  pins: z.array(pin).max(300),
  note: text(2048).optional(),
  weight: z.number().optional(),
});
const crown = z.tuple([
  coordinate,
  coordinate,
  z.number().positive().max(500),
  z.number().positive().max(32),
  z.number().min(0).max(6.284),
  z.number().min(0.5).max(1.5),
]);
const building = z.strictObject({
  points: z.array(xy).min(3).max(1024),
  ends: z.array(z.number().int().min(3).max(1024)).min(1).max(256),
  faces: z.array(z.number().int().nonnegative().max(1023)).min(3).max(4608),
  height: z.number().positive().max(4000),
  estimated: z.boolean(),
});
const cover = z.strictObject({
  source: z.enum(["lidar", "mapped", "none"]),
  crowns: z.array(crown).max(4096),
  buildings: z.array(building).max(512),
});
const dimension = z.number().int().min(2).max(253);
export const sceneSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    name: text(300),
    width: extent,
    height: extent,
    cols: dimension,
    rows: dimension,
    boundary: ring,
    elevations: z.array(elevation.nullable()).max(253 * 253),
    layers: z.array(layer).max(64),
    defaultLayers: z.array(id).max(64),
    fieldEligible: z.boolean().optional(),
    proposedGrade: z.boolean().optional(),
    terrainNote: text(240).optional(),
    flags: z.tuple([pointSchema, pointSchema]).optional(),
    image: jpeg.optional(),
    cover: cover.optional(),
  })
  .refine((s) => {
    if (s.proposedGrade && s.fieldEligible) return false;
    const ids = new Set(s.layers.map((l) => l.id));
    // Match the native reader's millifeet tolerance for projection and export roundoff.
    const inside = ([x, y]: Point) =>
      x >= -0.001 && y >= -0.001 && x <= s.width + 0.001 && y <= s.height + 0.001;
    if (s.flags && !s.flags.every(inside)) return false;
    if (s.cover) {
      const { crowns, buildings, source } = s.cover;
      if ((source === "none") !== (crowns.length === 0)) return false;
      if (!crowns.every(([x, y]) => inside([x, y, 0]))) return false;
      let nodes = 0;
      for (const { points, ends, faces } of buildings) {
        const count = points.length;
        nodes += count;
        if (nodes > 4096 || !points.every(([x, y]) => inside([x, y, 0]))) return false;
        if (ends.at(-1) !== count || ends.some((end, i) => end - (ends[i - 1] ?? 0) < 3)) return false;
        if (
          faces.length % 3 ||
          faces.length > 3 * (count + 2 * ends.length - 4) ||
          faces.some((i) => i >= count)
        )
          return false;
      }
    }
    let segments = 0,
      pins = 0;
    for (const layer of s.layers) {
      pins += layer.pins.length;
      if (pins > 300 || !layer.pins.every((pin) => inside(pin.point))) return false;
      for (const line of layer.paths) {
        segments += line.points.length - 1;
        if (segments > 30000 || !line.points.every(inside)) return false;
      }
    }
    return (
      s.elevations.length === s.cols * s.rows &&
      drawable(s.elevations, s.cols) &&
      ids.size === s.layers.length &&
      s.defaultLayers.every((k) => ids.has(k)) &&
      s.boundary.every(([x, y]) => x >= 0 && y >= 0 && x <= s.width + 0.001 && y <= s.height + 0.001)
    );
  }) satisfies z.ZodType<Scene>;

const rasterSize = z.number().int().min(2).max(2500);
const bounds = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const source = z.object({
  name: text(512),
  class: text(80).optional(),
  accuracy: z.union([text(160), z.number().nonnegative()]).nullish(),
  nativeSpacing: z.number().nullish(),
  effectiveSpacing: z.number().nullish(),
  verticalDatum: text().nullish(),
  date: text().nullish(),
  credit: text(1024).nullish(),
  seamNote: text(1024).nullish(),
  fallbackNote: text(160).optional(),
  surveys: z.array(text(400)).max(100).optional(),
});
const grid = z
  .object({
    columns: rasterSize,
    rows: rasterSize,
    spacing: z.number().min(0.05).max(10000),
    width: extent,
    height: extent,
    samples: z
      .string()
      .max(6933336)
      .regex(/^[a-zA-Z0-9+/]+={0,2}$/),
    crs: text(200),
    source: source.optional(),
    referenceFrame: bounds.optional(),
    extent: bounds.optional(),
    live: z.boolean().optional(),
    localImport: z.boolean().optional(),
    planningAllowed: z.boolean(),
    minimumInterval: z.number().positive(),
    dataPercent: z.number().min(0).max(100.01),
    verticalDatum: text().optional(),
    aerialCredit: text(1024).nullish(),
    aerialDate: text().nullish(),
    aerialNativeSpacing: z.number().nullish(),
    aerialType: text().nullish(),
    imageryCoverage: z
      .union([
        z.enum(["partial", "footprint"]),
        z.string().regex(/^(?:100|[0-9]{1,2})%$/),
        z.number().min(0).max(1),
      ])
      .nullish(),
    imageryContributions: z
      .array(z.strictObject({ date: z.iso.date(), percent: z.number().min(0).max(100) }))
      .max(32)
      .refine((rows) => rows.reduce((sum, row) => sum + row.percent, 0) <= 100.000001)
      .optional(),
    aerialPartial: z.boolean().optional(),
    aerial: jpeg.optional(),
  })
  .refine(
    (g) =>
      g.columns * g.rows <= 1300000 &&
      g.samples.length === 4 * Math.ceil((g.columns * g.rows * 4) / 3) &&
      Math.abs(g.width - g.spacing * g.columns) < 0.01 &&
      Math.abs(g.height - g.spacing * g.rows) < 0.01 &&
      (g.live
        ? !!(
            g.source &&
            g.referenceFrame &&
            !g.localImport &&
            /^EPSG:32[67](0[1-9]|[1-5]\d|6[01])$/.test(g.crs)
          )
        : !!g.localImport),
  );
const position = z.object({ x: coordinate, y: coordinate }).nullable();
const grade = z.number().min(-3).max(3);
const edits = z.object({
  field: ring.optional(),
  patches: z
    .array(
      z.object({
        kind: z.enum([
          "crop",
          "grass",
          "trees",
          "parking",
          "paved",
          "road",
          "building",
          "water",
          "avoid",
          "unknown",
        ]),
        ring,
        name: text(),
      }),
    )
    .max(60),
  marks: z.array(z.object({ point: xy, label: text(256), date: text(48) })).max(150),
  controls: z.object({
    exclude: z.boolean(),
    width: z.number().nonnegative().max(1000),
    turn: z.number().nonnegative().max(1000),
    headland: z.number().nonnegative().max(1000),
  }),
});
const setting = z.union([z.number().min(-1e7).max(1e7), text(100), z.boolean(), z.null()]);
const irrigationId = text(400)
  .min(1)
  .regex(/^[^\x22\x27<>]+$/);
const irrigationPath = z.array(xy).min(1).max(4096);
const irrigationRoutes = z
  .array(
    z.object({
      kind: z.enum(["levee", "main", "lateral", "installed", "pipe", "well", "breach", "spill"]),
      id: irrigationId,
      points: irrigationPath,
      name: text(300),
      color: color.optional(),
      marker: z.boolean().optional(),
      width: z.number().positive().max(10).optional(),
    }),
  )
  .max(500);
const irrigationFeatures = z.object({
  removed: z.array(irrigationId).max(4096),
  replaced: z.record(irrigationId, irrigationPath),
  legacy: z
    .array(z.object({ name: text(300), operation: text(20), points: irrigationPath.optional() }))
    .max(500),
});
const controls = z.record(z.string().regex(/^[a-zA-Z0-9.-]{1,80}$/), setting);
const layout = z.object({ version: z.literal(3), params: controls, serial: z.number().int().nonnegative() });
const irrigation = z
  .object({
    levees: layout.extend({ features: irrigationFeatures.extend({ added: irrigationRoutes }) }),
    tile: layout.extend({
      features: irrigationFeatures.extend({
        drawn: irrigationRoutes,
        installed: irrigationRoutes,
        exclusions: z.array(ring).max(100),
        zones: z
          .array(
            z.object({
              id: irrigationId,
              points: ring,
              spacing: z.number().min(10).max(500),
              bearing: z.number(),
              zoneLayout: text(50),
            }),
          )
          .max(100),
        outlets: z
          .array(
            z.object({
              id: irrigationId,
              point: xy,
              type: text(50).optional(),
              depth: z.number().optional(),
            }),
          )
          .max(100),
      }),
    }),
  })
  .refine(({ tile, levees }) => Number(tile.params.spacing) >= 10 && Number(levees.params.interval) >= 0.1);
const field = z.object({
  irrigation: irrigation.optional(),
  controls,
  gradeEdits: z.record(
    z.string().regex(/^[\w.-]{1,80}$/),
    z.object({ slope: z.number(), heading: z.number() }),
  ),
  split: z.array(z.tuple([xy, xy])).max(6),
  works: z
    .array(
      z.object({
        kind: z.enum(["ditch", "dam", "culvert", "drain"]),
        points: z.array(xy).min(1).max(2048),
        width: z.number(),
        depth: z.number(),
        size: z.number(),
        outDepth: z.number(),
        side: z.number(),
        riser: z.number(),
      }),
    )
    .max(128),
  brushes: z
    .array(
      z.union([
        z.object({ points: ring, delta: z.number() }),
        z.object({
          mode: text(20),
          center: xy,
          radius: z.number().positive(),
          strength: z.number(),
          target: z.number(),
          delta: z.number(),
        }),
      ]),
    )
    .max(80)
    .optional(),
  align: z.array(xy).max(4096),
  seed: xy.nullable(),
  pondSide: z.number(),
  pondModeled: z.boolean(),
  survey: z.array(xy).max(50000),
  rainPoint: xy.nullable(),
  graded: z.boolean(),
  traced: z.boolean(),
});
export const snapshotSchema = z
  .strictObject({
    schemaVersion: z.literal(1),
    kind: z.enum(["sample", "transou", "grid"]),
    site: z.object({
      name: text(300),
      location: text(512),
      boundary: ring,
      center: z
        .object({
          lon: z.number().min(-180).max(180),
          lat: z.number().min(-90).max(90),
        })
        .optional(),
    }),
    grid: grid.optional(),
    evidence: evidenceSchema.optional(),
    gradeStrokes: gradeStrokesSchema.optional(),
    edits,
    field: field.optional(),
    settings: z.strictObject({
      bearing: z.number().min(0).max(179),
      spacing: z.literal([35, 60, 90, 120, 160, 220]),
      grade,
      guideSpacing: z.literal([15, 20, 25, 40, 60, 80]),
      guideCount: z.number().int().min(0).max(4),
      maxCandidates: z.literal([2, 4, 6, 8]),
    }),
    layers: z.record(z.string().regex(/^[a-zA-Z]{1,24}$/), z.boolean()),
    surface: z.enum(["relief", "none", "aerial"]),
    interval: z.literal([1, 2, 5, 10, 20, 40, 80, 160, 320]),
    terrain: z.boolean(),
    exaggeration: z.number().min(0.1).max(20),
    line: z.object({
      mode: z.enum(["plan", "manual"]),
      grade,
      gradePreference: grade,
      bearing: z.number().min(0).max(360),
      start: position,
      destination: position,
      lineType: z.enum(["level", "graded"]),
      direction: z.enum(["both", "bearing", "ridge", "valley", "destination"]),
    }),
  })
  .refine((s) => (s.kind === "grid") === !!s.grid)
  .refine((s) => {
    if (!s.gradeStrokes?.length) return true;
    const grid =
      s.kind === "transou" ? { width: 4000, height: 2400, spacing: 3.125, columns: 1280, rows: 768 } : s.grid;
    return !!grid && gradeFits(grid, s.gradeStrokes);
  });
export type Snapshot = z.infer<typeof snapshotSchema>;

import { z } from "zod";

export const desktopOrigin = "http://127.0.0.1:8796";
export const productionOrigin = "https://landform-planner-explorer.patjackson52.workers.dev";
export const maxRequestBytes = 2_100_000;
const cellId = z.number().int().min(1).max(144);
const index = z.number().int().min(0).max(143).nullable();
const number = z.number().min(-1e10).max(1e10).nullable();
const category = z
  .string()
  .max(90)
  .regex(/^[\p{L}\p{N} ,.()/'-]+$/u)
  .nullable();

// Only aggregate facts from fixed public products. No passthrough strings,
// polygons, identifiers, individual observations or imported metadata.
const count = z.number().int().min(0).max(100000);
const percent = z.number().min(0).max(100);
const annual = z.number().int().min(1985).max(2025);
const atlasFact = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("USGS 3DHP"),
    retrieved: z.iso.date(),
    channelLines: count,
    connectors: count,
  }),
  z.strictObject({ source: z.literal("USFWS NWI"), retrieved: z.iso.date(), mappedPonds: count }),
  z.strictObject({
    source: z.literal("USDA CDL"),
    year: annual.min(2008),
    samples: count.positive(),
    grassOrPasturePct: percent,
  }),
  z.strictObject({
    source: z.literal("USGS NLCD"),
    year: annual,
    samples: count.positive(),
    forestPct: percent,
    developedPct: percent,
  }),
  z.strictObject({
    source: z.literal("NASA HLS S30"),
    date: z.iso.date(),
    validSamples: count.positive(),
    medianNDVI: z.number().min(-1).max(1),
  }),
  z.strictObject({
    source: z.literal("JRC GSW"),
    period: z.literal("1984-2024"),
    samples: count.positive(),
    peakOccurrencePct: percent,
  }),
  z.strictObject({
    source: z.literal("NASA OPERA S1"),
    date: z.iso.date(),
    samples: count.positive(),
    openWaterPct: percent,
  }),
]);
export type AtlasFact = z.infer<typeof atlasFact>;

// Deliberately omit coordinates, filenames, unstructured observations, address and local identifiers.
export const visionJob = z
  .strictObject({
    version: z.literal(1),
    image: z
      .string()
      .max(1_950_000)
      .regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/),
    columns: z.number().int().min(1).max(12),
    rows: z.number().int().min(1).max(12),
    cellFeet: z.number().positive().max(1e6),
    terrainFeet: number,
    atlas: z.array(atlasFact).min(1).max(12).optional(),
    soils: z
      .array(
        z.strictObject({
          group: category,
          drainage: category,
          topTexture: category,
          ksatUmS: number,
          waterTableCm: number,
          restrictionCm: number,
        }),
      )
      .max(144),
    rocks: z.array(z.strictObject({ lithology: category, age: category })).max(144),
    cells: z
      .array(
        z.strictObject({
          id: cellId,
          heightFt: number,
          ndvi: number,
          map: number,
          slope: number,
          relativeFt: number,
          wetness: number,
          edge: z.boolean().nullable(),
          landform: category,
          soil: index,
          rock: index,
          feature: z.enum(["roof", "water", "parking"]).nullable(),
        }),
      )
      .min(1)
      .max(144),
  })
  .refine(
    (v) =>
      new Set(v.cells.map((c) => c.id)).size === v.cells.length &&
      v.cells.every(
        (c) =>
          c.id <= v.columns * v.rows &&
          (c.soil == null || c.soil < v.soils.length) &&
          (c.rock == null || c.rock < v.rocks.length),
      ),
    "Invalid grid or evidence reference",
  );
export type VisionJob = z.infer<typeof visionJob>;
export const prediction = z.strictObject({
  summary: z.string().min(1).max(720),
  labels: z.array(z.strictObject({ id: cellId, code: z.literal([10, 30, 40, 50, 60, 80]) })).max(144),
  checks: z
    .array(
      z.strictObject({
        id: cellId,
        topic: z.enum(["Runoff", "Cover", "Soil", "Geology", "Drainage"]),
        evidence: z.string().min(1).max(320),
        verify: z.string().min(1).max(230),
      }),
    )
    .max(8),
  limits: z.string().min(1).max(480),
});
export type Prediction = z.infer<typeof prediction>;
export const report = z.strictObject({
  version: z.literal(1),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  engine: z.enum(["Codex", "Responses API"]),
  model: z.string().regex(/^[\w.:-]{1,75}$/),
  created: z.iso.datetime(),
  prediction,
});
export type Report = z.infer<typeof report>;
export function checkPrediction(raw: unknown, job: VisionJob): Prediction {
  const parsed = prediction.safeParse(raw);
  if (!parsed.success) throw Error("The model did not return a complete structured review.");
  const available = new Set(job.cells.map((c) => c.id));
  const { labels, checks } = parsed.data;
  if (
    new Set(labels.map((l) => l.id)).size !== labels.length ||
    [...labels, ...checks].some((l) => !available.has(l.id))
  )
    throw Error("The model used duplicate labels or a cell outside the analyzed image.");
  return parsed.data;
}
export async function fingerprint(job: VisionJob) {
  const message = new TextEncoder().encode(JSON.stringify(visionJob.parse(job)));
  const digest = await crypto.subtle.digest("SHA-256", message);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function verifiedReport(raw: unknown, job: VisionJob): Promise<Report> {
  const valid = report.safeParse(raw);
  if (!valid.success || valid.data.digest !== (await fingerprint(job)))
    throw Error(
      "This result does not match the prepared image and data. Import the matching result or prepare a new study.",
    );
  checkPrediction(valid.data.prediction, job);
  return valid.data;
}

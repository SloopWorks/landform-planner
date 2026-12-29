// Private session observations. A .lflandmarks file carries no image, survey
// placement, accepted transform, project identity or authorization state.
import { z } from "zod";

export const maxLandmarkBytes = 64 * 1024;
const token = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);
const text = (n: number) =>
  z
    .string()
    .min(1)
    .max(n)
    .regex(/^[^\u0000-\u001f\u007f<>]+$/)
    .refine((s) => !!s.trim());
const coordinate = z.number().min(-1e6).max(1e6);
const triple = z.tuple([coordinate, coordinate, coordinate]);
const date = z.union([z.string().regex(/^\d{4}(?:-(?:0[1-9]|1[0-2]))?$/), z.iso.date()]).nullable();

export const pixel = z.strictObject({
  station: z.int().min(0).max(4999),
  x: z.number().nonnegative().lt(32768),
  y: z.number().nonnegative().lt(32768),
});
export const landmark = z
  .strictObject({
    id: token,
    label: text(100),
    type: z.enum(["ground", "corner", "post", "roof", "tree", "other"]),
    role: z.enum(["fit", "check"]),
    source: text(240),
    date,
    es: z.tuple([coordinate, coordinate]),
    up: coordinate.optional(),
    display: triple.optional(),
    pixels: z.array(pixel).min(2).max(12).optional(),
  })
  .refine(
    ({ display, pixels }) =>
      pixels ? !display && new Set(pixels.map((p) => p.station)).size === pixels.length : !!display,
    "Use one display point or distinct camera observations.",
  );
export const landmarks = z
  .strictObject({
    format: z.literal("landform-landmarks-1"),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    frame: text(200),
    level: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("up"), direction: triple.refine((v) => Math.hypot(...v) > 1e-9) }),
      z.strictObject({ kind: z.literal("horizontal"), confirmed: z.boolean() }),
      z.strictObject({ kind: z.literal("heights") }),
    ]),
    marks: z.array(landmark).max(32),
    distance: z.strictObject({ a: token, b: token, metres: z.number().positive().max(1e6) }).optional(),
  })
  .refine(
    ({ marks }) => new Set(marks.map((m) => m.id)).size === marks.length,
    "Landmark identifiers must be unique.",
  )
  .refine(
    ({ marks, distance }) =>
      !distance ||
      (distance.a !== distance.b &&
        [distance.a, distance.b].every((id) => marks.some((m) => m.id === id && m.role === "fit"))),
    "The horizontal distance needs two distinct fit landmarks.",
  );

export type Pixel = z.infer<typeof pixel>;
export type Landmark = z.infer<typeof landmark>;
export type Landmarks = z.infer<typeof landmarks>;

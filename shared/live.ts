// /api/v1/projects/{id}/live?revision=N. Survey feet east, south, absolute height.
// There are no physical poses, durable edits, URLs or hardware identifiers in live frames.
import { z } from "zod";
import { MAX_PROJECT_LAYERS } from "./project.ts";
import { pointSchema } from "./schema.ts";

export const maxLivePeers = 12;
export const maxLiveSketch = 32;
export const liveViewSchema = z.strictObject({
  x: z.number().min(0).max(500000),
  y: z.number().min(0).max(500000),
  yaw: z.number().min(-180).max(180),
  zoom: z.number().min(0.25).max(8),
  relief: z.number().min(0.5).max(5),
  hidden: z
    .array(z.union([z.literal(""), z.uuid()]))
    .max(MAX_PROJECT_LAYERS + 1)
    .refine((ids) => new Set(ids).size === ids.length),
});
const motion = z.strictObject({
  type: z.literal("motion"),
  point: pointSchema.nullable().optional(),
  sketch: z.array(pointSchema).min(1).max(maxLiveSketch).nullable().optional(),
  view: liveViewSchema.optional(),
});
const refresh = z.strictObject({ type: z.literal("refresh") });
export const liveInputSchema = z.discriminatedUnion("type", [
  motion.refine((m) => m.point !== undefined || m.sketch !== undefined || !!m.view),
  z.strictObject({ type: z.literal("present") }),
  z.strictObject({ type: z.literal("stop") }),
  z.strictObject({ type: z.literal("ping") }),
  refresh,
]);
const peer = z.strictObject({
  id: z.uuid(),
  user: z.uuid(),
  name: z
    .string()
    .min(1)
    .max(48)
    .regex(/^[^\x00-\x1f<>]+$/),
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
  device: z.enum(["web", "quest"]),
});
const roster = z
  .strictObject({
    type: z.literal("roster"),
    self: z.uuid(),
    presenter: z.uuid().nullable(),
    epoch: z.uuid().nullable(),
    peers: z.array(peer).min(1).max(maxLivePeers),
  })
  .refine(({ peers, self, presenter, epoch }) => {
    const ids = new Set(peers.map((p) => p.id));
    return (
      ids.size === peers.length &&
      ids.has(self) &&
      (presenter === null ? epoch === null : epoch !== null && ids.has(presenter))
    );
  });
const outgoing = motion.extend({ id: z.uuid() });
export const liveFrameSchema = z.discriminatedUnion("type", [
  roster,
  outgoing,
  refresh,
  z.strictObject({ type: z.literal("pong") }),
]);
export type LiveView = z.infer<typeof liveViewSchema>;
export type LivePeer = z.infer<typeof peer>;
export type LiveRoster = z.infer<typeof roster>;
export type LiveMotion = z.infer<typeof outgoing>;
export type LiveFrame = z.infer<typeof liveFrameSchema>;
export type LiveInput = z.infer<typeof liveInputSchema>;

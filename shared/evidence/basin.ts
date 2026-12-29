import { z } from "zod";

const date = z.iso.date();
const id = z.int().nonnegative();
const basin = z.strictObject({
  fields: z.strictObject({
    fid: id,
    hybas_id: z.int().positive(),
    next_down: id.nullable(),
    sub_area: z.number().nonnegative().nullable(),
    up_area: z.number().nonnegative().nullable(),
    pfaf_id: id.nullable(),
  }),
});
const subwatershed = z.strictObject({
  objectid: id,
  huc12: z.string().regex(/^\d{12}$/),
  name: z.string().min(1).max(140).nullable(),
  tohuc: z.string().max(140).nullable(),
  areasqkm: z.number().nonnegative().nullable(),
});
export const basinRecords = z.array(basin).max(200);
export const watersheds = z.array(subwatershed).max(200);
const supplement = z.union([
  z.strictObject({ state: z.enum(["ready", "empty", "outside"]), retrieved: date }),
  z.strictObject({
    state: z.literal("failed"),
    retrieved: date,
    reason: z.enum(["timeout", "unavailable", "throttled", "invalid", "tooLarge"]),
    retryAt: z.int().nonnegative().max(8640000000000000).optional(),
  }),
]);
const fields = {
  version: z.literal(1),
  wbd: supplement,
  subwatersheds: watersheds.optional(),
};
const complete = z.strictObject({ ...fields, retrieved: date, records: basinRecords });
const retry = z.strictObject({ ...fields, part: z.literal("wbd") });
export type BasinResult = z.infer<typeof complete>;
export type WatershedResult = z.infer<typeof retry>;

export function parseBasin(value: unknown, previous?: BasinResult): BasinResult {
  const parsed = previous ? retry.safeParse(value) : complete.safeParse(value);
  if (!parsed.success) throw Error("Unexpected basin response.");
  const result = parsed.data;
  const { wbd, subwatersheds } = result;
  const state = subwatersheds ? (subwatersheds.length ? "ready" : "empty") : undefined;
  if (state ? state !== wbd.state : wbd.state === "ready" || wbd.state === "empty")
    throw Error("Inconsistent watershed supplement.");
  if ("records" in result) return result;
  if (!previous || previous.wbd.state !== "failed" || wbd.state === "outside")
    throw Error("No matching basin to retry.");
  return {
    version: 1,
    retrieved: previous.retrieved,
    records: previous.records,
    wbd,
    ...(subwatersheds ? { subwatersheds } : {}),
  };
}

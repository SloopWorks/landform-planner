import { z } from "zod";

// A browser-only, camera-to-source index for private catalog runs. Dates
// describe each source. A video source date is not the timestamp of a frame.
export const maxCameraDateBytes = 16 * 1024;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const acquired = z
  .string()
  .max(35)
  .regex(
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))?$/,
  )
  .refine((value) => !value.endsWith("-00:00") && z.iso.date().safeParse(value.slice(0, 10)).success);
const dates = z.strictObject({
  format: z.literal("landform-camera-dates-1"),
  sha256,
  sources: z
    .array(z.strictObject({ sha256: sha256.nullable(), acquired: acquired.nullable() }))
    .min(1)
    .max(48),
  cameras: z.array(z.int().nonnegative().max(47)).min(1).max(5000),
});
export type CameraDates = z.infer<typeof dates>;

export function parseCameraDates(text: string, digest: string, count: number): CameraDates {
  const message = "Check the private camera dates, timestamps and source list.";
  if (text.length > maxCameraDateBytes || new TextEncoder().encode(text).length > maxCameraDateBytes)
    throw Error(message);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw Error(message);
  }
  const result = dates.safeParse(raw);
  if (!result.success) throw Error(message);
  const data = result.data;
  if (data.sha256 !== digest || data.cameras.length !== count)
    throw Error("The dates belong to a different Gaussian file.");
  if (data.cameras.some((i) => i >= data.sources.length)) throw Error(message);
  return data;
}
export function sourceTime(data: CameraDates, station: number) {
  const source = data.cameras[station];
  const date = data.sources[source]?.acquired;
  if (!date) return "Source " + (source + 1) + " · Date unknown";
  return (
    "Source " +
    (source + 1) +
    " · " +
    date.replace("T", " ") +
    (/[+-]\d\d:\d\d$/.test(date) ? "" : " · Zone unknown")
  );
}
export function sourceSummary(data: CameraDates | undefined) {
  if (!data) return "Unknown";
  const inputs = Array.from(new Set(data.cameras), (i) => data.sources[i]);
  const dated = inputs.filter((a) => a.acquired);
  const days = new Set(dated.map((a) => a.acquired!.slice(0, 10)));
  return days.size === 1 && dated.length === inputs.length
    ? dated[0].acquired!.slice(0, 10)
    : dated.length + " of " + inputs.length + " sources dated";
}

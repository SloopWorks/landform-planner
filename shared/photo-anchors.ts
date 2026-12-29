// Private, scene-relative observations. No map targets, photographs, survey
// transformation, study frame, project identity or approval can travel here.
import type { Landmarks } from "./landmarks.ts";
import { z } from "zod";

export const maxPhotoAnchorBytes = 64 * 1024;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const clean = (max: number) =>
  z.string().refine((s) => [...s].length <= max && !/[<>\p{C}\p{Zl}\p{Zp}]/u.test(s));
const positions = z.number().min(-1e6).max(1e6);
const cameras = z.array(z.int().min(0).max(4999)).max(48);
const increasing = (a: number[]) => a.every((n, i) => !i || a[i - 1] < n);
const mark = z
  .strictObject({
    id: clean(40).refine((s) => !!s && s.trim() === s),
    label: clean(80),
    role: z.enum(["fit", "check"]),
    display: z.tuple([positions, positions, positions]),
    stations: cameras.min(3).refine(increasing),
    critical: cameras.refine(increasing),
    maxPx: z.number().min(0).max(3),
  })
  .refine(({ stations, critical }) => critical.every((i) => stations.includes(i)));
const packet = z
  .strictObject({
    format: z.literal("landform-photo-anchors-1"),
    sha256: digest,
    fingerprint: digest,
    marks: z.array(mark).min(1).max(32),
  })
  .refine(({ marks }) => new Set(marks.map((m) => m.id)).size === marks.length);

export type PhotoAnchor = z.infer<typeof mark>;
export type PhotoAnchors = z.infer<typeof packet>;

export function parsePhotoAnchors(text: string, hash: string, cameraCount: number): PhotoAnchors {
  if (!text || new TextEncoder().encode(text).length > maxPhotoAnchorBytes)
    throw Error("Choose a photo anchor file up to 64 KiB.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw Error("Choose a readable .lfanchors file.");
  }
  const result = packet.safeParse(value);
  if (!result.success) throw Error("Recheck the photo anchors and their original camera numbers.");
  const data = result.data;
  if (data.sha256 !== hash) throw Error("These photo anchors belong to a different scene.");
  if (!Number.isInteger(cameraCount) || data.marks.some((m) => m.stations.some((i) => i >= cameraCount)))
    throw Error("A photo anchor refers to a missing camera.");
  return data;
}

// A worksheet can reserve a point that an earlier draft used for fitting.
// Check the actual scene-relative point even when labels and IDs changed.
export function checkPhotoRoles(anchors?: PhotoAnchors, draft?: Landmarks) {
  if (!anchors || !draft) return;
  for (const mark of draft.marks) {
    const xyz = mark.display;
    if (!xyz) continue;
    if (anchors.marks.some((p) => p.role !== mark.role && p.display.every((n, i) => n === xyz[i])))
      throw Error(
        "The photo and map files disagree on a fit or check role. Choose matching files or review the photos alone.",
      );
  }
}

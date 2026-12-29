// Optional private lab envelope. This is a local file, never a project payload.
import { z } from "zod";
const metres = z.number().min(-1e6).max(1e6);
export const studyView = z.strictObject({
  format: z.literal("landform-study-view-1"),
  frame: z.string().min(5).max(200),
  accuracy: z.number().positive().max(0.1),
  // Add to the centered display points, not to training coordinates.
  centerEUSm: z.tuple([metres, metres, metres]),
  view: z.unknown(),
});
export type StudyOrigin = Omit<z.infer<typeof studyView>, "view">;

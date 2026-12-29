import { z } from "zod";

const views = z.number().int().min(5).max(192); // Up to four visits of 48 frames.
const errorMm = z.number().int().min(0).max(300);
export const guideFocus = {
  photos: "Prepare a photo walk",
  video: "Record a video sweep",
  quest: "Collect a Quest photo batch",
  gaps: "Investigate missing detail",
  headset: "Inspect in AR or VR",
};
export type Focus = keyof typeof guideFocus;
export const guideJob = z.strictObject({
  version: z.literal(1),
  focus: z.enum(Object.keys(guideFocus) as Focus[]),
  summary: z
    .strictObject({
      points: z.number().int().min(1).max(240000),
      prepared: views,
      registered: views,
      stops: z.number().int().min(1).max(48),
      detail: z.enum(["sparse", "stereo"]),
      checks: z.number().int().min(2).max(32),
      horizontalMm: errorMm,
      verticalMm: errorMm,
    })
    .refine((s) => s.registered >= 0.8 * s.prepared && s.registered <= s.prepared && s.stops <= s.registered)
    .nullable(),
});
export type GuideJob = z.infer<typeof guideJob>;

// Only fixed lesson identifiers enter the UI. The model cannot define actions,
// supply content, change the scene or start a sensor session.
export const guidePlan = z.strictObject({
  lessons: z
    .array(
      z.enum([
        "marks",
        "photos",
        "video",
        "quest",
        "overlap",
        "compare",
        "gaps",
        "residuals",
        "table",
        "stops",
        "headset",
      ]),
    )
    .length(3),
});
export type Lesson = z.infer<typeof guidePlan>["lessons"][number];
const needsModel: Lesson[] = ["gaps", "residuals", "table", "stops", "headset"];
export function checkGuide(raw: unknown, summary: GuideJob["summary"]) {
  const plan = guidePlan.safeParse(raw);
  if (
    !plan.success ||
    new Set(plan.data.lessons).size !== 3 ||
    (!summary && plan.data.lessons.some((step) => needsModel.includes(step))) ||
    (summary?.stops === 1 && plan.data.lessons.includes("stops"))
  ) {
    throw Error("The model returned an unavailable lesson. Use the local guide.");
  }
  return plan.data;
}

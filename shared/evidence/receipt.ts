import { z } from "zod";

// One revision's citation of a user-selected result. No endpoint, private
// footprint, raw series, device information, arbitrary text or replay token.
export const evidenceSchema = z
  .strictObject({
    version: z.literal(1),
    gridmet: z
      .strictObject({
        route: z.literal("thredds-precipitation"),
        period: z.literal("2025"),
        retrieved: z.iso.date(),
        unit: z.literal("mm"),
        total: z.number().min(0).max(1200000).nullable(),
        complete: z.int().min(0).max(12),
      })
      .refine((v) => (v.complete === 12) === (v.total !== null))
      .optional(),
  })
  .refine((v) => !!v.gridmet);
export type SavedEvidence = z.infer<typeof evidenceSchema>;

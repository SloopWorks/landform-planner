import type { Dataset } from "./model.ts";

export function tileDate(date?: string | null) {
  return date ? "Tile date " + date + " · local day unknown" : "Date unknown";
}

// Keep the stored label intact for older studies. A quarter-quad record or
// mosaic interval cannot establish the observation day of a landmark.
export function overviewDate(image?: Pick<Dataset, "aerialDate" | "aerialType">) {
  const date = image?.aerialDate;
  if (!date) return "Date unknown";
  if (image.aerialType === "Satellite imagery") return date + " UTC";
  if (image.aerialType === "Aerial imagery") return tileDate(date);
  return date + " · local day unknown";
}

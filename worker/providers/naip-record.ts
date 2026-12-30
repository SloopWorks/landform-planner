import type { ImageryDelivery } from "../../shared/sources/imagery.ts";

// Both readers have already verified the service and bounded the selected
// rows (8 legacy pins or 12 catalog items). Only the catalog has Category
// and projected geometry. Keep its footprint-sensitive revision separate.
export async function naipRecords(
  source: ImageryDelivery,
  binding: { service: string; where: string; fields: string },
  rows: readonly { attributes: Record<string, unknown> }[],
  offset = 0,
) {
  const fields = binding.fields.split(",").filter((key) => key !== "Category");
  const records = await Promise.all(
    rows.map(async ({ attributes }) => {
      const input = [
        source.id,
        source.product,
        source.version,
        binding.service,
        binding.where,
        fields.map((key) => [key, attributes[key]]),
      ];
      const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(input)));
      const hex = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
      return Number(attributes.OBJECTID) + offset + "." + hex;
    }),
  );
  return records.join(",");
}

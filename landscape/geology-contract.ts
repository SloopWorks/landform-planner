/** Fields common to Macrostrat's carto legend and its v2 point results. */
export interface GeologicRecord {
  mapId: number;
  sourceId: number;
  source: string;
  scale: string | null;
  name: string;
  age: string | null;
  ageMa: [older: number, younger: number] | null;
  lithology: string | null;
  description: string | null;
}

export type Row = Record<string, unknown>;

export function label(value: unknown, max = 200): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text || /^(?:null|undefined|n\/a)$/i.test(text)) return null;
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}

function id(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0)
    throw new Error("Invalid map identifier.");
  return value;
}

// Only use an explicit denominator in a citation. A tile zoom has no bearing on source scale.
function scale(citation: string, bucket: unknown): string | null {
  const ratio = citation.match(/\b1:\s*(?:\d+(?:\.\d+)?\s*(?:million|[mk])|\d{1,3}(?:[ ,]\d{3})+|\d{4,})\b/i);
  if (ratio) return ratio[0];
  switch (bucket) {
    case "large":
      return "Local";
    case "medium":
      return "Regional";
    case "small":
      return "Continental / national";
    case "tiny":
      return "Global";
    default:
      return null;
  }
}

// Avoid a dangling numerical property or depth without its unit or qualification.
function description(raw: unknown) {
  const text = label(raw, 1200);
  if (!text?.endsWith("…")) return text;
  const stop = text.lastIndexOf(". ");
  return stop > 0 ? text.slice(0, stop + 1) + " …" : null;
}

export function mapRecord(row: Row, reference: unknown): GeologicRecord {
  const source = label(reference, 1100),
    name = label(row.name) ?? label(row.strat_name);
  if (!source || !name) throw new Error("Missing map attribution or legend.");
  const older = row.best_age_bottom ?? row.b_age,
    younger = row.best_age_top ?? row.t_age,
    base = label(row.b_int ?? row.b_int_name),
    top = label(row.t_int ?? row.t_int_name);
  return {
    mapId: id(row.map_id),
    sourceId: id(row.source_id),
    name,
    source,
    scale: scale(source, row.scale),
    age:
      label(row.age) ??
      (base && top ? (base === top ? base : base + " to " + top) : label(row.best_int_name)),
    ageMa:
      typeof older === "number" &&
      typeof younger === "number" &&
      older >= younger &&
      younger >= 0 &&
      older <= 4600
        ? [older, younger]
        : null,
    lithology:
      label(row.lith, 360)
        ?.replace(/[{}]/g, "")
        .replace(/:(?!\s)/g, ": ")
        .replace(/,(?!\s)/g, ", ") ?? null,
    description: description(row.descrip),
  };
}

export const tileLimit = 256 * 1024;
export const pointLimit = 192 * 1024;
export const minZoom = 10;
export const maxZoom = 14;

export async function boundedBytes(response: Response, limit: number, type: string) {
  if (
    response.status !== 200 ||
    response.headers.get("content-type")?.split(";")[0].trim() !== type ||
    Number(response.headers.get("content-length")) > limit ||
    !response.body
  ) {
    await response.body?.cancel().catch(() => {});
    throw new Error("Invalid geology response.");
  }
  const reader = response.body.getReader(),
    buffer = new Uint8Array(limit);
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return buffer.slice(0, size);
    if (size + value.byteLength > limit) {
      await reader.cancel().catch(() => {});
      throw new Error("Geology response too large.");
    }
    buffer.set(value, size);
    size += value.byteLength;
  }
}

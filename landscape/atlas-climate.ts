import { parseClimate, climateIds } from "../shared/evidence/climate.ts";
import { controlledFetch, providerError, readCell } from "../shared/evidence/transport.ts";
import type { AtlasProvider } from "../shared/providers/atlas-contract.ts";

export const loadClimate: AtlasProvider = async (id, f, signal) => {
  if (!climateIds.includes(id)) throw Error("Unknown climate layer.");
  const [lon, lat] = f.toGeo(f.left + f.width / 2, f.top + f.height / 2).map((n) => Number(n.toFixed(4)));
  if (!(lat >= 24 && lat <= 50 && lon >= -125 && lon <= -66))
    throw Error("Choose a study in the contiguous US.");
  const params = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  if (id === "gridmet") params.set("format", "series-v1");
  const path = "/api/atlas/climate/" + id + "?" + params;
  const response = id === "gridmet" ? await readCell(path, signal) : await controlledFetch(path, { signal });
  if (!response.ok) throw providerError(response);
  const raw = await response.json();
  signal.throwIfAborted();
  try {
    return parseClimate(id, raw, { lat, lon });
  } catch {
    throw Error("Unrecognized climate data or reporting cell. Check the source version.");
  }
};

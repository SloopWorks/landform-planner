import { atlasSources, managedSource, type Definition } from "../shared/sources/atlas.ts";
import type { AtlasProvider } from "../shared/providers/atlas-contract.ts";

type Adapter = Pick<Definition, "id" | "family" | "route"> & { load: AtlasProvider };

// Separate executable code from the public descriptions. No implicit fallback
// to another recipient, even where multiple registered regions overlap.
export function bindProviders(
  entries: readonly Adapter[],
  legacy: ReadonlyMap<string, AtlasProvider>,
  registry = atlasSources,
) {
  const byId = new Map<string, Adapter>();
  for (const entry of entries) {
    if (byId.has(entry.id)) throw Error("Duplicate browser adapter.");
    byId.set(entry.id, entry);
  }
  return (id: string): AtlasProvider | undefined => {
    const entry = byId.get(id),
      source = registry.lookup(id);
    if (!entry && !source && !managedSource(id)) return legacy.get(id);
    if (!entry || !source?.enabled || entry.family !== source.family || entry.route !== source.route) return;
    return async (requested, frame, signal) => {
      signal.throwIfAborted();
      if (
        id !== requested ||
        !registry.choose(id, frame.toGeo(frame.left + frame.width / 2, frame.top + frame.height / 2))
      )
        throw Error("Outside the supported region for this source.");
      const layer = await entry.load(id, frame, signal);
      signal.throwIfAborted();
      if (layer.id !== id) throw Error("Unexpected data source.");
      return layer;
    };
  };
}

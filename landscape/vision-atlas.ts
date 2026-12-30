import type { AtlasLayer } from "../shared/providers/atlas-contract.ts";
import { radarDay } from "./atlas-crops.ts";
import type { AtlasFact } from "./vision-contract.ts";

// Derive the bounded snapshot from map counts and cell values only. Atlas
// summaries, labels, names and source text never go into a model request.
export function reviewFacts(layers: readonly AtlasLayer[], contributors?: Set<AtlasLayer>): AtlasFact[] {
  const result: AtlasFact[] = [];
  for (const id of ["usgs3dhp", "nwi", "cdl", "nlcd", "jrc", "opera", "hls"]) {
    const layer = layers.find(
      (l) =>
        l.id === id &&
        l.scope === "study" &&
        !l.empty &&
        l.evidence === (id === "hls" ? "observed" : "mapped"),
    );
    if (!layer) continue;
    const add = (fact: AtlasFact) => {
      contributors?.add(layer);
      result.push(fact);
    };
    if (id === "nwi" || id === "usgs3dhp") {
      const retrieved = /^Retrieved (\d{4}-\d{2}-\d{2})$/.exec(layer.date)?.[1];
      const features = layer.features;
      if (!retrieved || !features?.length || features.length > 10000) continue;
      if (id === "nwi") {
        const ponds = features.filter((f) => f.label === "Freshwater Pond");
        const ids = ponds.map((f) => f.properties?.sourceId);
        if (ids.every((v) => v != null))
          add({ source: "USFWS NWI", retrieved, mappedPonds: new Set(ids).size });
      } else
        add({
          source: "USGS 3DHP",
          retrieved,
          channelLines: features.filter((f) => f.label === "Channel Line").length,
          connectors: features.filter((f) => f.dashed).length,
        });
      continue;
    }
    const seen = new Set<string>();
    for (const { date, grid } of [...(layer.frames ?? [])].reverse()) {
      if (!grid || seen.has(date) || grid.values.length > 100000) continue;
      const v = grid.values.filter((x): x is number => x !== null && Number.isFinite(x));
      const samples = v.length;
      if (!samples) continue;
      const pct = (predicate: (k: number) => boolean) =>
        Math.round((1000 * v.filter(predicate).length) / samples) / 10;
      if (id === "cdl" || id === "nlcd") {
        const year = Number(date);
        if (!/^\d{4}$/.test(date) || year < (id === "cdl" ? 2008 : 1985) || year > 2025) continue;
        if (id === "cdl")
          add({ source: "USDA CDL", year, samples, grassOrPasturePct: pct((k) => k === 176) });
        else
          add({
            source: "USGS NLCD",
            year,
            samples,
            forestPct: pct((k) => k >= 41 && k <= 43),
            developedPct: pct((k) => k >= 21 && k <= 24),
          });
      } else if (id === "jrc") {
        if (date !== "2024" || !v.every((k) => k >= 0 && k <= 100)) continue;
        add({
          source: "JRC GSW",
          period: "1984-2024",
          samples,
          peakOccurrencePct: v.reduce((a, b) => Math.max(a, b), 0),
        });
      } else {
        if (!/^\d{4}-\d\d-\d\d$/.test(date)) continue;
        if (id === "opera")
          add({ source: "NASA OPERA S1", date, samples, openWaterPct: pct((k) => k === 1) });
        else {
          if (!v.every((k) => k >= -1 && k <= 1)) continue;
          v.sort((a, b) => a - b);
          const medianNDVI = Math.round(50 * (v[samples >> 1] + v[(samples - 1) >> 1])) / 100;
          add({ source: "NASA HLS S30", date, validSamples: samples, medianNDVI });
        }
      }
      seen.add(date);
      if (seen.size === (id === "jrc" || id === "opera" ? 1 : 2)) break;
    }
  }
  return result;
}

// Only layers that supplied a displayed fact can invalidate this review.
// Keep their identities in memory, outside the versioned job and its digest.
export function captureReviewFacts(eligible: () => readonly AtlasLayer[]) {
  const contributors = new Set<AtlasLayer>();
  const facts = reviewFacts(eligible(), contributors);
  function check() {
    if (!contributors.size) return;
    const current = eligible();
    for (const layer of contributors)
      if (!current.includes(layer))
        throw new DOMException("The atlas summaries changed. Prepare a new preview.", "AbortError");
  }
  return { facts, check };
}

export function factText(f: AtlasFact) {
  const time =
    "retrieved" in f ? "retrieved " + f.retrieved : "year" in f ? f.year : "date" in f ? f.date : f.period;
  const lead = f.source + " · " + time + " · ";
  switch (f.source) {
    case "USGS 3DHP":
      return lead + f.channelLines + " channel lines, " + f.connectors + " routing connectors";
    case "USFWS NWI":
      return lead + f.mappedPonds + " mapped ponds";
    case "USDA CDL":
      return lead + f.grassOrPasturePct + "% grass or pasture, " + f.samples + " samples";
    case "USGS NLCD":
      return lead + f.forestPct + "% forest, " + f.developedPct + "% developed, " + f.samples + " samples";
    case "NASA HLS S30":
      return lead + "Median NDVI " + f.medianNDVI + ", " + f.validSamples + " valid samples";
    case "JRC GSW":
      return lead + "Peak water occurrence " + f.peakOccurrencePct + "%, " + f.samples + " samples";
    case "NASA OPERA S1":
      return f.source + " · " + radarDay(f.date) + " · Observation day unverified · " +
        f.openWaterPct + "% open water, " + f.samples + " mapped samples";
  }
}

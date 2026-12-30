import { convert } from "../shared/evidence/units.ts";
import { cell, classify, current, frameFor, nearestFeature } from "./atlas.ts";
import { comparableHls, hlsNdvi } from "./atlas-comparison.ts";
import { areaBox } from "./atlas-imagery-area.ts";
import { center, contains, groundValue, inRing } from "./model.ts";
import type { AtlasFrame } from "../shared/providers/atlas-contract.ts";
import type { ViewState } from "./view.ts";
import type { XY } from "./types.ts";

type Signal = {
  title: string;
  body: string;
  source: string;
  inputs?: { id: string; date: string }[];
  operation?: string;
};
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const sample = (f: AtlasFrame | undefined, p: XY) => (f?.grid ? cell(f.grid, p) : null);
function category(f: AtlasFrame | undefined, p: XY) {
  return f?.grid ? classify(f.grid, sample(f, p))?.label : undefined;
}

function water(v: ViewState): Signal[] {
  const { atlas: a, probe: p, data, u } = v,
    { layers } = a;
  const signals: Signal[] = [];
  const crossing = nearestFeature(p, layers.crossings?.features ?? []);
  if (crossing && crossing.distance <= 100)
    signals.push({
      source: "crossings",
      title: "Check the road crossing",
      body:
        "A possible stream crossing is " +
        u.format(crossing.distance, "ft", 0) +
        " away. Check for a pipe and its outlet after rain.",
    });
  const pond = nearestFeature(
    p,
    layers.nwi?.features?.filter((f) => f.kind === "polygon" && /pond/i.test(f.label)) ?? [],
  );
  if (pond) {
    const inside = contains(p, pond.feature.paths);
    const target = inside ? p : center(pond.feature.paths[0]);
    if (inRing(target, v.site.boundary) && contains(target, pond.feature.paths)) {
      const radar = frameFor(a, "opera"),
        history = frameFor(a, "jrc");
      const wet = sample(history, target),
        radarClass = category(radar, target);
      const evidence: string[] = [];
      if (history && wet != null)
        evidence.push("JRC detected water in " + wet + "% of valid observations (" + layers.jrc.date + ")");
      if (radar && radarClass)
        evidence.push(
          "the OPERA preview shows " +
            radarClass.toLowerCase() +
            " (requested catalog day " +
            radar.date +
            ", observation day unverified)",
        );
      if (evidence.length) {
        signals.push({
          inputs: [
            { id: "nwi", date: layers.nwi.date },
            ...(history && wet != null ? [{ id: "jrc", date: history.date }] : []),
            ...(radar && radarClass ? [{ id: "opera", date: radar.date }] : []),
          ],
          operation: inside ? "pond-probe-v1" : "pond-interior-v1",
          source: a.id === "jrc" && radarClass ? "opera" : wet != null ? "jrc" : "opera",
          title: inside
            ? "Inside a mapped pond"
            : "Nearest mapped pond · " + u.format(pond.distance, "ft", 0) + " away",
          body:
            (inside ? "At the probe, " : "At an interior pond sample, ") +
            evidence.join(" and ") +
            ". Small ponds can be missed.",
        });
      }
    }
  }
  // A routing connector crossing open water is not a mapped channel.
  const channel = nearestFeature(
    p,
    layers.usgs3dhp?.features?.filter(
      (f) => f.kind === "line" && /channel|stream|river/i.test(f.label) && !/connector/i.test(f.label),
    ) ?? [],
  );
  const area = groundValue(data.terrain?.areaFt2, ...p);
  if (channel && area !== null && area > 0) {
    const extent =
      area >= 43560
        ? u.format(area / 43560, "acres", 2)
        : Math.round(area * u.factor("ft") ** 2).toLocaleString("en-US") + " " + u.symbol("ft") + "²";
    const partial = groundValue(data.terrain?.partial, ...p) === 1;
    signals.push({
      source: "usgs3dhp",
      title: "Where does runoff go?",
      body:
        extent +
        " drains toward the probe in the terrain model" +
        (partial ? " (partial catchment)" : "") +
        ". The nearest mapped channel is " +
        u.format(channel.distance, "ft", 0) +
        " away in plan view. Verify the connection.",
    });
  }
  return signals;
}

function planting(v: ViewState): Signal[] {
  const { data, probe: p, atlas: a } = v;
  const unit = data.soils.units.find((s) => contains(p, s.rings));
  const wetland = a.layers.nwi?.features?.find((f) => f.kind === "polygon" && contains(p, f.paths));
  const cover = frameFor(a, "landfire"),
    label = category(cover, p);
  const wetness = groundValue(data.terrain?.wetness, ...p);
  const partial = groundValue(data.terrain?.partial, ...p) === 1;
  const notes: Signal[] = [];
  if (wetland)
    notes.push({
      title: "Check the water’s edge",
      source: "nwi",
      body:
        "The probe intersects mapped " +
        wetland.label.toLowerCase() +
        " habitat. Confirm the boundary and how long water stands before choosing a planting line.",
    });
  if (label && cover && unit?.drainage) {
    notes.push({
      title: "Check the plant community",
      source: "landfire",
      body:
        cover.date +
        " LANDFIRE shows " +
        label +
        " on soil mapped as " +
        unit.drainage.toLowerCase() +
        ". Compare this 30 m classification with actual cover.",
    });
  }
  if (wetness !== null && unit?.drainage)
    notes.push({
      title: "Check moisture after rain",
      source: "plants",
      body:
        "Terrain wetness index " +
        wetness.toFixed(1) +
        (partial ? " (partial catchment)" : "") +
        " on " +
        unit.drainage.toLowerCase() +
        " soil. A field check can distinguish temporary pooling from persistent wetness.",
    });
  return notes;
}

function calendar(v: ViewState): Signal[] {
  const { month: i, layers: l, id } = v.atlas;
  const month = months[i];
  if (!month) return [];
  const count = (key: string, label: string) => {
    const row = l[key]?.series?.find((s) => s.label === label);
    return row?.dates[i] === month ? (row.values[i] ?? null) : null;
  };
  const insects = count("gbif", "Insects"),
    yes = count("phenology", "Open flowers"),
    checks = count("phenology", "Yes or no"),
    bees = count("bees", "Bee specimens");
  const signals: Signal[] = [];
  if (insects !== null && l.phenology) {
    const flowering =
      yes !== null && checks !== null && checks > 0
        ? yes + " of " + checks + " plant checks recorded open flowers"
        : "No yes/no flower checks are available";
    signals.push({
      source: id === "phenology" ? "gbif" : "phenology",
      title: month + " · regional activity",
      body:
        insects.toLocaleString("en-US") +
        " insect records in GBIF. " +
        flowering +
        ". The two 2021–2025 searches cover different areas. They cannot show a pollinator visit.",
    });
  }
  if (l.bees && l.gbif) {
    const result =
      bees === null
        ? "No matching Bee Lab records this month."
        : bees.toLocaleString("en-US") + " records in the wider Bee Lab cell.";
    const years = l.bees.metrics?.find(([key]) => key === "Sample years")?.[1];
    const period =
      years && years.length < 36
        ? "The wider search returned records for " + years + "."
        : "Sampling effort varies across the 2000–2025 search.";
    signals.push({
      source: id === "bees" ? "gbif" : "bees",
      title: month + " · bee collections",
      body: result + " " + period + " Keep these separate from nearby GBIF counts.",
    });
  }
  return signals;
}

// Compare the same calendar months at the probe. Regional medians can remain
// available when this specific location is masked. Never fill from that series.
function vegetation(v: ViewState, year?: string): Signal | undefined {
  const { atlas: a, probe: p } = v;
  const selected = a.id === "hls" ? current(a) : undefined;
  const saved = a.origin.hls === "sample";
  const at = (f: AtlasFrame) => (saved ? sample(f, p) : hlsNdvi(f, p));
  const indexLabel = saved ? "Study cell center NDVI was " : "Probe NDVI was ";
  const all = a.layers.hls?.frames?.filter((f) => f.grid?.unit === "NDVI") ?? [];
  const frames = all.filter((f) => !year || f.date.slice(0, 4) === year);
  const selectedValue = selected && at(selected);
  if (!frames.length || (selected && selectedValue === undefined)) return;
  if (selected && selectedValue === null)
    return {
      source: "hls",
      title: saved ? "No clear sample at the study cell center" : "No clear probe sample",
      body:
        "The " +
        selected.date +
        " vegetation index is unavailable here. Compare another date before judging crop condition.",
    };
  const clear = frames.filter((f) => at(f) != null);
  const target = selected ?? clear.at(-1);
  if (!target) return;
  const yy = Number(target.date.slice(0, 4));
  const pinned = selected && a.pin >= 0;
  const previous = pinned
    ? a.layers.hls.frames?.[a.pin]
    : all.find((f) => f.date.slice(0, 7) === String(yy - 1) + target.date.slice(4, 7));
  const prior = previous && at(previous);
  const value = selected ? selectedValue : at(target);
  if (value == null) return;
  // Saved readings give seasonal context but cannot support a pinned map comparison.
  if (previous && prior != null && (saved ? !pinned : comparableHls(previous, target, areaBox(a))))
    return {
      source: "hls",
      title: "Compare the same month",
      body:
        indexLabel +
        prior.toFixed(2) +
        " on " +
        previous.date +
        " and " +
        value.toFixed(2) +
        " on " +
        target.date +
        ". Verify crop stage and management before inferring stress.",
    };
  return {
    source: "hls",
    title: "Usable vegetation sample",
    body:
      indexLabel +
      value.toFixed(2) +
      " on " +
      target.date +
      (saved ? ". Usable samples at this center on " : ". Usable probe samples on ") +
      clear.length +
      " of " +
      frames.length +
      " loaded dates" +
      (year ? " in " + year : "") +
      ". Verify crop stage.",
  };
}

function fields(v: ViewState): Signal[] {
  const { atlas: a, probe: p } = v;
  const year = current(a)?.date.slice(0, 4) ?? (a.id === "csb" ? a.layers.csb?.date.slice(0, 4) : undefined);
  const cdl = a.layers.cdl?.frames ?? [];
  const frame = year ? cdl.find((f) => f.date === year) : cdl.at(-1);
  const recommendations: Signal[] = [];
  const title = category(frame, p);
  if (title && frame) {
    const previous = cdl.find((f) => Number(f.date) === Number(frame.date) - 1),
      prior = category(previous, p);
    const sharing =
      Number(frame.date) === 2024 && prior
        ? "The grid changed from 30 m to 10 m."
        : "Check field records to confirm what was grown.";
    if (previous && prior)
      recommendations.push({
        source: "cdl",
        title: "Annual classes at the probe",
        body: previous.date + " · " + prior + ". " + frame.date + " · " + title + ". " + sharing,
      });
    else if (a.layers.csb?.features?.some((f) => f.kind === "polygon" && contains(p, f.paths)))
      recommendations.push({
        source: "csb",
        title: "Check the field boundary",
        body:
          "CDL maps " +
          title +
          " in " +
          frame.date +
          ". Estimated fields share CDL inputs, so confirm the working edge on site.",
      });
  }
  const match = vegetation(v, year ?? frame?.date);
  if (match) recommendations.push(match);
  return recommendations;
}

function model(v: ViewState): Signal[] {
  const { atlas: a, probe: p } = v;
  const frames = a.layers.alphaearth?.frames;
  const date = current(a)?.date.slice(0, 4);
  const frame = date ? frames?.find((f) => f.date === date) : frames?.at(-1);
  const value = sample(frame, p);
  if (!frame || value === null) return a.id === "alphaearth" ? [] : fields(v);
  const analog = frame.grid?.unit === "similarity";
  const label = analog ? "Similarity" : "Change distance";
  const years = a.layers.alphaearth.date.match(/\b\d{4}\b/g);
  const reference = analog ? years?.at(-1) : years?.[0];
  const comparison =
    label +
    " " +
    value.toFixed(3) +
    (reference ? (analog ? " to the " + reference + " reference" : " since " + reference) : "") +
    ". ";
  const signals: Signal[] = [];
  for (const key of ["nlcd", "cdl"]) {
    const history = a.layers[key]?.frames;
    const name = category(
      history?.find((f) => f.date === frame.date),
      p,
    );
    if (!name) continue;
    // Resized annual classes can describe the current map. They do not
    // verify a period change or the native cells behind the model result.
    signals.push({
      operation: analog ? "reference-similarity-v1" : "period-change-v1",
      inputs: [
        { id: "alphaearth", date: frame.date },
        ...(reference ? [{ id: "alphaearth", date: reference }] : []),
        { id: key, date: frame.date },
      ],
      title: frame.date + " · compare satellite evidence",
      source: key,
      body:
        comparison +
        key.toUpperCase() +
        " shows " +
        name +
        " in " +
        frame.date +
        " for visual context. Check imagery from matching seasons.",
    });
    break;
  }
  const slope = groundValue(v.data.terrain?.slopePct, ...p);
  if (slope !== null)
    signals.push({
      source: "alphaearth",
      title: "Check terrain and shadows",
      body:
        frame.date +
        " · " +
        comparison +
        "Local grade is " +
        slope.toFixed(1) +
        "%. Check shadows and land management before identifying a cause.",
    });
  const hls = vegetation(v, frame.date);
  if (hls) signals.push(hls);
  return signals;
}

function climate(v: ViewState): Signal[] {
  const {
    atlas: { layers: l, id },
    u,
  } = v;
  const normals = l.prism?.series?.find((s) => s.label === "Normal rainfall" && s.unit === "in");
  const recent = l.gridmet?.series?.find(
    (s) => ["Monthly rain", "Monthly precipitation"].includes(s.label) && s.unit === "in",
  );
  if (!normals || !recent) return [];
  const inputs = [
    { id: "prism", date: l.prism.date },
    { id: "gridmet", date: l.gridmet.date },
  ];
  const weather = l.gridmet.weather;
  const source = id === "prism" ? "gridmet" : "prism";
  const monthly = months.flatMap((month, i) => {
    const normal = normals.values[i];
    // Use the numeric observation, including its missing flag. The inches
    // rounded for a chart are only the legacy study's compatibility path.
    const depth = weather?.months[i]?.sum;
    const rain = weather ? (depth == null ? null : convert(depth, "mm", "in")) : recent.values[i];
    return normals.dates[i] === month && recent.dates[i] === month && normal != null && rain != null
      ? [{ month, rain, normal }]
      : [];
  });
  if (!monthly.length) return [];
  const amount = (v: number) => u.format(v, "in", 2);
  const year = l.gridmet.date;
  const largest = monthly.reduce((x, y) =>
    Math.abs(x.rain - x.normal) > Math.abs(y.rain - y.normal) ? x : y,
  );
  const signals: Signal[] = [];
  if (monthly.length === 12) {
    const difference = monthly.reduce((sum, s) => sum + s.rain - s.normal, 0);
    signals.push({
      source,
      inputs,
      operation: "annual-precipitation-anomaly-v1",
      title: year + " · regional precipitation",
      body:
        "Summing the gridMET months gives " +
        (Math.abs(difference) < 0.005
          ? "near"
          : u.format(Math.abs(difference), "in", 1) + (difference > 0 ? " above" : " below")) +
        " the " +
        l.prism.date +
        " PRISM normal. The two products use different grid sizes.",
    });
  }
  signals.push({
    source: "gridmet",
    inputs,
    operation: "largest-comparable-month-v1",
    title: largest.month + " · largest difference",
    body:
      "The " +
      year +
      " estimate was " +
      amount(largest.rain) +
      " versus a normal of " +
      amount(largest.normal) +
      ". " +
      monthly.length +
      " months can be compared. Check local gauges.",
  });
  return signals;
}

export function signals(v: ViewState): Signal[] {
  const lens = v.atlas.lens;
  if (lens === "wildlife") return calendar(v);
  if (lens === "climate") return climate(v);
  if (lens === "sources" || !inRing(v.probe, v.site.boundary)) return [];
  if (lens === "plant") return planting(v);
  if (lens === "model") return model(v);
  if (lens === "water") return water(v);
  return fields(v);
}

import { overviewDate } from "./imagery-date.ts";
import { frameFor } from "./atlas.ts";
import type { Surface } from "./ar-surfaces.ts";
import type { ARLayer } from "../shared/ar-contract.ts";
import type { ViewState } from "./view.ts";
import { metresPerFoot, propertyFrame } from "./property-frame.ts";
import { groundValue, contains } from "./model.ts";
import { escape, rows } from "./markup.ts";

type Evidence =
  "Observed" | "Mapped" | "Derived" | "Modeled" | "Proposed" | "Reference" | "Inferred" | "Simulated";
interface Source {
  key: string;
  title: string;
  evidence: Evidence;
  // Some providers report a release or composite window only.
  dates: { role: "Source date" | "Image date" | "Data period" | "Provider date"; value: string }[];
  credits: string[];
  inputs: string[];
}
const kind: Record<string, Evidence> = {
  observed: "Observed",
  mapped: "Mapped",
  modeled: "Modeled",
  proposed: "Proposed",
  reference: "Reference",
  ai: "Inferred",
  online: "Inferred",
  design: "Proposed",
  wetness: "Derived",
  landforms: "Derived",
  index: "Derived",
  cloud: "Observed",
};

export function overviewCoverage(value?: string | number | null) {
  if (typeof value !== "number") return value ?? "Unknown";
  if (!Number.isFinite(value) || value < 0 || value > 1) return "Unknown";
  if (value > 0.999 && value < 1) return ">99.9%";
  if (value > 0 && value < 0.001) return "<0.1%";
  return (value * 100).toFixed(1) + "%";
}

// A read-only projection of the current study. No downloads or storage.
// Surface records are lazy: retain their draw functions until a renderer needs pixels.
export function propertyCatalog(v: ViewState, aerial: boolean, layers: Surface[], lines: ARLayer[]) {
  const d = v.site.dataset;
  const reference = propertyFrame(d);
  const entries = new Map<string, Source>();
  const surfaces = new Map<string, Surface>();
  function add(key: string, title: string, evidence: Evidence, inputs: string[] = []) {
    const source: Source = { key, title, evidence, inputs, dates: [], credits: [] };
    entries.set(key, source);
    return source;
  }
  const ground = add(
    "ground",
    d?.proposedGrade
      ? "Proposed grade"
      : d?.source?.name ||
          (d?.localImport ? "Imported elevation" : d ? "Elevation grid" : "Simulated terrain"),
    d?.proposedGrade ? "Proposed" : d ? "Mapped" : "Simulated",
  );
  if (d?.source?.date) ground.dates.push({ role: "Source date", value: d.source.date });
  add("relief", "Shaded terrain", d ? "Derived" : "Simulated", ["ground"]);
  if (aerial) {
    const image = add("aerial", "Aerial imagery", "Mapped");
    if (d?.aerialDate) image.dates.push({ role: "Image date", value: overviewDate(d) });
    if (d?.aerialCredit) image.credits.push(d.aerialCredit);
    if (d?.imageryCoverage != null || d?.imageryContributions?.length)
      image.credits.push("Overview coverage · " + overviewCoverage(d.imageryCoverage));
    for (const input of d?.imageryContributions ?? [])
      image.credits.push(input.date + " · " + input.percent.toFixed(1) + "% of overview pixels");
  }
  for (const s of layers) {
    const a = v.atlas.layers[s.id];
    const surface = add(
      s.id,
      s.title,
      kind[a?.evidence ?? s.id] ?? "Mapped",
      s.id === "wetness" || s.id === "landforms" ? ["ground"] : [],
    );
    surfaces.set(s.id, s);
    if (a) {
      surface.credits.push(a.credit);
      if (a.date) surface.dates.push({ role: "Provider date", value: a.date });
      const period = frameFor(v.atlas, s.id)?.date;
      if (period && period !== a.date) surface.dates.push({ role: "Data period", value: period });
    } else {
      const sources = ["soil", "subsurface", "flood"].includes(s.id)
        ? v.data.soils.sources
        : ["cover", "surfaces", "canopy", "cloud"].includes(s.id)
          ? v.data.cover.sources
          : [];
      for (const provider of sources) {
        surface.credits.push([provider.label, provider.date].filter(Boolean).join(" · "));
      }
    }
  }
  for (const line of lines) {
    const water = line.id === "flow";
    add("line/" + line.id, line.title, water ? "Modeled" : "Reference", water ? ["ground"] : []);
  }
  return { reference, entries, surfaces, lines, ground };
}

export function evidenceDetails(
  v: ViewState,
  catalog: ReturnType<typeof propertyCatalog>,
  selected: string,
  overlay: string,
  comparison: boolean,
) {
  const { reference, entries, ground } = catalog;
  const source = entries.get(selected) ?? entries.get("relief")!;
  const info: [string, string][] = [
    ["Surface", source.evidence],
    ["Ground", ground.title],
    [v.site.dataset?.proposedGrade ? "Base grid date" : "Ground date", ground.dates[0]?.value ?? "Unknown"],
  ];
  for (const date of source.dates) info.push([date.role, date.value]);
  const vector = entries.get("line/" + overlay);
  if (vector) info.push([vector.title, vector.evidence]);
  const d = v.site.dataset;
  if (d) {
    info.push([
      "Grid spacing",
      (d.spacing * metresPerFoot(d)).toLocaleString("en-US", { maximumSignificantDigits: 4 }) + " m",
    ]);
    info.push(
      ["Horizontal", d.crs || "Unknown"],
      ["Heights", d.verticalDatum || d.source?.verticalDatum || "Unknown"],
    );
  }
  if (comparison) info.push(["Local comparison", "Reference confirmed for this view"]);
  const [x, y] = v.probe;
  const z = v.ground(x, y, d);
  const probe: [string, string][] = [];
  if (Number.isFinite(z)) {
    probe.push(["Elevation", v.u.format(z, "ft")]);
    const slope = groundValue(v.data.terrain?.slopePct, x, y);
    if (slope != null) probe.push(["Terrain slope", slope.toFixed(1) + "%"]);
    const soil = v.data.soils.units.find((u) => contains([x, y], u.rings));
    if (soil) probe.push(["Soil unit", soil.symbol], ["Drainage group", soil.hsg || "Unknown"]);
    if (reference) {
      const [east, north] = reference.toProjected([x, y, z]);
      const unit =
        reference.projectedMetres === 1 ? "m" : reference.projectedMetres === 0.3048 ? "ft" : "US ft";
      probe.push(["Easting", east.toFixed(2) + " " + unit], ["Northing", north.toFixed(2) + " " + unit]);
    }
  }
  const credits = [...new Set(source.credits)].map(escape);
  return `<details class="sm-source"><summary>Sources &amp; accuracy</summary>
    <figure class="sm-coverage"></figure>
    ${rows(info)}
    ${credits.length ? `<p>${credits.join("<br>")}</p>` : ""}
    <p>${reference ? "Grid reference available. Check independent marks before comparing a capture." : "No complete horizontal and vertical reference. View captures separately."} Grid spacing describes sample spacing, not positional accuracy.</p>
    <h3>Study probe</h3>
    ${probe.length ? rows(probe) : "<p>No ground sample here.</p>"}
    <p>The probe follows the study map. Display layers do not change the ground sample.</p>
    ${comparison ? '<button type="button" data-site="compare-fields" class="button">Inspect point properties</button><div class="sm-join" role="status"></div>' : ""}
    </details>`;
}

import { geologyAt, type GeologicRecord, type GeologicUnit, type Geology } from "./geology.ts";
import { contains } from "./model.ts";
import { landformColors, landforms, terrainProbe, wetnessLegend } from "./terrain-model.ts";
import { btn, escape, rows, swatch, fmt } from "./markup.ts";
import type { ViewState } from "./view.ts";

type Reading = ReturnType<typeof terrainProbe>;

// Mode changes keep the probe fixed, so each comparison reads the same point.
function compare(v: ViewState, unit?: GeologicUnit) {
  const { mode } = v.maps;
  const links: string[] = [];
  const context: string[] = [];
  if (mode === "soil" || mode === "geology") links.push(btn("mode:subsurface:probe", "Cut through probe"));
  if (mode !== "soil") {
    const s = v.data.soils.units.find((soil) => contains(v.probe, soil.rings));
    if (s) {
      context.push(
        "Mapped soil · " + [s.symbol, s.component || s.name, s.drainage].filter(Boolean).join(" · "),
      );
      links.push(btn("mode:soil:probe", "View soil profile"));
    }
  }
  if (mode !== "geology" && unit) {
    context.push("Geology via Macrostrat · " + [unit.name, unit.scale].filter(Boolean).join(" · "));
    links.push(btn("mode:geology:probe", "View geology"));
  }
  if (v.data.terrain) {
    if (mode === "wetness") links.push(btn("mode:water:probe", "Compare flow paths"));
    else if (mode === "geology") links.push(btn("mode:landforms:probe", "Compare landforms"));
    else links.push(btn("mode:wetness:probe", "View wetness index"));
  }
  return (
    context.map((line) => "<p>" + escape(line) + "</p>").join("") +
    (links.length ? '<div class="ls-actions">' + links.join("") + "</div>" : "")
  );
}

function age(record: GeologicRecord) {
  const range = record.ageMa;
  if (!range) return record.age || "Unknown";
  const [older, younger] = range;
  const years = older === younger ? fmt(older, 6) : fmt(older, 6) + "–" + fmt(younger, 6);
  return [record.age, years + " Ma"].filter(Boolean).join(" · ");
}

function source(record: GeologicRecord) {
  return (
    (record.description ? "<p>" + escape(record.description) + "</p>" : "") +
    "<p><strong>Map source " +
    escape(record.sourceId) +
    "</strong> · " +
    escape(record.source) +
    "</p>"
  );
}

function mapLegend(data: Geology, selected?: GeologicUnit) {
  // A formation may have several disjoint polygons. Start with the one at the
  // probe and bound the legend on studies with many mapped contacts.
  const entries = new Map<string, string>();
  for (const unit of selected ? [selected, ...data.units] : data.units) {
    const key = unit.sourceId + "/" + unit.name;
    if (!entries.has(key)) {
      const color = /^#[a-f\d]{6}$/i.test(unit.color) ? unit.color : "#888888";
      entries.set(key, swatch(color, (unit === selected ? "At probe · " : "") + unit.name));
    }
    if (entries.size > 12) break;
  }
  if (!entries.size) return "";
  return (
    '<div class="ls-list">' +
    Array.from(entries.values()).slice(0, 12).join("") +
    "</div>" +
    (entries.size > 12 ? "<p>Showing 12 units. Select another area to identify its unit.</p>" : "")
  );
}

function centerMaps(v: ViewState, point: Geology["point"]) {
  if (!point?.records.length) return "";
  const { xy, records } = point;
  if (Math.hypot(v.probe[0] - xy[0], v.probe[1] - xy[1]) > 0.0001)
    return btn(
      "geology-point",
      records.length > 1 ? "Compare " + records.length + " maps at study center" : "View map at study center",
    );
  return `<h3>Study center · ${records.length} ${records.length === 1 ? "map record" : "map records"}</h3>
    <p>These records apply only at the center. Maps can describe different materials and scales. Their order gives no information about depth.</p>
    ${records
      .map(
        (r, i) => `<details data-section="geology-record-${i}">
      <summary>${escape(r.scale || "Scale unknown")} · ${escape(r.name)}</summary>
      <p>${escape(age(r))}</p>
      ${r.lithology ? "<p><strong>Rock or sediment</strong> · " + escape(r.lithology) + "</p>" : ""}
      ${source(r)}
    </details>`,
      )
      .join("")}`;
}

function geology(v: ViewState, unit?: GeologicUnit) {
  const data = v.data.geology;
  if (!data || (!data.units.length && !data.point))
    return (
      "<p>" +
      (!data && v.pending ? "Loading geologic maps…" : "No geologic mapping available for this study.") +
      "</p>"
    );
  const map = unit
    ? `${rows([
        ["Map scale", unit.scale || "Unknown"],
        ["Geologic age", age(unit)],
        ["Material", unit.material || unit.lithology || "Unknown"],
      ])}
    ${unit.lithology && unit.lithology !== unit.material && unit.material ? "<p>" + escape(unit.lithology) + "</p>" : ""}
    <details data-section="geology-description"><summary>Unit description &amp; map source</summary>${source(unit)}</details>`
    : "<p>No mapped unit covers this probe. Blank areas are unknown.</p>";
  return `<h3>Mapped geology</h3>
    ${mapLegend(data, unit)}
    ${map}
    <p>Ma means million years ago. Unit boundaries are approximate. Check depth to rock, strength and permeability on site.</p>
    ${centerMaps(v, data.point)}
    <p><a href="https://macrostrat.org/about" target="_blank" rel="noopener noreferrer">Macrostrat</a> · University of Wisconsin–Madison · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>. Map units clipped and recolored.</p>`;
}

function upstream(v: ViewState, areaFt2: number | null) {
  if (areaFt2 === null) return "Unknown";
  if (areaFt2 >= 43560) return v.u.format(areaFt2 / 43560, "acres", 2);
  return fmt(areaFt2 * v.u.factor("ft") ** 2, 2) + " " + v.u.symbol("ft") + "²";
}

function terrain(v: ViewState) {
  const { mode } = v.maps,
    { terrain: t, terrainError } = v.data;
  const full = mode === "landforms" || mode === "wetness";
  if (!t) {
    if (!full) return "";
    return (
      "<p>" +
      escape(
        terrainError || (v.pending ? "Computing terrain…" : "Load an elevation grid to inspect terrain."),
      ) +
      "</p>"
    );
  }
  const p = terrainProbe(t, ...v.probe);
  const ft = (n: number | null) => (n === null ? "Unknown" : v.u.format(n, "ft", 3));
  const index = p.wetness === null ? "Unavailable" : fmt(p.wetness, 2);
  const edge = p.partial
    ? '<p class="ls-caution">Upstream terrain reaches a grid edge or gap. Contributing area and wetness may be incomplete.</p>'
    : "";
  const pitch =
    ft(t.spacingFt) +
    " grid" +
    (t.spacingFt > t.sourceSpacingFt + 1e-6 ? " · " + ft(t.sourceSpacingFt) + " source" : "");
  if (!full)
    return `<h3>Terrain at the probe</h3>
      ${rows([
        ["Landform", p.landform ?? "Unknown"],
        ["Wetness index", index],
      ])}
      <p>${escape(pitch)}. ${mode === "water" ? "This index uses unfilled terrain. Flow paths below use filled terrain." : "Terrain can vary within one soil unit. The index estimates where flow may concentrate. Check moisture on site."}</p>${edge}`;
  const wet = mode === "wetness";
  const legend = wet
    ? wetnessLegend.map(({ color, label }) => swatch(color, label)).join("")
    : Object.entries(landforms)
        .map(([id, name]) => swatch(landformColors[+id], name))
        .join("");
  const intro = wet
    ? "Higher values indicate more contributing area per unit width or a gentler grade. Check actual moisture and infiltration in the field."
    : "Relative elevation compares the cell with its surroundings at two radii. Positive values sit above the local mean.";
  return `<h3>${wet ? "Topographic wetness index" : "Landform"} · ${escape(wet ? index : (p.landform ?? "Unknown"))}</h3>
    <div class="ls-list">${legend}</div>
    <p>${intro}</p>
    ${rows([
      wet ? ["Landform", p.landform ?? "Unknown"] : ["Wetness index", index],
      ["Contributing area", upstream(v, p.areaFt2)],
      ["Relative · " + ft(t.nearRadiusFt), ft(p.nearTpiFt)],
      ["Relative · " + ft(t.farRadiusFt), ft(p.farTpiFt)],
      ["Surface roughness", ft(p.roughnessFt)],
    ])}
    ${edge}
    ${limits(v, p)}
    <p>${escape(pitch)} · ${fmt(wet ? t.wetnessCells : t.landformCells, 0)} of ${fmt(t.totalCells, 0)} study cells mapped.</p>`;
}

function limits(v: ViewState, p: Reading) {
  const lines: string[] = [];
  if (v.site.dataset?.planningAllowed === false)
    lines.push("Overview only. Coarse terrain or surface features may obscure the ground.");
  if (p.areaFt2 === null) lines.push("No supported elevation cell at this probe.");
  else {
    if (!p.landform) lines.push("The landform needs two complete neighborhoods.");
    if (p.wetness === null)
      lines.push("The index needs a measurable slope, neighboring elevations and a downhill exit.");
    else if (v.maps.mode === "wetness")
      lines.push(
        "Flow splits downhill and stops at flats and pits. Ditches and buried drains can change the route.",
      );
  }
  return lines.length ? "<p>" + lines.join(" ") + "</p>" : "";
}

export function earthView(v: ViewState): string {
  const { mode } = v.maps;
  if (!["landforms", "wetness", "geology", "soil", "water"].includes(mode)) return "";
  const unit = v.data.geology && geologyAt(v.data.geology, v.probe);
  return (mode === "geology" ? geology(v, unit) : terrain(v)) + compare(v, unit);
}

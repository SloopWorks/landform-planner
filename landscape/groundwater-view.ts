import { escape as e, fmt, btn, rows } from "./markup.ts";
import { center, contains, bounds } from "./model.ts";
import { localDay, covers, selection, selectedReading, tag, tabs, wellList } from "./groundwater.ts";
import { collections } from "./groundwater-nc.ts";
import { groundAccess } from "./groundwater-access.ts";
import type { ViewState, Units } from "./view.ts";
import type { Ring, XY } from "./types.ts";
import type { GroundSource, LocatedWell, GroundReading } from "../shared/providers/groundwater-contract.ts";

const button = (key: string, label: string, extra = "") =>
  `<button type="button" data-gw="${e(key)}" ${extra}>${e(label)}</button>`;
const pressed = (yes: boolean) => 'aria-pressed="' + yes + '"';
const link = (url: string | undefined, title: string) =>
  url?.startsWith("https://")
    ? `<a target="_blank" rel="noopener noreferrer" href="${e(url)}">${e(title)} ↗</a>`
    : e(title);
const select = (key: string, label: string, value: string | number, items: string[][]) =>
  `<select aria-label="${e(label)}" data-gw="${key}">${items.map(([id, name]) => `<option value="${e(id)}" ${String(value) === id ? "selected" : ""}>${e(name)}</option>`).join("")}</select>`;
const ft = (u: Units, n?: number | null) => (n == null ? "Unknown" : u.format(n, "ft", 2));
const distance = (u: Units, d: number) =>
  u.isMetric() && d * 0.3048 > 1000
    ? fmt(d * 0.0003048, 2) + " km"
    : !u.isMetric() && d > 5280
      ? fmt(d / 5280, 2) + " mi"
      : u.format(d, "ft", 0);
const name = (w: LocatedWell) => w.name || w.id;
const path = (r: Ring, project: (p: XY) => XY) =>
  "M" +
  r
    .map((p) =>
      project(p)
        .map((n) => n.toFixed(2))
        .join(","),
    )
    .join("L") +
  "Z";
const waterText = (u: Units, r?: GroundReading) =>
  !r ? "Unknown" : ft(u, Math.abs(r.depthFt)) + (r.depthFt < 0 ? " above" : "");
const sourceLabel = {
  ok: "Available",
  outside: "Outside coverage",
  empty: "None returned",
  partial: "Partial",
  unavailable: "Unavailable",
};

function vicinity(v: ViewState) {
  const { gw: g, u } = v,
    ring = v.site.boundary,
    list = wellList(g),
    w = selection(g);
  if (!list.length) return "";
  const b = bounds([...ring, ...list.map((p) => p.point)]);
  const k = Math.min(234 / Math.max(b.width, 1), 114 / Math.max(b.height, 1));
  const project = ([x, y]: XY): XY => [
    145 + (x - b.left - b.width / 2) * k,
    84 + (y - b.top - b.height / 2) * k,
  ];
  const line = path(ring, project);
  const [cx, cy] = project(center(ring));
  const span = (65 / k) * u.factor("ft"),
    unit = 10 ** Math.floor(Math.log10(span)),
    length = (unit * (span / unit >= 5 ? 5 : span / unit >= 2 ? 2 : 1)) / u.factor("ft");
  const seen: XY[] = [];
  const dots = list
    .slice()
    .sort((a, b) => Number(b === w) - Number(a === w))
    .map((p) => {
      const [x, y] = project(p.point);
      const label = !seen.some(([a, b]) => Math.abs(x - a) < 28 && Math.abs(y - b) < 21) && seen.length < 12;
      if (label) seen.push([x, y]);
      return `<g transform="translate(${x} ${y})"><title>${tag(g, p)} · ${e(name(p))}</title><circle r="${p === w ? 6 : 4}" stroke="${p === w ? "#5a4213" : "white"}" stroke-width="1.5" fill="${p === w ? "#ffbb48" : "#145e7b"}"/>${label ? `<text text-anchor="middle" paint-order="stroke" stroke="#f4faf8" stroke-width="3" y="-9">${tag(g, p)}</text>` : ""}</g>`;
    })
    .reverse()
    .join("");
  return `<svg class="gw-vicinity" viewBox="0 0 290 170" role="img" aria-label="North up. Study outline in green with ${list.length} reported locations. Close points may overlap.">
 <defs><pattern id="gw-grid" width="29" height="28" patternUnits="userSpaceOnUse"><path d="M29 0H0V28" fill="none" stroke="#cadcd9"/></pattern></defs>
 <rect width="290" height="170" fill="url(#gw-grid)"/>
 <path d="${line}" fill="#91cd99" stroke="#246342" stroke-width="1.8"/>
 ${w ? `<path d="M${cx} ${cy}L${project(w.point).join(" ")}" fill="none" stroke="#63553b" stroke-dasharray="3 3"/>` : ""}
 ${dots}<path d="M274 29l4 -13 4 13 -4 -3Z" fill="#164561"/><text x="278" y="12" text-anchor="middle">N</text>
 <path d="M9 158v4h${length * k}v-4" stroke="#163d50" fill="none" stroke-width="1.5"/><text x="${14 + length * k}" y="165">${distance(u, length)}</text></svg>`;
}
export function groundCaption(v: ViewState) {
  const { gw: g, u } = v,
    w = selection(g),
    list = wellList(g);
  const info = w
    ? `<b>${tag(g, w)} · ${e(name(w))}</b> ${w.inside ? "Inside outline" : distance(u, w.distanceFt) + " from center"}`
    : g.pending
      ? "Finding wells…"
      : "Groundwater · study outline";
  const reading = w && selectedReading(w, g);
  const when =
    w?.inside && reading && g.xray
      ? `<div>Water · ${waterText(u, reading)} · ${e(reading.date || "Undated")}</div>`
      : "";
  const show = g.vicinity && list.length && g.tab === "wells";
  return `${show ? vicinity(v) : ""}<div>${info}</div>${when}
 <small>${show ? "Green outline · nearby points may overlap" : list.some((p) => p.inside) ? (g.xray ? "3D · shaft " + g.depthScale + "× · cyan marks water" : "3D · well locations") : "No well pins in this outline"}</small>`;
}
function comparison(v: ViewState) {
  const { gw: g, u } = v,
    w = selection(g),
    all = wellList(g);
  if (!all.length) return "";
  const n = Math.ceil(all.length / 6),
    page = Math.min(g.page, n - 1);
  const set = all.slice(page * 6, page * 6 + 6);
  const depths = all.flatMap((w) => [w.depthFt ?? 0, w.casingFt ?? 0, selectedReading(w, g)?.depthFt ?? 0]);
  const min = Math.min(0, ...depths),
    max = Math.max(...depths, 1);
  const top = (d: number) => (100 * (d - min)) / (max - min);
  const value = (x: number) => fmt(x * u.factor("ft"), 1);
  return `<div class="gw-line"><h3>Depth below ground</h3>${n > 1 ? `<div class="gw-pages">${button("page:" + Math.max(0, page - 1), "‹", 'aria-label="Previous wells" ' + (!page ? "disabled" : ""))} ${page + 1}/${n} ${button("page:" + Math.min(n - 1, page + 1), "›", 'aria-label="Next wells" ' + (page === n - 1 ? "disabled" : ""))}</div>` : "<small>" + u.symbol("ft") + "</small>"}</div>
 <div class="gw-graph"><div class="gw-axis"><span>${value(min)}</span><span>${value((min + max) / 2)}</span><span>${value(max)}</span></div>
 <div class="gw-bars">
 ${set
   .map((p) => {
     const r = selectedReading(p, g);
     const label =
       tag(g, p) +
       " · " +
       name(p) +
       " · well " +
       ft(u, p.depthFt) +
       " · water " +
       waterText(u, r) +
       " · " +
       (r?.date ?? "Date unknown");
     return `<button type="button" data-gw="pick:${e(p.id)}" ${pressed(w === p)} title="${e(label)}" aria-label="${e(label)}">
 <strong>${tag(g, p)}</strong>
 <span><i style="top:${top(0)}%"></i>
 ${p.depthFt == null ? "<em>?</em>" : `<i class="gw-bore" style="top:${top(0)}%;height:${top(p.depthFt) - top(0)}%"></i>`}
 ${p.casingFt != null ? `<i class="gw-case" style="top:${top(0)}%;height:${top(p.casingFt) - top(0)}%"></i>` : ""}
 ${r ? `<i class="gw-level" style="top:${top(r.depthFt)}%"></i>` : ""}</span>
 <small>${p.depthFt != null ? value(p.depthFt) : "—"}</small></button>`;
   })
   .join("")}</div></div>
 <div class="gw-legend"><span>Well · ${u.symbol("ft")}</span><span>Water reading</span>${set.some((w) => w.casingFt != null) ? "<span>Casing</span>" : ""}</div>`;
}

function history(u: Units, w: LocatedWell, mark?: GroundReading) {
  const values = w.readings;
  const dated = values.filter((r) => r.date?.length === 10 && Number.isFinite(Date.parse(r.date)));
  let plot = "";
  if (dated.length > 1) {
    const dates = dated.map((r) => Date.parse(r.date!)),
      depths = dated.map((r) => r.depthFt);
    const a = Math.min(...dates),
      b = Math.max(...dates),
      low = Math.min(...depths),
      high = Math.max(...depths);
    if (a !== b)
      plot = `<h3>Water depth over time</h3>
 <svg class="gw-history" viewBox="0 0 300 126" role="img" aria-label="Water measurements below ground by observation date. Smaller depths plot higher.">
 <path d="M52 15H290 M52 56H290 M52 97H290" stroke="#bccfce" stroke-dasharray="3 2"/>
 <text y="18">${ft(u, low)}</text><text y="100">${low !== high ? ft(u, high) : ""}</text>
 ${dated.map((r, i) => `<circle cx="${53 + ((dates[i] - a) / (b - a)) * 233}" cy="${low === high ? 15 : 15 + ((r.depthFt - low) / (high - low)) * 82}" ${r === mark ? 'r="5" fill="#ffba29" stroke="#61421e" stroke-width="2"' : 'r="3.1" opacity=".8" fill="#057c96"'}><title>${e(r.date)} · ${waterText(u, r)}</title></circle>`).join("")}
 <text x="52" y="119">${new Date(a).toISOString().slice(0, 10)}</text>
 <text x="290" y="119" text-anchor="end">${new Date(b).toISOString().slice(0, 10)}</text></svg>
 <p>${dated.length} dated readings. Shallowest at top. Pumping, method and season can change the reading.</p>`;
  }
  if (!values.length) return "<p>No water reading returned for this well.</p>";
  const row = (r: GroundReading) =>
    `<li><b>${e(r.date || "Undated")} · ${waterText(u, r)}</b><br>${e(r.method)} · ${e(r.quality)}</li>`;
  return (
    (values.length > 1
      ? `<label>Water mark ${select(
          "reading",
          "Water mark",
          values.findIndex((v) => v === mark),
          values.map((r, i) => [String(i), (r.date || "Undated") + " · " + waterText(u, r)]),
        )}</label>`
      : "") +
    plot +
    (values.length > 1
      ? `<details data-section="gw-history"><summary>Field readings · ${values.length}</summary><ol>${values.map(row).join("")}</ol></details>`
      : `<ol>${row(values[0])}</ol>`)
  );
}
function detail(v: ViewState, w: LocatedWell) {
  const { gw: g, u } = v,
    r = selectedReading(w, g);
  const online = !g.offline && /^https?:$/.test(location.protocol);
  const issue = w.depthFt != null && Math.max(r?.depthFt ?? 0, w.casingFt ?? 0) > w.depthFt;
  return `<section class="gw-selected">
 <div class="gw-line"><h3>${tag(g, w)} · ${e(name(w))}</h3><small>${w.source === "local" ? "Field note" : "USGS"}</small></div>
 <p>${w.inside ? "Mapped inside outline" : "Offsite"} · ${distance(u, w.distanceFt)} from study center<br>${e(w.accuracy || "Position accuracy unknown")}</p>
 <div class="gw-stats"><div>Well depth<b>${ft(u, w.depthFt)}</b></div><div>Water${r ? " · " + e(r.date || "undated") : ""}<b>${waterText(u, r)}</b></div></div>
 ${issue ? '<p class="gw-alert">Reported measurements conflict with total depth. Conflicting marks are hidden in 3D.</p>' : ""}
 ${r ? `<p>Depths reference local ground. ${r.date ? "Reading applies to the date shown." : "Water observation date unknown."}${w.readings.length > 1 ? "<br>" + e(r.method) + " · " + e(r.quality) : ""}</p>` : ""}
 ${w.source === "local" ? `<p>${e(w.note)} · User entry, unverified.</p>` : ""}
 ${history(u, w, r)}
 <details data-section="gw-detail"><summary>Construction & accuracy</summary>
 ${rows([
   ["Record", w.id],
   ["Coordinates", fmt(w.lat, 6) + ", " + fmt(w.lon, 6)],
   ["Position", w.accuracy || "Unknown"],
   ["Status", w.status || "Unknown"],
   ["Type", w.type || "Unknown"],
   ["Use", w.use || "Unknown"],
   ["Constructed", w.built || "Unknown"],
   ["Casing", ft(u, w.casingFt)],
   ["Reported yield", w.yieldGpm == null ? "Unknown" : u.format(w.yieldGpm, "gal/min", 2)],
   [
     "Ground elevation",
     w.elevationFt != null ? ft(u, w.elevationFt) + " · " + (w.verticalDatum || "Datum unknown") : "Unknown",
   ],
   ["Local aquifer", w.aquiferCode || "Unknown"],
   ["National code", w.nationalCode || "Unknown"],
 ])}
 <p>${e(w.source === "local" ? "" : w.note)} Coordinate digits do not indicate survey precision. Reported yield can change.</p></details>
 <div class="gw-line">${w.source === "local" ? button("remove", "Remove field record") : link(w.url, "USGS record") + (online ? button("explore", "Explore around well →") : "")}</div>
 </section>`;
}
function addForm(v: ViewState) {
  const { u, probe } = v;
  const unit = u.symbol("ft"),
    [lon, lat] = v.transform!.toGeo(...probe);
  const numeric = (id: string, title: string, symbol = unit) =>
    `<label>${title} · ${symbol}<input type="number" name="${id}" step="any" inputmode="decimal"></label>`;
  return `<details data-section="gw-add"><summary>+ Add a well at the probe</summary>
 <form id="gw-add" data-unit="${unit}">
 <p>Tap the terrain to place a record. Current pin · ${fmt(lat, 6)}, ${fmt(lon, 6)}. Enter depths below local ground. Leave unknowns blank.</p>
 <label>Well ID<input name="name" required maxlength="60" placeholder="e.g. East well"></label>
 <label>Source<input name="source" required maxlength="160" placeholder="Log or field note"></label>
 ${numeric("depth", "Total") + numeric("casing", "Casing") + numeric("water", "Water") + numeric("yield", "Yield", u.symbol("gal/min"))}
 <label>Water date<input name="date" type="date" max="${localDay()}"></label>
 <p>Stored in this session. Offline studies and exports include the coordinates and source you enter.</p>
 <div role="alert"></div><button type="submit">Add field record</button></form></details>`;
}
function wells(v: ViewState) {
  const { gw: g } = v,
    inside = g.located.filter((w) => w.inside).length,
    list = wellList(g),
    w = selection(g);
  const status = g.wells?.sources[0],
    ready = g.wells && status?.status !== "unavailable" && status?.status !== "outside";
  return `<div class="gw-line"><h3>${ready || inside ? inside + " inside · " + (g.located.length - inside) + " nearby" : g.pending ? "Looking up wells…" : "Well records"}</h3>
 ${list.length ? button("vicinity", "Vicinity map", pressed(g.vicinity)) : ""}</div>
 ${
   inside
     ? `<div class="gw-line gw-controls">${button("xray", g.xray ? "3D shafts on" : "3D pins only", pressed(g.xray))}
 <label>Depth ${select(
   "scale",
   "3D depth scale",
   g.depthScale,
   [0.5, 1, 2, 5, 10].map((n) => [String(n), n + "×"]),
 )}</label></div>
 <p>Reported positions may be approximate. Shaft scale is independent of relief. Cyan marks water. Tap grouped labels to cycle.</p>`
     : ready && g.located.length
       ? "<p>All returned wells are offsite. Only locations inside the outline appear on the terrain.</p>"
       : ""
 }
 ${!inside && ready && g.wells?.wells.length && !g.offline && location.protocol !== "file:" ? button("example", "Preview 3D wells in Wake County", 'class="gw-sample"') : ""}
 ${status && status.status !== "ok" ? `<p class="gw-alert">${e(status.note || sourceLabel[status.status])}</p>` : ""}
 ${!status && !g.pending && groundAccess(g).wells.ready() ? `<p>${g.offline ? "No well records saved." : "Use Refresh to look up public records for a rounded study area."}</p>` : ""}
 ${
   g.located.length
     ? `<div class="gw-line gw-sort">${select("scope", "Filter well records", g.scope, [
         ["all", "All wells"],
         ["inside", "Inside outline"],
         ["water", "Water readings"],
         ["local", "Field records"],
       ])}
 ${select("order", "Sort well records", g.order, [
   ["distance", "Inside first"],
   ["depth", "Deepest first"],
   ["readings", "Most readings"],
 ])}</div>
 ${
   list.length
     ? `${comparison(v)}<div class="gw-line gw-picker">${
         button("prev", "‹", 'aria-label="Previous well"') +
         select(
           "well",
           "Selected well",
           w?.id ?? "",
           list.map((p) => [
             p.id,
             tag(g, p) + " · " + name(p) + (p.inside ? " · inside" : " · " + distance(v.u, p.distanceFt)),
           ]),
         ) +
         button("next", "›", 'aria-label="Next well"')
       }</div>`
     : "<p>No records match this filter. Try All wells.</p>"
 }`
     : ""
 }
 ${w ? detail(v, w) : ""}
 ${addForm(v)}
 ${g.offline || location.protocol === "file:" || (!inside && ready && g.wells?.wells.length) ? "" : `<div class="gw-example"><h3>Explore a monitoring site</h3><p>Open a study around the Wake County wells to compare several boreholes and their water histories.</p>${button("example", "Preview Wake County →")}</div>`}
 <p>Coverage varies. Water readings may be historical or estimated. Verify positions and conditions in the field.</p>`;
}
function aquifers(v: ViewState) {
  const { gw: g } = v,
    a = g.aquifers;
  if (!a?.aquifers.length)
    return `<p>${e(a?.sources[0]?.note || (g.pending ? "Reading USGS regional extents…" : "No regional aquifer data available."))}</p>`;
  const [west, south, east, north] = a.box;
  const project = ([x, y]: XY): XY => [
    ((x - west) / (east - west)) * 300,
    ((north - y) / (north - south)) * 300,
  ];
  const c = v.transform!.toGeo(...center(v.site.boundary));
  const [x, y] = project(c);
  const units = a.aquifers.slice().sort((p, q) => Number(covers(q, c)) - Number(covers(p, c)));
  const current = units.find((p) => p.id === g.aquifer) ?? units[0];
  const matched = units.filter((p) => covers(p, c));
  const polygons = units
    .slice()
    .sort((a, b) => Number(a === current) - Number(b === current))
    .map(
      (p) =>
        `<path d="${p.polygons
          .flat()
          .map((r) => path(r, project))
          .join(
            "",
          )}" fill="${e(p.color)}" fill-opacity="${p === current ? 0.76 : 0.26}" stroke="${e(p.color)}" stroke-width="${p === current ? 1.7 : 0.65}" fill-rule="evenodd"><title>${e(p.name)}</title></path>`,
    )
    .join("");
  const [s] = a.sources;
  return `<h3>Principal aquifers</h3>
 <p>Approximate study center · ${e(matched.map((p) => p.name).join(" / ") || (s.status === "partial" ? "Unknown · incomplete map" : "No USGS extent mapped here"))}</p>
 ${s.note ? `<p class="gw-alert">${e(s.note)}</p>` : ""}
 <svg class="gw-region" viewBox="0 0 300 300" role="img" aria-label="Regional aquifer map, north up. The gold marker shows the study center."><defs><pattern id="aq-grid" width="50" height="50" patternUnits="userSpaceOnUse"><path d="M50 0H0V50" fill="none" stroke="#c7dad6"/></pattern></defs>
 <rect width="300" height="300" fill="url(#aq-grid)"/>${polygons}
 <circle cx="${x}" cy="${y}" r="9" fill="#fff" stroke="#173b48" stroke-width="1.4"/><circle cx="${x}" cy="${y}" r="5" fill="#f5af2a" stroke="#483c14"/>
 <text class="gw-label" x="13" y="19">N ↑</text><text class="gw-label" x="12" y="287">${fmt(west, 1)}°</text>
 <text class="gw-label" x="290" y="287" text-anchor="end">${fmt(east, 1)}°</text></svg>
 <div class="gw-line"><small>USGS · ~${v.u.isMetric() ? "480 km" : "300 mi"} across</small><small>● Study center</small></div>
 <div class="gw-unit"><h3>${e(current.name)}</h3>
 <p>${e(current.rock)} · USGS code ${e(current.code || current.id)}<br>${e(current.scale)}</p>
 <p>${e(current.description)}</p>
 ${[link(current.url, "USGS extent"), ...(current.links || []).map((l) => link(l.url, l.title))].join(" · ")}</div>
 <h3>Mapped units · ${units.length}</h3>
 <p>Choose a unit to highlight its extent. Multiple units can overlap. Regional maps cannot resolve the aquifer tapped by a well, depth, thickness or yield.</p>
 <div class="gw-units">${units.map((p) => `<button type="button" data-gw="aquifer:${e(p.id)}" ${pressed(current === p)}><i style="background:${e(p.color)}"></i>${e(p.name)}${matched.includes(p) ? " · center" : ""}</button>`).join("")}</div>
 <p>Station and map codes come from different USGS products. Each is preserved as published.</p>`;
}
function logs(v: ViewState) {
  const { gw: g, u } = v,
    soil = v.data.soils.units.find((s) => contains(v.probe, s.rings));
  const layer = g.stations.find((s) => s.id === g.collection);
  const r = 25 * 5280;
  return `<h3>Soil at the probe</h3>
 <p>Tap the terrain to inspect the soil survey. Seasonal high water describes shallow soil conditions. Deeper wells may tap a different system.</p>
 ${
   soil
     ? rows([
         ["Mapped unit", soil.name],
         ["Drainage", soil.drainage || "Unknown"],
         ["Hydrologic group", soil.hsg || "Unknown"],
         ["Seasonal high water", soil.waterTableCm == null ? "Unknown" : ft(u, soil.waterTableCm / 30.48)],
       ]) +
       "<p>" +
       v.data.soils.sources.map((s) => link(s.url, s.label)).join(" · ") +
       "</p>"
     : "<p>No soil unit mapped at this location.</p>"
 }
 ${btn("mode:subsurface:probe", "View soil section →") + btn("mode:geology", "Geology →")}
 ${
   layer
     ? `<h3>North Carolina groundwater archive</h3><p>NC DWR · ${distance(u, r)} from study center · ${layer.source.retrieved} UTC. Counts are records. Several logs can share a station.</p>
 <div class="gw-archive">${g.stations.map((s) => `<div><b>${s.records.length}</b> ${collections[s.id]}</div>`).join("")}</div>
 <label>Index ${select(
   "collection",
   "State record type",
   g.collection,
   g.stations.map((s) => [s.id, collections[s.id]]),
 )}</label>
 <p>${link(layer.source.url, "Open the state database")} · Search by quad ID. Locations are approximate. Tests describe a specific interval at a particular site.</p>
 ${
   layer.records.length
     ? `<h3>Nearest records · ${Math.min(20, layer.records.length)} of ${layer.records.length}</h3><ol>${layer.records
         .slice(0, 20)
         .map(
           (p) => `<li><b>${e(p.quad)} · ${e(p.county)}</b> · ${distance(u, p.distanceFt)}<br>
 ${e([p.log, p.test, p.aquifer ? "Aquifer " + p.aquifer : "", p.date || (layer.id === "frame" ? "Framework location" : "Date unknown")].filter(Boolean).join(" · "))}
 ${p.test ? `<br>Conductivity · ${p.k == null ? "Unknown" : fmt(u.isMetric() ? p.k * 0.3048 : p.k, 3) + " " + u.symbol("ft") + "/day"}<br>Transmissivity · ${p.t == null ? "Unknown" : fmt(u.isMetric() ? p.t * 0.3048 ** 2 : p.t, 3) + " " + u.symbol("ft") + "²/day"}` : ""}
 <br>${fmt(p.lat, 5)}, ${fmt(p.lon, 5)} · location code ${e(p.accuracy || "unknown")}</li>`,
         )
         .join("")}</ol>`
     : "<p>No records of this type within the search radius. Try another index.</p>"
 }`
     : "<p>The supplemental state archive covers North Carolina. See Wells for USGS station records.</p>"
 }`;
}
function source(s: GroundSource) {
  return `<article><b>${link(s.url, s.title)}</b>
 <p>${sourceLabel[s.status]}${["outside", "unavailable"].includes(s.status) ? "" : " · " + e(s.retrieved) + " UTC"}</p><p>${e(s.description)} ${e(s.note)}</p></article>`;
}
function sources(v: ViewState) {
  const { gw: g } = v;
  return `<h3>Sources & accuracy</h3><p>Dates below indicate retrieval. Water readings carry their own observation dates. An empty search cannot establish that a property has no groundwater.</p>
 <p>Refresh requests a rounded study envelope and regional tile coordinates. Field records stay in the browser unless you share a saved file.</p>
 <h3>Wells · ${g.wellOrigin === "snapshot" ? "saved extract" : "USGS lookup"}</h3>
 ${g.wells?.sources.map(source).join("") || "No well lookup available."}
 ${link("https://api.waterdata.usgs.gov/ogcapi/v1/collections/field-measurements", "USGS measurements")} · ${link("https://www.usgs.gov/mission-areas/water-resources/science/national-aquifer-code-reference-list", "Aquifer codes")}
 <h3>Aquifers · ${g.aquiferOrigin === "snapshot" ? "saved extract" : "USGS lookup"}</h3>
 ${g.aquifers?.sources.map(source).join("") || "No regional lookup available."}
 ${g.stations.length ? "<h3>State indexes · saved extract</h3>" + g.stations.map((s) => source(s.source)).join("") : ""}
 ${g.local.length ? "<h3>Field records</h3><p>Unverified, entered locally. The supplied source is attached to each record.</p>" : ""}
 <h3>How to use the readings</h3><p>Each water mark shows one returned observation relative to local ground. Refresh resets the selected dates to the latest records returned. The newest returned date may be decades old. Differences between wells do not establish flow direction, recharge, water quality or sustainable pumping capacity.</p>
 ${g.offline ? "" : '<a href="docs/groundwater.md" target="_blank" rel="noopener">Methods and limits ↗</a>'}`;
}
export function groundPanel(v: ViewState) {
  const g = v.gw;
  const canLoad = !g.offline && /^https?:$/.test(location.protocol);
  const issues = [...g.issues];
  const { wells: wellGate, aquifers: aquiferGate } = groundAccess(g);
  const stopped = wellGate.access.refusal && aquiferGate.access.refusal;
  if (canLoad) {
    const paused = (name: string) => (until: number) =>
      issues.push(
        Number.isFinite(until)
          ? name + " requests are limited. Refresh after " + new Date(until).toLocaleTimeString() + "."
          : name + " requests have stopped for this study.",
      );
    wellGate.ready(paused("Well"));
    aquiferGate.ready(paused("Aquifer"));
  }
  return `<div class="gw">
 <div class="gw-head gw-line">${btn("mode:land", "‹ Landscape")}
 ${canLoad && v.transform ? button("refresh", g.pending ? "Updating…" : "↻ Refresh", g.pending || stopped ? "disabled" : "") : ""}</div>
 <div class="gw-line"><h2>Groundwater</h2><small>${v.demo ? "Demo" : g.offline ? "Offline" : g.wellOrigin === "snapshot" ? "Saved extract" : ""}</small></div>
 ${
   v.transform
     ? `<div class="gw-nav" role="group" aria-label="Groundwater views">${Object.entries(tabs)
         .map(([k, title]) => button("tab:" + k, title, pressed(k === g.tab)))
         .join("")}</div>
 <div role="status">${g.message ? `<p>${e(g.message)}</p>` : ""}${issues.map((s) => `<p class="gw-alert">${e(s)}</p>`).join("")}</div>
 ${{ wells, aquifers, logs, sources }[g.tab](v)}
 <div class="gw-line gw-footer">${button("export", "Export GeoJSON", g.pending ? "disabled" : "") + btn("save", "Save offline", 'id="ls-save"')}</div>
 <p>Export includes all well records, source notes and regional references${g.local.length ? ", including your field entries" : ""}.</p>`
     : `<p>Choose a georeferenced study area to look up well records and aquifers.</p>${canLoad ? btn("address", "Explore a location") : ""}`
 }
 </div>`;
}

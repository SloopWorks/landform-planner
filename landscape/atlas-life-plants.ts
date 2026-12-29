import { contains, groundValue, inRing } from "./model.ts";
import { escape, fmt } from "./markup.ts";
import type { ViewState } from "./view.ts";
import type { AtlasLayer } from "../shared/providers/atlas-contract.ts";
import type { XY } from "./types.ts";

const light = { sun: "Full sun", part: "Part shade", shade: "Shade" };
const water = { dry: "Dry", moist: "Moist", wet: "Wet" };
type Light = keyof typeof light;
type Water = keyof typeof water;
const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

// NC State Extension, Landscaping for Wildlife table 1 and Butterflies in Your Backyard
// table 2. See docs/atlas-life.md for sources, regional scope and named exceptions.
type Plant = {
  name: string;
  species: string;
  light: Light[];
  moisture: Water[];
  first: number;
  last: number;
  clay: boolean;
  role: string;
};
function plant(
  name: string,
  species: string,
  light: Light[],
  moisture: Water[],
  first: number,
  last: number,
  clay: boolean,
  role: string,
): Plant {
  return { name, species, light, moisture, first, last, clay, role };
}
const allLight: Light[] = ["sun", "part", "shade"];
const open: Light[] = ["sun", "part"];
const woodland: Light[] = ["part", "shade"];
const bank: Water[] = ["dry", "moist"];
const edge: Water[] = ["moist", "wet"];
const choices = [
  plant(
    "Downy serviceberry",
    "Amelanchier arborea",
    allLight,
    bank,
    3,
    4,
    true,
    "Small tree · spring flowers and fruit",
  ),
  plant("Eastern redbud", "Cercis canadensis", open, bank, 3, 5, true, "Small tree · early nectar"),
  plant("Eastern columbine", "Aquilegia canadensis", woodland, bank, 3, 5, true, "Wildflower · hummingbirds"),
  plant(
    "Winterberry",
    "Ilex verticillata",
    allLight,
    edge,
    4,
    5,
    true,
    "Shrub · fruit needs a compatible male nearby",
  ),
  plant(
    "Lanceleaf tickseed",
    "Coreopsis lanceolata",
    ["sun"],
    ["dry"],
    4,
    6,
    false,
    "Wildflower · nectar and seed",
  ),
  plant("Wild geranium", "Geranium maculatum", open, bank, 4, 6, true, "Wildflower · nectar and seed"),
  plant("Virginia sweetspire", "Itea virginica", woodland, edge, 5, 6, false, "Shrub · nectar along wet edges"),
  plant(
    "Smooth hydrangea",
    "Hydrangea arborescens",
    woodland,
    ["moist"],
    5,
    7,
    true,
    "Shrub · nectar under trees",
  ),
  plant("Butterfly weed", "Asclepias tuberosa", open, ["dry"], 5, 8, true, "Wildflower · caterpillar host"),
  plant(
    "Carolina phlox",
    "Phlox carolina",
    open,
    ["dry", "moist", "wet"],
    5,
    7,
    true,
    "Wildflower · butterfly nectar",
  ),
  plant("Buttonbush", "Cephalanthus occidentalis", open, edge, 6, 8, true, "Shrub · nectar and seed"),
  plant("Summersweet", "Clethra alnifolia", allLight, ["wet"], 6, 7, true, "Shrub · nectar in wet soil"),
  plant("Wild bergamot", "Monarda fistulosa", open, bank, 6, 9, true, "Wildflower · summer nectar"),
  plant("Swamp milkweed", "Asclepias incarnata", open, edge, 7, 9, true, "Wildflower · caterpillar host"),
  plant("Cardinal flower", "Lobelia cardinalis", allLight, edge, 7, 10, false, "Wildflower · hummingbirds"),
  plant(
    "White wood aster",
    "Eurybia divaricata",
    woodland,
    bank,
    8,
    10,
    true,
    "Wildflower · late woodland nectar",
  ),
  plant(
    "Purpledisk sunflower",
    "Helianthus atrorubens",
    ["sun"],
    ["dry"],
    8,
    10,
    true,
    "Wildflower · late nectar and seed",
  ),
];

// A deliberately small central Piedmont service area. Never infer nativity for a world site.
export function piedmont(point?: XY) {
  return !!point && point[0] >= -81.2 && point[0] <= -79.5 && point[1] >= 35.4 && point[1] <= 36.5;
}
export function plantSource(point: XY): AtlasLayer {
  const local = piedmont(point);
  return {
    id: "plants",
    scope: "regional",
    evidence: "reference",
    date: "Reviewed 19 Dec 2026",
    credit: "NC State Extension · Plant Toolbox and wildlife gardening guides",
    summary: local
      ? "Compare " + choices.length + " North Carolina Piedmont natives against the planting site."
      : "NC Piedmont reference only. Check local native range and planting advice for this study.",
    note: "Typical flowering months are planning estimates. Confirm light, drainage, mature size and local seed origin before planting.",
  };
}

function blooming(p: Plant, month: number) {
  return month >= p.first && month <= p.last;
}

// Add the plant covering the most as-yet uncovered months, then favor a new
// growth form. Clay is a preference only where the Toolbox explicitly lists it.
export function plantingMix(sun: Light, moisture: Water, clay: boolean) {
  const candidates = choices.filter((p) => p.light.includes(sun) && p.moisture.includes(moisture));
  const count = months.map(() => 0);
  const picks: Plant[] = [];
  const forms = new Set<string>();
  const form = (p: Plant) => p.role.split(" · ")[0];
  function score(p: Plant) {
    const gain = count.filter((n, i) => !n && blooming(p, i + 1)).length;
    return gain * 4 + (forms.has(form(p)) ? 0 : 2) + (clay && p.clay ? 1 : 0);
  }
  while (candidates.length && picks.length < 4) {
    candidates.sort((a, b) => score(b) - score(a));
    const p = candidates.shift()!;
    forms.add(form(p));
    picks.push(p);
    count.forEach((n, i) => {
      if (blooming(p, i + 1)) count[i] = n + 1;
    });
  }
  return {
    picks: picks.sort((a, b) => a.first - b.first),
    count,
    gaps: months.slice(2, 10).filter((_, i) => !count[i + 2]),
  };
}

function selector(name: string, title: string, selected: string, options: Record<string, string>) {
  return (
    "<label>" +
    title +
    '<select data-atlas="' +
    name +
    '">' +
    Object.entries(options)
      .map(
        ([value, label]) =>
          '<option value="' +
          value +
          '"' +
          (value === selected ? " selected" : "") +
          ">" +
          escape(label) +
          "</option>",
      )
      .join("") +
    "</select></label>"
  );
}

function card(p: Plant, clay: boolean) {
  const href = "https://plants.ces.ncsu.edu/plants/" + p.species.toLowerCase().replaceAll(" ", "-") + "/";
  return (
    '<p><a target="_blank" rel="noopener noreferrer" href="' +
    escape(href) +
    '">' +
    escape(p.name) +
    "</a> · " +
    months[p.first - 1] +
    "–" +
    months[p.last - 1] +
    "<br><i>" +
    escape(p.species) +
    "</i><br>" +
    escape(p.role) +
    (clay ? (p.clay ? " · Clay listed" : " · Verify clay tolerance") : "") +
    "</p>"
  );
}

export function plantPanel(v: ViewState, sun: string, moisture: string): string {
  const { data: e, probe: p } = v;
  const local = piedmont(v.transform?.toGeo(...p));
  const inside = inRing(p, v.site.boundary);
  const soil = inside ? e.soils.units.find((s) => contains(p, s.rings)) : undefined;
  const texture = soil?.horizons.find((h) => h.topCm === 0)?.texture;
  const clay = !!texture && /\bclay\b/i.test(texture);
  const canopy = groundValue(e.lidar, ...p) ?? groundValue(e.cover.canopy, ...p);
  const twi = groundValue(e.terrain?.wetness, ...p);
  const partial = groundValue(e.terrain?.partial, ...p) === 1;
  const cover = groundValue(e.cover.classes, ...p);
  const unsuitable =
    e.examples
      .concat(v.edits.patches)
      .some(
        (a) => ["road", "paved", "parking", "water", "building", "avoid"].includes(a.kind) && inRing(p, a.ring),
      ) ||
    e.cover.buildings.some((a) => contains(p, a.rings)) ||
    e.cover.water?.some((rings) => contains(p, rings)) ||
    e.cover.parking?.some((rings) => contains(p, rings)) ||
    cover === 50 ||
    cover === 80;
  const h = "<h3>Native planting mix</h3>";
  if (!inside || unsuitable)
    return (
      h +
      "<p>" +
      (inside
        ? "A mapped surface or exclusion may conflict with planting."
        : "The probe is outside this study.") +
      " Move the probe to a vegetated bank or field edge.</p>"
    );
  const canopyCue: Light | null =
    canopy === null ? null : canopy >= 15 ? "shade" : canopy >= 5 ? "part" : "sun";
  const drainage = soil?.drainage?.toLowerCase() ?? "";
  const drainageCue: Water | null = /poorly drained/.test(drainage)
    ? "wet"
    : /excessively drained/.test(drainage)
      ? "dry"
      : /well drained/.test(drainage)
        ? "moist"
        : null;
  const sunCue = local ? canopyCue : null;
  const wetCue = local ? drainageCue : null;
  const s = Object.hasOwn(light, sun) ? (sun as Light) : sunCue;
  const m = Object.hasOwn(water, moisture) ? (moisture as Water) : wetCue;
  const where = local ? "NC Piedmont · at the probe" : "NC Piedmont example only · local suitability unknown";
  const controls =
    selector("sun", "Light", sun, { auto: sunCue ? "Estimate · " + light[sunCue] : "Choose light", ...light }) +
    selector("moisture", "Soil moisture", moisture, {
      auto: wetCue ? "Estimate · " + water[wetCue] : "Choose moisture",
      ...water,
    });
  const values = [
    canopy === null ? "Canopy unknown" : v.u.format(canopy, "ft", 0) + " canopy",
    soil?.drainage ?? "Drainage unknown",
    texture,
    twi !== null ? "Wetness index " + fmt(twi) + (partial ? " (partial)" : "") : null,
  ].filter(Boolean);
  const intro =
    h +
    "<p>" +
    where +
    "</p>" +
    controls +
    "<p>" +
    escape(values.join(" · ")) +
    ". Check hours of sun and how long water stands after rain.</p>";
  if (!s || !m) return intro + "<p>Choose both site conditions to preview a flowering mix.</p>";
  const { picks, count, gaps } = plantingMix(s, m, clay && local);
  if (!picks.length)
    return intro + "<p>No matching plants in this shortlist. Check local options with Extension.</p>";
  const strip = count
    .map(
      (n, i) =>
        '<span style="display:grid;text-align:center;padding:3px 0;background:' +
        (n ? "#173f36;color:white" : "#edf1ed;color:#364c44") +
        '" title="' +
        months[i] +
        " · " +
        n +
        ' choices"><small>' +
        months[i][0] +
        "</small><b>" +
        n +
        "</b></span>",
    )
    .join("");
  const a11y = months.map((month, i) => month + " " + count[i]).join(", ");
  return (
    intro +
    '<p><strong>Proposed bloom by month</strong></p><div role="img" aria-label="Typical flowering choices by month. ' +
    a11y +
    '" style="display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:2px">' +
    strip +
    "</div><p>" +
    (gaps.length
      ? "No projected bloom in " + gaps.join(", ") + " within Mar–Oct."
      : "At least one choice may bloom each month from March to October.") +
    "</p>" +
    picks.map((p) => card(p, clay && local)).join("") +
    '<p>Typical months from <a href="https://content.ces.ncsu.edu/butterflies-in-your-backyard" target="_blank" rel="noopener noreferrer">NC Extension</a>. Confirm local origin, mature size and site fit. These choices describe a proposal.</p>'
  );
}

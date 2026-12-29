import { imageAt, imagePair, imagePasses, imageSupport, type ImageryReview } from "./atlas-imagery.ts";
import { areaSelection, comparisonArea } from "./atlas-imagery-area.ts";
import { describeObservation, imageryReferences } from "./imagery-inspect.ts";
import { escape as e, fmt, pct, rows } from "./markup.ts";
import { area } from "./model.ts";
import type { ViewState } from "./view.ts";

function areaText(v: ViewState, n: number) {
  return n >= 43560
    ? v.u.format(n / 43560, "acres", 2)
    : fmt(n * v.u.factor("ft") ** 2, 1) + " " + v.u.symbol("ft") + "²";
}

export function areaStatus(v: ViewState) {
  const selection = areaSelection(v.atlas),
    region = comparisonArea(v);
  if (selection?.error) return selection.error;
  if (!selection?.preview)
    return region
      ? "Fixed area · " + areaText(v, region.area)
      : "Study outline · " + areaText(v, area(v.site.boundary));
  if (!region) return "Choose a size and a point inside the study.";
  return "Preview · " + areaText(v, region.area) + " inside the outline. Move the probe or change the size.";
}

export function imageryCaption(review: ImageryReview) {
  const stamp = (index: number) => {
    const {
      label,
      preference: { date, collection, acquisition },
    } = review.dates[index];
    if (collection && label.startsWith("Tile date ")) return label.split(" · ")[0];
    if (collection) return label.split(" · ").slice(0, 2).join(" · ") + " edition";
    const stamp = date + (label.includes("UTC") ? " UTC" : "");
    if (!acquisition) return stamp;
    const short = acquisition.split(":").at(-1)!;
    return stamp + " · " + (short.length <= 8 ? short : "image " + (index + 1));
  };
  const dates = [];
  if (review.pin >= 0 && review.split > 0) dates.push(stamp(review.pin));
  if (review.pin < 0 || review.split < 100) dates.push(stamp(review.index));
  const caption = review.opacity
    ? dates.map((d) => "<span>" + e(d) + "</span>").join(" / ")
    : "Imagery hidden";
  return '<div class="pa-image-caption"><strong>' + caption + "</strong></div>";
}

const archives = `<details data-section="pa-archives"><summary>Unregistered archive photos</summary>
  <p>Open a public archive for visual reference. These scans have no verified position in this study. The links send no study details.</p>
  <a href="https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-aerial-photo-single-frames" target="_blank" rel="noreferrer">USGS EROS · Single frames ↗</a>
  <a href="https://www.usgs.gov/centers/eros/science/usgs-eros-archive-aerial-photography-national-aerial-photography-program-napp" target="_blank" rel="noreferrer">USGS EROS · National Aerial Photography Program ↗</a>
</details>`;

export function imageDetails(v: ViewState, review: ImageryReview) {
  const panes = imagePair(v.atlas);
  const { total, valid, common } = imageSupport(v.atlas)!;
  const count = (n: number) => total ? fmt(n, 0) + " of " + fmt(total, 0) + " · " + pct(n, total) : "No sample centers";
  const support: [string, string][] = [];
  const probes: string[] = [],
    sources: string[] = [];
  const credits = new Set<string>();
  const compare = panes.length === 2;
  panes.forEach((pane, i) => {
    const side = compare ? (i ? "Right" : "Left") : "Image";
    support.push([side, count(valid[i])]);
    probes.push(`<p><b>${side} · ${e(pane.date.label)}</b><br>${e(imageAt(review, pane, v.probe))}</p>`);
  });
  for (const { pane, side, sources: items } of imagePasses(v.atlas)) {
    const readings = items.map((item) => {
      credits.add(item.credit);
      return "<p>" + e(item.id) + " · " + e(describeObservation(item)) + "</p>";
    });
    sources.push("<h3>" + (side || "Image") + " · " + e(pane.date.label) + "</h3>" +
      (readings.join("") || "<p>No eligible imagery in view.</p>"));
  }
  const links = imageryReferences([...credits].join(" · ")).map(ref =>
    `<a target="_blank" rel="noreferrer noopener" href="${ref.source}">${e(ref.name)} source ↗</a>` +
    `<a target="_blank" rel="noreferrer noopener" href="${ref.license}">${e(ref.title)} ↗</a>`
  );
  if (compare) support.push(["Both", count(common)]);
  return `<div class="pa-image-details">
    <div class="pa-comparison">
      <p><b>Visual comparison only.</b> Lighting and season can change how the field looks. Check a fixed landmark.</p>
      <h3>Coverage · ${e(areaSelection(v.atlas)?.fixed ? "fixed area" : "study outline")}</h3>
      ${rows(support)}
      <p>Coverage counts sample centers. A visible edge can fall between centers. Several samples can come from one source pixel.</p>
    </div>
    <h3>At the probe</h3>
    <div class="pa-image-probes">${probes.join("")}</div>
    <button type="button" data-atlas="inspect-center">Inspect map center</button>
    <details data-section="pa-image-sources"><summary>Sources &amp; sampling</summary>
      <p>Sources follow the visible sides. Zoom enlarges the shared grid. Use Info to inspect finer imagery where available.</p>
      ${sources.join("") || "<p>Imagery hidden.</p>"}${links.join("")}
    </details>
    ${archives}
  </div>`;
}

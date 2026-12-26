import { geologyAt } from "./geology.ts";
import { canReplay } from "./vision.ts";
import { factText } from "./vision-atlas.ts";
import { escape, btn, fmt, rows, swatch, toggle, pct } from "./markup.ts";
import { canScreenRunoff, crossingModel, imageCrossings, reviewPoint } from "./review.ts";
import { terrainProbe } from "./terrain-model.ts";
import { canopy } from "./paint.ts";
import { bounds, imageNames, coverColors, contains, groundValue, type Evidence } from "./model.ts";
import type { ViewState } from "./view.ts";
export function runoffChecks(v: ViewState) {
  const model = crossingModel(v.data, v.maps.mode);
  if (!model) return "";
  const source = model === v.data.online?.refined ? "Online AI" : "Image AI";
  if (!canScreenRunoff(model))
    return `<p>${source} · Insufficient cover evidence to check runoff connections with built surfaces.</p>`;
  const area = bounds(v.site.boundary),
    grid = model.classes;
  const focused = grid.width < area.width - 0.001 || grid.height < area.height - 0.001;
  const scope = focused
    ? "Only the focused image was checked. The rest of the study remains unassessed."
    : "";
  const hits = imageCrossings(v.data, v.water, v.maps.mode);
  if (!hits.length) {
    const overlap = v.water.links.some(({ a }) => (groundValue(grid, ...a) ?? 0) > 0);
    const note = overlap
      ? "No sampled flow points overlap suggested built surfaces in classified pixels at this threshold."
      : "No sampled flow points overlap classified pixels at this threshold.";
    return `<p>${source} · ${note} ${scope}</p>`;
  }
  return `<h3>Possible runoff connections</h3>
 <p>${source} · Modeled paths cross possible built-up surfaces. ${scope} Check pavement, inlets and outlets. Areas overlap. Edge catchments are incomplete.</p>
 <div class="ls-list">${swatch("#ff8be9", "Image check · upstream area")}</div>
 ${hits.map((h, i) => btn("ai-check:" + i, "Check " + (i + 1) + " · " + v.u.format(h.acres, "acres", 1) + (h.partial ? " · edge" : ""))).join("")}`;
}

export function online(v: ViewState) {
  const { data: e, vision, site } = v;
  const { progress, error, prepared } = vision;
  const result = e.online;
  const intro = `<p>Combine the aerial image with terrain, canopy, soil and rock data. Review the resulting cover map and field checks in 3D.</p>`;
  const preview = prepared?.job;
  const frame = prepared?.fusion.frame;
  const facts = prepared?.optionalFacts;
  const include = !!preview?.atlas;
  const atlasChoice = facts?.length
    ? `<details data-section="atlas-review"><summary>${facts.length} study summaries · ${include ? "included" : "optional"}</summary>
    <p>These public map summaries cover the full study, even for an image around the probe. They help prioritize field checks. They do not label image pixels.</p>
    <ul>${facts.map((f) => "<li>" + escape(factText(f)) + "</li>").join("")}</ul></details>
    ${btn("vision:atlas", include ? "Remove atlas summaries" : "Include atlas summaries", 'aria-pressed="' + include + '"')}`
    : "";
  const sample = canReplay(site, e) && !v.edits.patches.length;
  if (v.demo) {
    const content = progress || v.pending
      ? `<p role="status">${escape(progress || "Loading the example…")}</p>`
      : result
        ? onlineMap(v, result)
        : sample
          ? btn("vision:example", "Explore completed review", 'class="ls-primary"')
          : "<p>The review needs the original study without edited surfaces.</p>";
    return `<section class="ls-online" aria-label="Saved image analysis">
      <p>This demo uses a saved AI review. No images are sent and no AI credits are used.</p>
      ${error ? `<p role="alert" class="ls-caution">${escape(error)}</p>` : ""}
      ${content}
    </section>`;
  }
  const bundled = location.protocol === "file:";
  const exampleAction =
    sample && !result
      ? btn("vision:example", "Explore completed review", 'class="ls-primary"') +
        "<p>Transou · signed-in Codex run. Opens locally without using your account.</p>"
      : "";
  const prepareActions = `<h3 id="ls-new-review">${result ? "New image review" : "Review this site"}</h3>
 <div class="ls-actions">${btn("vision:prepare", "Whole area", v.pending ? "disabled" : "")}${btn("vision:focus", "Around probe", v.pending ? "disabled" : "")}</div>
 <p>Preview first. Focus on a smaller area to use finer source pixels where available. Preparing may request imagery from the map provider.</p>`;
  const guide = `<details data-section="reviewer"><summary>Start the local reviewer</summary>
 <p>Use a trusted computer with Node.js 24 and Codex CLI signed in.</p>
 <p><a href="landform-review.mjs" download>Download reviewer</a> · <a href="docs/intelligence.md" target="_blank" rel="noopener">Guide</a></p>
 <p>From the download folder, run <code>node landform-review.mjs</code>. Keep the terminal open. For API billing, supply OPENAI_API_KEY in the terminal environment and add <code>--api</code>.</p>
 <p>Connect passes the preview to the local reviewer on port 8796. Only send images you have permission to share. OpenAI receives the image and data after confirmation. Account limits apply.</p>
 <p>To use a different computer, export a job, load it at http://127.0.0.1:8796 on that computer, then import its result here. Keep this preview open.</p></details>`;
  const actions = progress
    ? `<p role="status">${escape(progress)}</p>${btn("vision-cancel", "Cancel")}`
    : preview && frame
      ? `<h3>Review preview</h3><img class="ls-preview" src="${escape(preview.image)}" alt="Masked study area with numbered cells for review">
 <p>${escape(prepared.fusion.source)} · ${frame.columns} × ${frame.rows} · ${v.u.format(Math.max(frame.width / frame.columns, frame.height / frame.rows), "ft", 2)}/pixel</p>
 <p>${preview.cells.length} grid center${preview.cells.length === 1 ? "" : "s"} · ${preview.soils.length} soil record${preview.soils.length === 1 ? "" : "s"} · ${preview.rocks.length} rock unit${preview.rocks.length === 1 ? "" : "s"}</p>
 ${atlasChoice}
 <p>No address, coordinates or notes included. The image may identify the location. Connect sends this preview to your running local reviewer. Confirm there to use your OpenAI account.</p>
 ${btn("vision:connect", "Connect to local reviewer", 'class="ls-primary"')}${guide}
 <div class="ls-actions">${btn("vision-job", "Export job") + btn("vision-import", "Import result") + btn("vision-discard", "Discard preview")}</div>
 <input id="ls-import-review" type="file" hidden accept=".json,application/json" aria-label="Import review result">`
      : `${result ? "" : intro}${exampleAction}${bundled ? "<p>Open the live planner to prepare a new review.</p>" : prepareActions + guide}`;
  return `<section class="ls-online" aria-label="Online image analysis">${error ? `<p role="alert" class="ls-caution">${escape(error)}</p>` : ""}
 ${result && !progress && !prepared ? onlineMap(v, result) : ""}${actions}
 ${result && !progress && !prepared ? btn("vision-reset", "Clear review") : ""}</section>`;
}

function onlineMap(v: ViewState, result: NonNullable<Evidence["online"]>) {
  const {
    report: { prediction, model, engine, created },
    refined,
    kind,
  } = result;
  const check = reviewPoint(v.data, v.edits, v.water, v.probe, refined)!;
  const { code, agreement } = check;
  const terrain = v.data.terrain && terrainProbe(v.data.terrain, ...v.probe);
  const soil = v.data.soils.units.find((s) => contains(v.probe, s.rings));
  const k = soil?.horizons[0]?.ksat;
  const rock = v.data.geology && geologyAt(v.data.geology, v.probe);
  const context = `<details data-section="compare"><summary>Soil &amp; runoff at probe</summary>
 ${rows([
   ["Hydrologic group", check.soil],
   ["Survey drainage", check.drainage],
   ["Top horizon Ksat", k != null ? k + " µm/s" : "Unknown"],
   ["Landform", terrain?.landform ?? "Unknown"],
   ["Wetness index", terrain?.wetness != null ? fmt(terrain.wetness, 2) : "Unknown"],
   ["Geology · Macrostrat", rock?.name ?? "Unknown"],
 ])}
 <p>${escape(check.notes.join(" "))} Surface permeability requires a field test. Survey Ksat describes a representative soil horizon.</p>
 ${terrain?.partial ? "<p>Contributing area may omit upstream terrain.</p>" : ""}
 ${runoffChecks(v)}</details>`;
  const checks = prediction.checks
    .map((c, i) => {
      const active = result.points[i]?.every((a, j) => a === v.probe[j]);
      return `<div class="ls-check">${btn("vision-hit:" + i, i + 1 + " · " + c.topic, `aria-pressed="${active}"`)} <span>Cell ${c.id}</span>
  ${active ? `<p>${escape(c.evidence)}</p><p><b>Check on site</b> · ${escape(c.verify)}</p>` : ""}</div>`;
    })
    .join("");
  return `<div class="ls-row"><h3>${kind === "example" ? "Transou review" : kind === "file" ? "Imported review" : "Site review"}</h3><span class="ls-badge">AI inference</span>${!v.demo && location.protocol !== "file:" ? btn("vision-new", "New review") : ""}</div>
 <p>${escape(engine)} · ${escape(model)} · ${escape(created.slice(0, 10))}</p>
 <div class="ls-list">${refined.trainedCodes.map((k) => swatch(coverColors[k], imageNames[k])).join("")}</div>
 <p><b>At probe</b> · ${code ? escape(check.name) : "No suggestion"}${agreement != null && code ? " · " + pct(agreement, 1) + " model votes" : ""}</p>
 ${groundValue(refined.classes, ...v.probe) != null ? `<div class="ls-pixels"><canvas id="ls-pixels" role="img" aria-label="At the probe, source image on left and inferred cover on right"></canvas><div class="ls-row"><span>Source · ${v.u.format(result.spacingFt, "ft", 2)}/px</span><span>Local classification</span></div></div>` : "<p>Move the probe inside the reviewed image to inspect the source pixels.</p>"}
 <div class="ls-controls">${toggle("analysisPhoto", "Analysis image", v.maps.analysisPhoto)}
 ${refined.trainedCodes.length ? toggle("suggestions", "Predicted cover", v.maps.suggestions !== false) : ""}</div>
 ${context}
 <p>${escape(prediction.summary)}</p>
 ${checks ? `<h3>Field checks · ${prediction.checks.length}</h3><p>Pick a pin in 3D or select a check below.</p><div class="ls-checks">${checks}</div>` : ""}
 <details data-section="methods"><summary>Image resolution &amp; limits</summary><p>${escape(refined.summary)}</p><p>${escape(prediction.limits)}</p>
 <p>Tree votes describe agreement in the local classifier. Uncolored pixels have no prediction. Check these hypotheses on site. Soil, flood, elevation and clearance layers remain independent.</p></details>
 ${canopy(v.data, v.maps) && refined.trainedCodes.includes(10) ? toggle("match", "Image-supported crowns only", v.maps.match) : ""}`;
}

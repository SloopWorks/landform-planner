import { modelImage } from "./imagery-regions.ts";
import { overviewDate } from "./imagery-date.ts";
import { escape, rows } from "./markup.ts";
import { coverNames } from "./model.ts";
import { statistics, type PropertyColumn } from "./property-fields.ts";
import type { Placement } from "./gaussian-placement.ts";
import type { GaussianView } from "./gaussian.ts";
import { coverageAdvice } from "./capture-coverage.ts";
import { canReplay } from "./vision.ts";
import { icon } from "./ar-ui.ts";
import { captureOrigin, batchSize } from "./capture-bridge.ts";
import { captureGuide, type GuideStep } from "./capture-guide.ts";
import type { LocalView } from "./study-table.ts";
import type { ViewState } from "./view.ts";
import type { ARLayer } from "../shared/ar-contract.ts";
import type { Surface } from "./ar-surfaces.ts";

const button = (key: string, text: string, action = false) =>
  `<button type="button" class="button${action ? " primary" : ""}" data-site="${key}">${escape(text)}</button>`;

export function comparisonReport(fields: {
  delta: PropertyColumn;
  grade?: PropertyColumn;
  canopy?: PropertyColumn;
  landCover?: PropertyColumn;
}) {
  const { delta, grade, canopy, landCover } = fields;
  const height = statistics(delta);
  const average = (column: PropertyColumn | undefined, unit: string) => {
    if (!column) return "Unknown";
    const { valid, mean } = statistics(column);
    return mean == null ? "Unknown" : mean.toFixed(1) + unit + " · " + valid.toLocaleString() + " samples";
  };
  const counts = new Map<number, number>();
  let mapped = 0;
  if (landCover)
    for (const value of landCover.values) {
      if (!Number.isFinite(value) || !coverNames[value]) continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
      mapped++;
    }
  const records: [string, string][] = [...counts]
    .sort((a, b) => b[1] - a[1])
    .map(([code, n]) => [coverNames[code], n.toLocaleString()]);
  if (height.valid > mapped) records.push(["Class unknown", (height.valid - mapped).toLocaleString()]);
  return (
    rows([
      [
        delta.domain.kind === "point" ? "Matched points" : "Matched centers",
        height.valid + " of " + delta.domain.count,
      ],
      ["Mean height above ground", height.mean == null ? "Unknown" : height.mean.toFixed(2) + " m"],
      ["Mean underlying slope", average(grade, "%")],
      ["Mean mapped canopy", average(canopy, " m")],
      ["Land cover mapped", landCover ? mapped + " of " + height.valid : "Unknown"],
    ]) +
    (mapped ? "<details><summary>Samples by mapped cover</summary>" + rows(records) + "</details>" : "") +
    "<p>Visual comparison only. Counts reflect camera coverage. Many points can fall in one mapped cell. A mapped class describes that location and cannot identify a particular leaf, wall or ground surface.</p>"
  );
}
const startCommand =
  "cd explorations/site-reconstruction/lab\nuv run --python 3.12 --with-requirements requirements.txt python app.py";
const localLab = `<details class="sm-setup"><summary>Start Site capture on this computer</summary>
<p>In a Landform checkout, use Python 3.12 and uv. The first run downloads the dependencies. Keep the terminal open.</p>
<pre>${startCommand}</pre><p>Use only the copy you started at ${captureOrigin}. Clear the batch after saving.</p></details>`;

export function modelShell(name: string, direct: boolean) {
  return `<header><div><h2 id="sm-title">Site model</h2><p>${escape(name)}</p></div>
      <button type="button" data-site="close" class="button icon-button" aria-label="Close site model" autofocus>${icon("close")}</button></header>
      <nav aria-label="Site model tools">${button("study", "Study")}${button("capture", "Photos & video")}${button("guide", "Guide")}</nav>
      <div class="sm-body"><section class="sm-preview" aria-label="Model preview"><div class="sm-stage"></div><div class="sm-caption" aria-live="polite"></div></section>
      <section class="sm-tools" aria-label="Model controls"><div class="sm-message" role="status"></div><div class="sm-panel"></div></section></div>
      <input type="file" hidden multiple accept="${direct ? ".zip,.jpeg,.jpg,.png,.heic,.heif,.mp4,.mov,.m4v," : ""}.json,.lfgauss,.lfplace,.lflandmarks,.lfdates,.lfanchors">`;
}

export function layerControls(
  v: ViewState,
  credit: string | null | undefined,
  pairs: string[][],
  selected: string,
  layer: Surface | undefined,
  vectors: ARLayer[],
  vector: ARLayer | undefined,
) {
  const { dataset } = v.site;
  const overlay = vector?.id;
  const info =
    layer?.note ??
    (selected === "aerial"
      ? [dataset?.aerialCredit || credit || "Registered imagery", dataset?.aerialDate && overviewDate(dataset)]
          .filter(Boolean)
          .join(" · ")
      : dataset?.source?.name ||
        (dataset?.localImport ? "Imported grid" : dataset ? "Elevation grid" : "Simulated terrain"));

  return `<label>Study surface<select id="sm-layer">${pairs.map(([id, name]) => `<option value="${escape(id)}" ${selected === id ? "selected" : ""}>${escape(name)}</option>`).join("")}</select></label>
        <p>${escape(info)}</p>
        ${vectors.length ? `<label>Lines and points<select id="sm-overlay"><option value="">None</option>${vectors.map((l) => `<option value="${escape(l.id)}" ${overlay === l.id ? "selected" : ""}>${escape(l.title)}</option>`).join("")}</select></label>` : ""}
        ${vector ? `<p>${escape(vector.note)}</p>` : ""}
        ${layer ? '<details class="sm-legend"><summary>Color key</summary><div></div></details>' : ""}
        <div data-site-evidence></div>`;
}
export function studyPanel(
  s: ViewState,
  layers: string,
  direct: boolean,
  offline: boolean,
  hasView: boolean,
  field: boolean,
) {
  const { site } = s;
  const { dataset } = site;
  return `${layers}
        <p>${s.pending ? "Reading study layers… " : ""}Gaps stay open. Viewpoints are virtual. Check distances and grades on the survey.</p>
        <div class="sm-actions">${button("land", "Explore 3D") + (field ? button("field", "Field AR") : "")}</div>
        <h3>Bring in data</h3>
        ${button("atlas", "Property atlas & imports")}
        ${modelImage(dataset) && (!s.demo || s.data.online || (canReplay(site, s.data) && !s.edits.patches.length)) ? `${button("review", s.demo ? "View saved image review" : "Review aerial imagery")} ` : ""}
        ${
          !s.demo && !offline
            ? `<details class="sm-change"><summary>Change study area</summary><p>A new study clears the local capture.</p>
          ${button("dem", "Import elevation grid")}${s.transform ? button("outline", "Import field outline") : ""}</details>`
            : ""
        }
        ${button("capture", hasView ? "Review local capture" : direct ? "Add photos or video" : "Open a private 3D view", true)}`;
}
export function capturePanel(
  local: LocalView | undefined,
  label: string | undefined,
  layers: string | undefined,
  direct: boolean,
  files: File[],
  busy: boolean,
  visible: boolean,
  gaussian?: GaussianView,
  location?: {
    placement: Placement;
    comparison: boolean;
    showFlow: boolean;
    ground: string;
    date: string;
    drainage?: string;
  },
  dateSummary = "Unknown",
) {
  const placement = location?.placement;
  const m = local?.model;
  const advice = m && coverageAdvice(m);
  if (gaussian && location?.comparison && placement)
    return `<h3>Runoff on a private scene</h3>
      <p>Only the area within the survey marks is compared. Lines remain visible through plants and structures. Motion shows direction. Water depth and speed are unknown.</p>
      <label class="sm-toggle"><input type="checkbox" id="sm-runoff" ${location.showFlow ? "checked" : ""}>Show modeled runoff</label>
      <div data-site-shared></div><p data-site-counts role="status"></p>
      <p>To change the drainage threshold, open Study and choose Explore water flow.</p>
      <details class="sm-source"><summary>Sources &amp; accuracy</summary>
      <figure class="sm-coverage"></figure>
      <p>${escape(placement.frame)}</p>
      ${rows([
        ["Ground", location.ground],
        ["Ground date", location.date],
        ["Scene capture date", dateSummary],
        ["Independent checks", String(placement.checks)],
        ["Worst horizontal", placement.maximum[0].toFixed(3) + " m"],
        ["Worst vertical", placement.maximum[1].toFixed(3) + " m"],
      ])}
      <p>${escape(location.drainage || "No runoff network available for this study and threshold.")}</p>
      <p>Heights and slope come from the study terrain. A Gaussian center may lie above or below a surface.</p>
      ${button("compare-fields", "Inspect Gaussian properties")}<div class="sm-join" role="status"></div></details>
      ${button("separate", "Show scene alone")}`;
  const report = gaussian
    ? `<h3>Gaussian scene</h3>
        <p>${placement ? "A separate location file matches this scene. Check the survey reference before using it." : "This private reconstruction has no verified site position. Scale and camera placement are illustrative."}</p>
        ${rows([
          ["Gaussians", gaussian.count.toLocaleString()],
          ["Camera stops", gaussian.stations.length.toLocaleString()],
          ["Capture date", dateSummary],
          ["Placement", "Separate view"],
        ])}
        ${
          placement
            ? `<details class="sm-registration"><summary>Compare with terrain</summary>
          <p>${escape(placement.frame)}</p>
          <p>Reference uncertainty up to ${placement.accuracy} m. Worst check error ${placement.maximum[0].toFixed(3)} m horizontal and ${placement.maximum[1].toFixed(3)} m vertical.</p>
          ${placement.frame === label ? `<label><input type="checkbox" id="sm-confirm"> I checked the fit marks, independent checks, origin, axes, units and height datum.</label>${button("compare", "Compare runoff in 3D")}` : "<p>Reference mismatch. Keep the scene separate.</p>"}</details>`
            : ""
        }
        <details class="sm-fields"><summary>Model properties</summary><div></div></details>
        <div class="sm-actions">${button("guide", "Guide") + button("remove", "Remove view")}</div>`
    : m && advice
      ? `<h3>${m.demo ? "Synthetic" : "Local"} capture</h3>
        ${rows([
          ["Registered views", m.views + " of " + m.total],
          ["Derived points", m.count.toLocaleString()],
          ["Independent checks", String(m.checks)],
          ["Worst horizontal", m.maximum[0].toFixed(3) + " m"],
          ["Worst vertical", m.maximum[1].toFixed(3) + " m"],
        ])}
        <p>${m.dense ? "Includes stereo estimates." : "Sparse points only."} Errors are reported at the checks. They cannot verify the reference or clear a walking route.</p>
        <details><summary>Camera coverage</summary>
          <p>${advice.occupied} of 8 directions have camera stops around the model center. This shows saved positions only. Image overlap and hidden surfaces remain unknown.</p>
          <div class="sm-bins" aria-label="Stops by compass direction">${advice.bins.map((n, i) => `<span data-empty="${n === 0}">${["N", "NE", "E", "SE", "S", "SW", "W", "NW"][i]}<b>${n}</b></span>`).join("")}</div>
          ${advice.issues.map((text) => `<p>${escape(text)}</p>`).join("")}
        </details>
        ${
          local?.origin
            ? `<details class="sm-registration"><summary>Compare with terrain</summary>
          <p>${escape(local.origin.frame)}</p><p>Reference uncertainty up to ${escape(local.origin.accuracy)} m.</p>
          ${local.origin.frame === label && !m.demo ? `<label><input type="checkbox" id="sm-confirm"> I verified the study, NW origin, axes, units and height datum.</label>${button("compare", "Compare in 3D")}` : "<p>Reference mismatch. Keep the capture separate.</p>"}</details>`
            : "<p>The centered view has no property location.</p>"
        }
        <div class="sm-actions">${button("guide", "Guide") + button("remove", "Remove view")}</div>
        ${button("notes", "Record observation at study probe")}`
      : "";
  const chosen = files.length
    ? `<p>${files.length} selected · ${(batchSize(files) / 1048576).toFixed(1)} MiB. Only continue if you started Site capture at ${captureOrigin}.</p>
        <details><summary>Review selected files</summary><ol>${files.map((file) => `<li>${escape(file.name)}</li>`).join("")}</ol></details>
        ${button("connect", "Send to local Site capture", true) + button("discard", "Discard selection")}`
    : "";
  if (layers && local)
    return `<h3>Compare at the survey origin</h3>
        <p>Colored points show the reconstructed scene. Gaps and offsets can reflect missing coverage or a survey mismatch.</p>
        <label class="sm-toggle"><input type="checkbox" id="sm-visible" ${visible ? "checked" : ""}>Show capture</label>
        ${layers}
        ${button("separate", "Show capture alone")}`;
  return `${report}
        ${!m && !gaussian ? `<h3>Build from a site visit</h3><p>Use overlapping photos, a clip under 24 seconds or a Quest ZIP. Survey five fit marks and two independent checks.</p>` : ""}
        ${
          busy
            ? button("cancel", "Disconnect")
            : `${chosen}
        ${
          !files.length
            ? `<div class="sm-drop">${button("pick", direct ? "Choose media or 3D view" : "Open 3D view", !m && !gaussian)}
          <p>${direct ? "Or drop photos, video, a Quest ZIP or a private view JSON or .lfgauss." : "Drop a private view JSON or .lfgauss from Site capture."}</p></div>
          ${direct ? button("connect", "Open local Site capture") : ""}`
            : ""
        }
        <p>Choose a .lfgauss with its .lflandmarks for a map estimate or its .lfplace for survey review. Add .lfdates for camera dates or .lfanchors to inspect triangulated photo points in the 3D view. On a referenced study, select up to 16 visits together (256 MiB total) or use Add visit later. A gallery of scenes alone can hold up to 64 files, loading one at a time. Private views stay in this tab. Projects, offline saves and image reviews exclude them.</p>
        ${!direct ? "<p>Prepare media on a computer running Site capture. Choose Save private 3D view, then open the JSON here.</p>" : ""}${localLab}
        ${
          label
            ? `<details><summary>Use this study reference</summary>
          <p>Only if your survey matches, copy this into Survey frame before solving. Enter offsets east and south from the NW grid corner in metres, with absolute elevation in metres. Check the datum independently.</p>
          <code>${escape(label)}</code><p>Choose Save private study view for terrain comparison. This file contains location data.</p></details>`
            : ""
        }
        <details><summary>View on Quest</summary><p>Transfer the centered private 3D view JSON or .lfgauss privately. In Local demo, choose Guide and Bring a site model. Or choose View, ‹, then Open 3D view. Keep location files off the headset.</p></details>`
        }`;
}
export function guidePanel(
  local: LocalView | undefined,
  guide: GuideStep[] | undefined,
  allowAI: boolean,
  busy: boolean,
  gaussian?: GaussianView,
  referenced = false,
  anchorCount = 0,
) {
  const studyGuide = referenced
    ? "On Study, compare an orthophoto or preview a patio on the existing ground. On a water trace, move the profile cursor to inspect the soil and ground dates."
    : "Open a study with a projected reference and height datum to match landmarks or compare a local orthophoto.";
  if (gaussian)
    return `<h3>Explore a photographic scene</h3>
    <ol><li>Start at a saved camera. Move between stops to inspect nearby details.${button("show-cameras", "View cameras")}</li>
    <li>Choose Explore to move freely on screen. Drag to look. Hold the direction buttons or use W, A, S and D. Q lowers the view and E raises it. Choose the camera number or press Home to return. These generated views can pass through objects and have no measured walking distance.</li>
    <li>Try Tabletop or Overhead for another angle. Overhead follows the local camera frame, without map alignment. Missing views can leave holes.${button("show-tabletop", "Show tabletop")}</li>
    <li>Choose AR table or Enter VR on a supported device. Use the Study tab for measurements, layers and water flow.</li></ol>
    ${anchorCount ? `<p><strong>${anchorCount} photo landmark${anchorCount === 1 ? "" : "s"}</strong> · Choose Review scene, then tap a circle for a fit point or a square for a reserved check. Find in camera follows the original observations. Dashed markers show projections at other cameras. These screen markers stay out of XR and surveyed comparisons.</p>` : ""}
    <p>${referenced ? "Use Align with landmarks to match visible features to the map. Keep check points out of the fit. Use Add visit for another scene, then Visit map to compare coverage and open a nearby camera. Reuse a named map point only after identifying the same feature. Choose Save file before leaving this tab." : studyGuide}</p><p>The scene stays local. It cannot locate a field flag or supply a ground elevation.</p>${button("capture", "Review scene")}`;
  const steps = guide ?? captureGuide(local?.model);
  return `<h3>${guide ? "AI priorities" : "Capture guide"}</h3>
        <ol>${steps
          .map(
            ({ id, title, text }) => `<li><strong>${escape(title)}</strong><p>${escape(text)}</p>
          ${id === "tabletop" || id === "cameras" ? button("show-" + id, id === "tabletop" ? "Show tabletop" : "View cameras") : ""}</li>`,
          )
          .join("")}</ol>
        <p>${studyGuide}</p>
        <p>Use AR table or Enter VR on supported devices. Stay stationary. Field AR uses your study and leaves captures out.</p>
        ${button("capture", local ? "Review capture" : "Prepare media")}
        ${
          allowAI
            ? `<p>Start <code>npm run vision</code> on this computer. Choose a goal and review the summary before sending. No photos, coordinates or geometry are included.</p>
          ${busy ? button("cancel", "Cancel") : button("ask", "Ask AI to prioritize")}`
            : ""
        }
        ${guide ? button("replay", "Replay local guide") : ""}`;
}

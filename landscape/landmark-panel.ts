import type { Landmark, Landmarks } from "../shared/landmarks.ts";
import type { PhotoAnchor } from "../shared/photo-anchors.ts";
import { exceedsLandmarkLimit, type LandmarkFit } from "./landmark-fit.ts";
import { escape } from "./markup.ts";

export function tool(id: string, title: string, primary = false) {
  return `<button type="button" data-lm="${id}" class="button${primary ? " primary" : ""}">${escape(title)}</button>`;
}

function stage(id: string, name: string, action: string) {
  return `<section class="lm-plate">
    <header><h3>${name}</h3><div class="lm-zoom">${tool(id + "-out", "−")}${tool(id + "-reset", "Fit")}${tool(id + "-in", "+")}</div></header>
    <div class="lm-picture"><canvas id="lm-${id}" tabindex="0" aria-label="${action}. Arrow keys move the target. Enter selects."></canvas></div>
    <footer>${
      id === "map"
        ? `<div id="lm-credit"></div><div class="lm-key"><span id="lm-mapped-key" hidden>○ Mapped corner</span><span>＋ Selection</span><span>↑ Grid north</span></div>`
        : `<div class="lm-step">${tool("previous", "‹")}<input type="range" aria-label="Camera stop" step="1" min="0" id="lm-station">${tool("next", "›")}</div><div id="lm-stop"></div>`
    }</footer>
  </section>`;
}
export const landmarkShell = (buildings: boolean, relief: boolean) => `<header class="lm-header">
  <div><h2 id="lm-title">Align with landmarks</h2><p>Private · Map estimate only</p></div>
  <div class="lm-actions">${tool("export", "Save file")}${tool("close", "Done", true)}</div>
</header>
<div class="lm-work">
 <section class="lm-views">
   <div class="lm-pair">${stage("map", "Study map", "Pick a map location")}${stage("camera", "Scene camera", "Pick the same landmark in this view")}</div>
   <div class="lm-toolbar">
     ${buildings ? '<label><input type="checkbox" id="lm-buildings" checked>Mapped buildings</label>' : ""}
     <label><input type="checkbox" id="lm-hints">${relief ? "Camera corner hints" : "Corner hints"}</label>
     <label><input type="checkbox" id="lm-snap" checked>Snap to corners</label>
     <label><input type="checkbox" id="lm-preview" checked>Scene on map</label>
     <label><input type="checkbox" id="lm-path" checked>Camera path</label>
     ${tool("frame", "Zoom to marks")}
   </div>
   <p class="lm-tip">Scroll or pinch to zoom. Drag to pan. The preview shows splat centers from above. Hidden surfaces and ground gaps can remain.</p>
 </section>
 <div class="lm-side">
  <nav aria-label="Landmark tools">${tool("views", "Views")}${tool("edit", "Match")}${tool("review", "Review")}</nav>
  <p id="lm-status" role="status"></p>
  <div class="lm-content"></div>
 </div>
</div>`;

export type MapReference = Pick<Landmark, "label" | "type" | "role" | "source" | "date" | "es" | "up">;

// Retain the role lock on reopening a private draft without copying a worksheet,
// camera evidence, or location authority into the existing landmark format.
export const photoPoint = (m?: Landmark) =>
  !!m?.display && /^photo-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(m.id);

// Only a new, explicitly reused check carries this editor hint. Legacy
// manual observations keep their existing editing behavior.
export const reservedCopy = (m?: Landmark) =>
  !!m?.pixels && m.role === "check" && /^copy-check-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(m.id);

function referencePicker(references: readonly MapReference[]) {
  if (!references.length) return "";
  return `<label id="lm-reference-picker">Reuse a map point from another visit
    <select id="lm-reference">
      <option value="">Choose a map point…</option>
      ${references
        .map((r, i) => {
          const [east, south] = r.es;
          const height = r.up === undefined ? "" : " · Height " + r.up.toFixed(2) + " m";
          const role = r.role === "check" ? "Check only" : "Fit";
          return `<option value="${i}">${escape(r.label)} · ${role} · E ${east.toFixed(2)} m · S ${south.toFixed(2)} m${height} · ${escape(r.source)} · ${escape(r.date ?? "Date unknown")}</option>`;
        })
        .join("")}
    </select>
  </label>`;
}

export const markFields = (
  mark: Landmark | undefined,
  index: number,
  references: readonly MapReference[] = [],
  anchor?: PhotoAnchor,
) => `
  <h3>${anchor ? "Match photo point" : mark ? "Edit landmark" : "New landmark"}</h3>
  <p>${
    anchor || photoPoint(mark)
      ? "Match the same physical detail. A mapped roof edge can differ from a wall corner. Check the source before saving. The photo point’s role stays fixed."
      : mark?.display
        ? "Match the imported 3D point to the same physical detail on the map."
        : "Pick one point on the map. Mark that same point in at least two camera views from different positions. Match eaves to eaves and walls to walls."
  }</p>
  ${mark ? "" : referencePicker(references)}
  <label>Name<input id="lm-name" maxlength="100" value="${escape(mark?.label ?? (anchor ? anchor.label.trim() || anchor.id : "Landmark " + index))}"></label>
  <div class="lm-two">
    <label>Feature<select id="lm-kind">${Object.entries({
      corner: "Wall corner",
      roof: "Roof corner",
      ground: "Ground",
      post: "Post",
      tree: "Tree base",
      other: "Other",
    })
      .map(
        ([id, name]) =>
          `<option value="${id}" ${(anchor ? "other" : mark?.type) === id ? "selected" : ""}>${name}</option>`,
      )
      .join("")}</select></label>
    <label>Use as<select id="lm-role" ${anchor || photoPoint(mark) || reservedCopy(mark) ? "disabled" : ""}><option value="fit">Fit point</option><option value="check" ${(anchor ?? mark)?.role === "check" ? "selected" : ""}>Check only</option></select></label>
  </div>
  ${reservedCopy(mark) ? '<p class="lm-minor">This point stays out of the fit. Use a separate feature for alignment.</p>' : ""}
  <div class="lm-block"><h4>1 · Map position</h4>
  <p id="lm-xy">Pick a corner or enter its coordinates.</p>
  <details${anchor || photoPoint(mark) ? " open" : ""}><summary>Coordinates and source</summary>
    <label>Coordinate system<select id="lm-system"><option value="local">From northwest corner · metres</option><option value="grid" id="lm-crs"></option></select></label>
    <div class="lm-two"><label><span id="lm-x">East (m)</span><input type="number" step="any" id="lm-east"></label><label><span id="lm-y">South (m)</span><input type="number" step="any" id="lm-south"></label></div>
    <p>Absolute height in <span id="lm-datum"></span>. Leave it blank if unknown.</p>
    <label>Height (m)<input type="number" step="any" id="lm-up" value="${mark?.up ?? ""}" placeholder="Unknown"></label>
    <label>Source<input id="lm-source" maxlength="240" value="${escape(mark?.source ?? (anchor ? "" : "Manual reference"))}" placeholder="Map or reference record"></label>
    <label>Source date<input id="lm-date" maxlength="10" value="${escape(mark?.date)}" placeholder="Year, month or date · optional"></label>
  </details></div>
  <div class="lm-block"><h4>2 · Camera observations</h4>
    <p id="lm-rays"></p><div id="lm-shots"></div>
    <div class="lm-actions">${tool("suggest", "Find match")}${tool("use", "Use suggestion")}${tool("clear", "Remove pick")}</div>
    <p class="lm-minor" id="lm-hint"></p>
  </div>
  <div class="lm-actions">${tool("save", mark ? "Update point" : "Add point", true)}${tool("cancel", mark || anchor ? "Cancel" : "Clear")}${mark ? tool("remove", "Remove") : ""}</div>
  <p class="lm-minor">Use three or more well-spaced fit points. Reserve two others as checks. Only added points go into your private file.</p>
`;

const m = (value?: number) => (value === undefined ? "—" : value.toFixed(3) + " m");
/** Advisory diagnostics only. Original image checks need calibrated JPEGs
 * and a separate survey. A render pick cannot attest to those inputs. */
function verificationNotes(data: Landmarks, fit?: LandmarkFit) {
  const marks = data.marks;
  const measured = marks.filter((p) => p.up !== undefined);
  const count = (role: Landmark["role"]) => measured.filter((p) => p.role === role).length;
  const outside = fit?.rows.filter((row) => row.outsideFit).length;
  const missingPixels = marks.filter((p) => p.pixels && p.pixels.length < 3).length;
  const direct = marks.filter((p) => p.display).length;
  const over = fit?.rows.filter(
    (row) => exceedsLandmarkLimit(row.horizontalM) || exceedsLandmarkLimit(row.verticalM),
  ).length;
  const line = (value: number | undefined, text: string) =>
    value ? "<li>" + value + " " + text + "</li>" : "";
  return `<details class="lm-verification"><summary>What’s missing for survey comparison?</summary>
 <p>These references are for visual review. Their accuracy and independence are unverified.</p>
 <ul>
 <li>References with heights · ${count("fit")} fit and ${count("check")} check. The lab needs at least 5 fit and 2 separate checks.</li>
 ${line(missingPixels, "with fewer than three image picks.")}
 ${line(direct, "with 3D positions only in this draft. Review the original photo picks separately.")}
 ${line(outside, outside === 1 ? "check outside the fit area." : "checks outside the fit area.")}
 ${line(over, over === 1 ? "mark exceeds 0.30 m horizontally or vertically in this estimate." : "marks exceed 0.30 m horizontally or vertically in this estimate.")}
 </ul>
 <p>Use a documented survey with uncertainty up to 0.10 m. Spread fit marks across both axes and several heights. Keep checks inside that area and out of the solve.</p>
 <p>Verify each feature in at least three original calibrated photos. Some scene viewpoints are interpolated. Only the separate lab checks can prepare a location file. Review terrain coverage before comparing.</p>
 </details>`;
}

export function reviewPanel(
  data: Landmarks,
  fit: LandmarkFit | undefined,
  message: string,
  confirmed: boolean,
  hasImportedUp = data.level.kind === "up",
) {
  const fitPoints = data.marks.filter((p) => p.role === "fit");
  const checks = data.marks.length - fitPoints.length;
  const used =
    fit && fit.fit.count !== fitPoints.length
      ? `${fit.fit.count} of ${fitPoints.length} fit used`
      : `${fitPoints.length} fit`;
  const height = !fit?.vertical
    ? "Height unverified"
    : exceedsLandmarkLimit(fit.fit.verticalMaxM) || exceedsLandmarkLimit(fit.check.verticalMaxM)
      ? "Height disagreement"
      : "Height estimate only";
  const options = (id?: string) =>
    fitPoints
      .map(
        (p) => `<option value="${escape(p.id)}" ${p.id === id ? "selected" : ""}>${escape(p.label)}</option>`,
      )
      .join("");
  return `<h3>${fit ? "Map estimate" : "Check the alignment"}</h3>
    <p>${used} · ${checks} held out · ${height}</p>
    <div class="lm-block">
      <label>How is the scene levelled?
      <select id="lm-level">
       <option value="horizontal" ${data.level.kind === "horizontal" ? "selected" : ""}>Fit points share one level</option>
       <option value="heights" ${data.level.kind === "heights" ? "selected" : ""}>Individual heights</option>
       ${hasImportedUp ? `<option value="up" ${data.level.kind === "up" ? "selected" : ""}>Up direction from file</option>` : ""}
      </select></label>
      ${hasImportedUp && data.level.kind !== "up" ? '<p class="lm-minor">Saving or closing keeps only the selected method. Choose “Up direction from file” to restore the imported direction first.</p>' : ""}
      ${data.level.kind === "horizontal" ? `<label class="lm-line"><input id="lm-horizontal" type="checkbox" ${confirmed ? "checked" : ""}>I checked that the fit points lie on a horizontal plane.</label><p class="lm-minor">A sloping driveway or mixed wall and roof heights need individual heights.</p>` : ""}
      <details><summary>Set a measured distance</summary>
        <p>Use the horizontal distance between two fit points. This changes scale only.</p>
        <div class="lm-two"><label>From<select id="lm-from">${options(data.distance?.a)}</select></label><label>To<select id="lm-to">${options(data.distance?.b ?? fitPoints[1]?.id)}</select></label></div>
        <label>Distance (m)<input type="number" step="any" min="0" id="lm-distance" value="${data.distance?.metres ?? ""}"></label>
        <div class="lm-actions">${tool("scale", "Set scale")}${tool("auto", "Use fit scale")}</div>
      </details>
    </div>
    ${
      fit
        ? `<div class="lm-metrics">
     <span>Fit XY RMS<b>${m(fit.fit.rmsM)}</b></span><span>Check XY RMS<b>${m(fit.check.rmsM)}</b></span>
     ${fit.fit.verticalCount ? `<span>Fit Z RMS<b>${m(fit.fit.verticalRmsM)}</b></span><span>Check Z RMS<b>${m(fit.check.verticalRmsM)}</b></span>` : ""}
     <span>Worst XY fit<b>${m(fit.fit.maxM)}</b></span><span>Worst XY check<b>${m(fit.check.maxM)}</b></span>
     ${fit.fit.verticalCount ? `<span>Worst Z fit<b>${m(fit.fit.verticalMaxM)}</b></span><span>Worst Z check<b>${m(fit.check.verticalMaxM)}</b></span>` : ""}</div>
     <p>Scale ${fit.metresPerUnit.toPrecision(5)} m per scene unit${data.distance ? " · measured" : ""}. Horizontal errors are distances to the supplied references.</p>
     ${fit.warnings.map((t) => `<p class="lm-warning">${escape(t)}</p>`).join("")}`
        : `<p class="lm-warning">${escape(message)}</p>`
    }
    <p class="lm-minor">Check points do not influence the fit. Marks from the same map can share a position error. This preview cannot place flags, change terrain or authorize surveyed runoff.</p>
    ${verificationNotes(data, fit)}
    <div class="lm-actions">${tool("edit", "Add landmark", true)}${tool("undo", "Undo change")}</div>
    <div class="lm-list">${data.marks
      .map((p, i) => {
        const r = fit?.rows.find((r) => r.id === p.id);
        const role = p.role === "fit" ? "Fit" : r?.outsideFit ? "Check · Outside fit" : "Check";
        const margin = r?.marginM === undefined ? "" : " · " + m(r.marginM) + " to fit edge";
        return `<button type="button" data-role="${p.role}" data-point="${i}"><b>${i + 1}</b><span>${escape(p.label)}
        <small>${role}${margin} · ${p.pixels?.length ? p.pixels.length + " views" : "3D point"}${r?.outlier ? " · Outlier" : ""}${r?.angleDeg != null ? " · " + r.angleDeg.toFixed(1) + "°" : ""}${r?.pixelError != null ? " · " + r.pixelError.toFixed(1) + " px" : ""}</small></span><strong>${r ? "XY " + m(r.horizontalM) : ""}${r?.verticalM != null ? "<small>Z " + m(r.verticalM) + "</small>" : ""}</strong></button>`;
      })
      .join("")}</div>
    <details><summary>Reference and limitations</summary><p>${escape(data.frame)}</p>
      <p>All distances are in metres. The colored path is estimated from saved camera positions. Lines from points to crosses show fit and check errors. Check levels and source dates on site before relying on a measurement.</p>
      ${data.marks.map((p, i) => `<p>${i + 1}. ${escape(p.source)} · ${escape(p.date ?? "Date unknown")}</p>`).join("")}
    </details>
  `;
}

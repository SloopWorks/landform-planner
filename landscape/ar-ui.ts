const paths = {
  close: "M6 6l12 12M6 18L18 6",
  camera:
    "M3 6h4l2-3h6l2 3h4a1 1 0 011 1v12a1 1 0 01-1 1H3a1 1 0 01-1-1V7a1 1 0 011-1z M16 13a4 4 0 11-8 0 4 4 0 018 0",
  preview: "M2 18L9 5l6 10 3-6 5 9z M6 11l3 1 2-3",
  flags: "M5 21V3m0 1c5-5 9 4 15 0v10c-6 4-10-5-15 0",
  layers: "M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5",
  view: "M2 6h8m4 0h8M2 18h4m4 0h12M2 12h13m4 0h3M14 6a2 2 0 11-4 0 2 2 0 014 0M10 18a2 2 0 11-4 0 2 2 0 014 0M19 12a2 2 0 11-4 0 2 2 0 014 0",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  locate: "M3 9l18-6-6 18-3-9z",
  center: "M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M15 12a3 3 0 11-6 0 3 3 0 016 0",
  xr: "M4 6h16l2 3v8l-3 1h-4l-3-4-3 4H5l-3-1V9z M6 11h2m8 0h2",
};
export const icon = (id: keyof typeof paths) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[id]}"/></svg>`;
export function fieldDialog() {
  const root = document.createElement("dialog");
  root.className = "far";
  root.setAttribute("aria-label", "Field AR");
  root.innerHTML = `
 <video muted playsinline hidden></video>
 <canvas class="far-gl" aria-hidden="true"></canvas>
 <canvas class="far-hud" aria-hidden="true"></canvas>
 <div class="far-reticle" aria-hidden="true"></div>
 <div class="far-title">
 <button data-act="close" aria-label="Close Field AR" autofocus>${icon("close")}</button>
 <div><small>Field AR</small><b id="far-site"></b></div>
 <button id="far-xr" data-act="spatial" hidden>${icon("xr")} Spatial AR</button>
 <strong id="far-mode">Preview</strong>
 </div>
 <div class="far-info"><div id="far-msg" role="status" hidden></div><span id="far-legend" hidden></span></div>
 <button data-act="flags" id="far-locator" aria-label="Open flag map"><canvas></canvas></button>
 <div class="far-dock">
 <div class="far-sight" hidden>
 <p id="far-guidance"></p>
 <div class="far-row"><button data-act="confirm" class="far-primary">${icon("center")} Sight B</button>
 <button data-act="gps">${icon("locate")} Use GPS</button></div>
 </div>
 <div class="far-line">
 <button data-act="prev" aria-label="Previous line">${icon("back")}</button>
 <div><select id="far-route" aria-label="Focus line"></select><small id="far-station"></small></div>
 <button data-act="next" aria-label="Next line">${icon("next")}</button>
 <button data-act="center" aria-label="Recenter preview" title="Recenter preview">${icon("center")}</button>
 </div>
 <div class="far-tools">
 <button data-act="camera" class="far-primary">${icon("camera")}Camera</button>
 <button data-act="flags">${icon("flags")}Flags</button>
 <button data-act="layers">${icon("layers")}Layers</button>
 <button data-act="view">${icon("view")}View</button>
 </div>
 </div>
 <div class="far-shade" hidden></div>
 <section class="far-sheet" role="dialog" aria-labelledby="far-heading" hidden>
 <div class="far-head"><h2 id="far-heading"></h2><button data-act="done">Done</button></div>
 <div class="far-body">
 <div data-pane="flags">
 <p>Stand at A and aim at the base of B. Replace the suggested points with two known ground locations at least 3 m apart. Tap the map to move a flag.</p>
 <div class="far-row"><button data-act="A">Flag A</button><button data-act="B">Flag B</button>
 <button data-act="out" aria-label="Zoom out">−</button><button data-act="in" aria-label="Zoom in">+</button></div>
 <canvas id="far-map" aria-label="Flag locations"></canvas>
 <b id="far-pair"></b>
 <form id="far-coords">
 <label><span></span><input required inputmode="decimal" type="number" step="any"></label>
 <label><span></span><input required inputmode="decimal" type="number" step="any"></label>
 <button>Set A</button></form>
 <button data-act="revert" hidden>Discard coordinate edits</button>
 <p id="far-problem" role="status"></p>
 <div class="far-row"><button data-act="stand">Preview from A</button><button data-act="download">Print flags</button></div>
 <p>Print both targets with coordinates or use your own flags. Alignment is manual. Re-sight after moving.</p>
 <button data-act="align" class="far-primary">Align camera at A</button>
 </div>
 <div data-pane="layers">
 <div class="far-row"><button data-act="plan">Plan</button><button data-act="water">Water</button><button data-act="all">All lines</button><button data-act="clear">Clear</button></div>
 <h3>Ground surface</h3>
 <select id="far-tint" aria-label="Ground surface"></select>
 <p id="far-note"></p><div id="far-key"></div>
 <label>Opacity <output></output><input type="range" id="far-opacity" min="5" max="100" value="52"></label>
 <h3>Lines and features</h3>
 <div id="far-layers"></div><p id="far-loading"></p>
 <p>Load more sources in Landscape, then reopen AR. Regional summaries and records without mapped locations stay in the planner.</p>
 </div>
 <div data-pane="view">
 <p>Drag to look around the preview. In Camera, stand at A and sight B, or use GPS with an absolute compass. Keep your phone upright.</p>
 <label>Lens height above ground <output></output><input type="range" id="far-height" min="2" max="8" step=".05" value="5.25"></label>
 <label>Camera field of view <output></output><input type="range" id="far-fov" min="35" max="115" value="68"></label>
 <label>Camera range <output></output><input type="range" id="far-range" min="50" max="3000" step="25" value="800"></label>
 <p>Match the long edge of the camera frame. Recheck against a known point away from the center.</p>
 <label class="far-check"><input type="checkbox" id="far-labels" checked> Feature labels</label>
 <p>Preview uses the aerial image or shaded relief as its background. Camera shows the live lens behind your overlays.</p>
 <div class="far-row"><button data-act="overview">Overview</button><button data-act="stand">Preview from A</button></div>
 <button data-act="spatial">${icon("xr")} Spatial AR</button>
 <h3>Field limits</h3>
 <p>For planning only. Check your surroundings and confirm positions before staking or digging. GPS, lens, terrain and compass errors can shift the lines.</p>
 <p>Landform does not upload camera frames, phone fixes or flag adjustments. Printed flags include coordinates. Closing AR clears the session.</p>
 <p id="far-credit"></p>
 </div>
 <div data-pane="spatial">
 <p id="far-capability"></p>
 <div id="far-spatial">
 <h3>Tabletop</h3>
 <p>Place the study on a scanned horizontal surface. Select once to position it.</p>
 <button data-act="table" class="far-primary">Place model</button>
 <h3>Full scale</h3>
 <p>Set A and B in Flags first. Aim at the ground at A and select, then repeat at B. Clear a safe space and keep both markers in view.</p>
 <button data-act="field" class="far-primary">Align to flags</button>
 <p>Use the selected layers. Squeeze to reset placement or exit using the system menu. Verify alignment before use.</p>
 </div>
 </div>
 </div></section>
 <div id="far-immersive" hidden><p></p><div class="far-row"><button data-act="reset">Reset</button><button data-act="end">Exit AR</button></div></div>`;
  document.body.append(root);
  root.showModal();
  return root;
}

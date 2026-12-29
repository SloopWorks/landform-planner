const paths = {
  move: "M12 2v20M2 12h20M8 6l4-4 4 4M8 18l4 4 4-4M6 8l-4 4 4 4M18 8l4 4-4 4",
  size: "M4 4 20 20M4 12V4h8M12 20h8v-8",
  close: "M6 6l12 12M6 18L18 6",
  camera:
    "M3 6h4l2-3h6l2 3h4a1 1 0 011 1v12a1 1 0 01-1 1H3a1 1 0 01-1-1V7a1 1 0 011-1z M16 13a4 4 0 11-8 0 4 4 0 018 0",
  preview: "M2 18L9 5l6 10 3-6 5 9z M6 11l3 1 2-3",
  guide: "M12 6C9 4 6 4 2 5v14q5-2 10 1 5-3 10-1V5c-4-1-7-1-10 1v14",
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
function xrPanel(legend: boolean) {
  return ` <section class="far-xr-panel" aria-label="${legend ? "Pinned legend" : "Spatial AR controls"}" ${legend ? "hidden" : ""}>
 <div class="far-xr-bar">
 <button data-panel="move" aria-label="Move panel" title="Drag or use arrow keys to move the panel">${icon("move")} Move</button>
 <button data-panel="reset">Reset layout</button>
 </div>
 <div class="far-xr-content">${legend ? '<div id="far-xr-legend"></div>' : '<p role="status"></p><div id="far-xr-tools" hidden></div>'}</div>
 <div class="far-row">${legend ? "<strong>Legend</strong>" : '<button data-act="reset">Reset</button><button data-act="end">Exit AR</button>'}
 <button data-panel="size" aria-label="Size panel" title="Drag or use arrow keys to resize the panel">Size ${icon("size")}</button></div>
 </section>`;
}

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
 <aside id="far-intro" hidden aria-label="Welcome to Field AR">
 <button data-act="tour"><strong>Explore this study</strong><span>Drag to look around. Take a short tour ${icon("next")}</span></button>
 <button data-act="dismiss" aria-label="Dismiss introduction">${icon("close")}</button>
 </aside>
 <div class="far-dock">
 <div class="far-sight" hidden>
 <p id="far-guidance"></p>
 <div class="far-row"><button data-act="confirm" class="far-primary">${icon("center")} Sight B</button>
 <button data-act="gps">${icon("locate")} Use GPS</button></div>
 </div>
 <div class="far-row" id="far-flow" hidden>
 <button data-act="play-flow">Pause flow</button>
 <button data-act="speed-flow">1×</button>
 <button data-act="walk-flow">Eye level</button>
 </div>
 <div class="far-line">
 <button data-act="prev" aria-label="Previous line">${icon("back")}</button>
 <div><select id="far-route" aria-label="Focus line"></select><button id="far-station" data-act="details" aria-label="Focused line details"></button></div>
 <button data-act="next" aria-label="Next line">${icon("next")}</button>
 <button data-act="center" aria-label="Recenter preview" title="Recenter preview">${icon("center")}</button>
 </div>
 <div class="far-tools">
 <button data-act="camera" class="far-primary">${icon("camera")}Camera</button>
 <button data-act="flags">${icon("flags")}Flags</button>
 <button data-act="layers">${icon("layers")}Layers</button>
 <button data-act="view">${icon("view")}View</button>
 <button data-act="guide">${icon("guide")}Guide</button>
 </div>
 </div>
 <div class="far-shade" hidden></div>
 <section class="far-sheet" role="dialog" aria-labelledby="far-heading" hidden>
 <div class="far-head"><h2 id="far-heading"></h2><button data-act="done">Done</button></div>
 <div class="far-body">
 <div data-pane="guide">
 <div id="far-lesson" aria-live="polite"></div>
 <div class="far-row"><button data-act="prior">Back</button><button data-act="advance" class="far-primary">Next</button></div>
 <div id="far-topics" aria-label="Guide topics" role="group"></div>
 </div>
 <div data-pane="details">
 <div id="far-summary"></div>
 <div class="far-row"><button data-act="reveal" class="far-primary">Show line</button><button data-act="manage">Open layers</button></div>
 </div>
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
 <div id="far-water" hidden>
 <b id="far-water-count"></b>
 <p>White crests move downstream. Wider cyan lines have more upstream area. Pale blue marks incomplete coverage. Depth and speed are unknown.</p>
 <button data-act="inspect-flow" class="far-primary">Inspect runoff</button>
 </div>
 <p id="far-water-empty" hidden>No modeled reaches at this threshold on covered ground. Check the upstream threshold in Landscape → Water.</p>
 <h3>Ground surface</h3>
 <select id="far-tint" aria-label="Ground surface"></select>
 <p id="far-note"></p><div id="far-key" tabindex="0" role="region" aria-label="Surface legend"></div>
 <label>Opacity <output></output><input type="range" id="far-opacity" min="5" max="100" value="52"></label>
 <h3>Lines and features</h3>
 <p>The selected line appears gold in preview and on the locator. Tabletop uses the layer colors below.</p>
 <div class="far-row far-search"><input id="far-find" type="search" aria-label="Search lines and features" placeholder="Search lines and features">
 <button data-act="visible" aria-pressed="false">Visible</button></div>
 <p id="far-loading" role="status"></p><div id="far-layers"></div>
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
 <p>Look down to see the study 90 cm below eye level. To use a real desk instead, scan it and select at the steady ring.</p>
 <div class="far-row"><button data-act="table" class="far-primary">Low tabletop</button>
 <button data-act="surface">Place on surface</button></div>
 <h3>Full scale</h3>
 <p>Set A and B in Flags first. Aim at the ground at A and select, then repeat at B. Clear a safe space and keep both markers in view.</p>
 <button data-act="field" class="far-primary">Align to flags</button>
 <p>Look at a line or pin to highlight it. Select for details, or select clear space to open controls. In Legend, choose Pin legend to keep the key beside the model. Hold Move or Size to adjust a panel.</p>
 <p>Pinch with both hands to turn, zoom, push or pull the tabletop. On a phone, use two fingers outside the panels and slide up for farther or down for nearer. Turn &amp; zoom also works with one input. Select another feature while details stay open. Tabletop can hide your surroundings. Stay still, keep the boundary enabled and verify field alignment.</p>
 </div>
 </div>
 </div></section>
 <div id="far-immersive" hidden>
 <div class="far-xr-space">
 <div class="far-xr-touch"></div>
 ${xrPanel(false)}
 ${xrPanel(true)}</div></div>`;
  document.body.append(root);
  root.showModal();
  return root;
}

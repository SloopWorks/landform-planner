"use strict";

(() => {
  const terrain = window.LandformTerrain;
  const U = window.LandformFieldUnits;
  const graphics = window.LandformGraphics;
  const offline = window.LandformLandscape?.offline;
  // Only the bundled study is available until the account service confirms
  // live access. The standalone file and downloaded studies have no account.
  const hosted = !offline && /^https?:$/.test(location.protocol);
  let demo = hosted;
  let account = "";
  let checkingProfile = false;
  // Keep demo work in memory. Never guess which signed-in user owns a
  // browser's old, unscoped addresses, camera position or field notes.
  const localKey = key => demo || checkingProfile ? "" : account ? key + ":" + account : key;
  document.body.toggleAttribute("data-demo", demo);
  const imported = window.LandformTransou ?? null;
  const isBundled = dataset => !!imported && (dataset === imported ||
    window.LandformLandscape?.surveyDataset?.(dataset) === imported);
  const farmSite = imported ? {
    name: "3805 Transou Rd",
    location: "Pfafftown, North Carolina",
    boundary: imported.studyArea,
    dataset: imported
  } : null;
  const farmPlace = farmSite ? {
    id: "transou",
    name: farmSite.name,
    county: "Pfafftown · Imported terrain",
    terms: "road forsyth county north carolina nc 27040",
    boundary: farmSite.boundary
  } : null;
  const byId = id => document.getElementById(id);
  const map = byId("map");
  const fitMap = byId("fit-map");
  const aerialDetail = window.LandformDetail?.mapLayer(map);
  const profile = byId("profile");
  const workspace = byId("workspace");
  const setup = byId("site-setup");
  const preview = byId("print-preview");
  const gradeRange = byId("grade-range");
  const gradeNumber = byId("grade-number");
  const scrubber = byId("profile-scrubber");
  const mapStage = byId("map-stage");
  const directionSelect = byId("trace-direction");
  const traceBearing = byId("trace-bearing");
  const destinationButton = byId("trace-destination");
  const directionsHelp = {
    both: "Follow the terrain on both sides of the start.",
    bearing: "Guide the initial heading clockwise from grid north.",
    ridge: "Look for higher ground with lower shoulders along the trace.",
    valley: "Look for lower ground with higher banks along the trace.",
    destination: "Pick a point inside the study area. The trace follows the grade as close as the terrain allows."
  };
  const lineTypeInputs = document.querySelectorAll('input[name="line-type"]');
  const layers = {
    hillshade: true, contours: true, aerial: false, slope: false, parcels: false,
    keylines: true, guides: true, transects: true, graded: true,
    boundary: true, manual: true, noData: true, design: true
  };
  let savedTerrainSurface = "aerial";
  try {
    const saved = offline?.baseLayers ?? JSON.parse(localStorage.getItem("landform-atlas-layers") || "{}");
    for (const name of Object.keys(layers)) if (typeof saved[name] === "boolean") layers[name] = saved[name];
    if (["none", "relief", "aerial"].includes(saved.terrainSurface)) savedTerrainSurface = saved.terrainSurface;
    else if (!layers.aerial && !layers.hillshade) savedTerrainSurface = "none";
    else if (saved.terrainAerial === false) savedTerrainSurface = "relief";
  } catch {}
  let planBeforeLandscape;
  function restorePlanLayers() {
    if (!planBeforeLandscape) return;
    Object.assign(layers, planBeforeLandscape);
    for (const key of Object.keys(planBeforeLandscape)) byId("layer-" + key).checked = layers[key];
    planBeforeLandscape = null;
    refreshLayerControls();
  }
  function saveLayers() {
    try { localStorage.setItem("landform-atlas-layers", JSON.stringify({...layers, ...planBeforeLandscape, terrainSurface: state.terrainSurface})); } catch {}
  }
  const planColors = { keylines: "#007488", guides: "#526d39", transects: "#42486b", graded: "#a35b24" };
  const planFields = {
    "plan-bearing": "bearing", "plan-spacing": "spacing", "plan-guide-spacing": "guideSpacing",
    "plan-guide-count": "guideCount", "plan-grade": "grade", "plan-limit": "maxCandidates"
  };
  const planKinds = { keylines: "Keyline", guides: "Guide", transects: "Transect", graded: "Scenario" };
  const planSettings = Object.fromEntries(Object.entries(planFields).map(([id, key]) => [key, Number(byId(id).value)]));
  const canvas = byId("terrain-3d");
  const terrainView = window.LandformTerrain3D?.create(canvas);
  const inspectSelect = byId("plan-inspect");
  let fieldWorkspace, boundaryVertices, landscape, flowControl;
  let planFrame = 0;
  const mobile = window.matchMedia("(max-width: 767px)");
  let farmSession = null;
  const state = {
    site: offline?.site ?? {...(farmSite ?? terrain.sample)},
    isSample: !(offline?.site?.dataset || farmSite),
    start: offline || farmSite ? null : { x: 311, y: 384 },
    grade: offline || farmSite ? 0 : -.5,
    gradePreference: -.5,
    lineType: offline || farmSite ? "level" : "graded",
    direction: "both",
    bearing: 90,
    destination: null,
    trace: null,
    reference: null,
    mode: "plan",
    view: "map",
    terrainSurface: savedTerrainSurface,
    interval: 10,
    plan: null,
    overlays: [],
    inspectKind: "keylines",
    selectedId: "",
    previousAtlasMarkKey: null,
    tool: "",
    keyboardCursor: null,
    areaPoints: [],
    setup: null,
    loadId: 0,
    zoom: 1,
    center: [600, 360],
    plotPoint: null,
    magnification: 1,
    profileCollapsed: true,
    printReturn: null
  };

  let displayedSite = state.site;
  let pendingTerrain, pendingImagery, imageryTask;
  const imageryStatus = new WeakMap();
  graphics.mountMap(map, displayedSite.dataset);
  graphics.mapLayers(map, layers);
  graphics.keylineIllustration(byId("keyline-map"));

  function announce(message) {
    byId("announce").textContent = message;
  }

  function inspectedLine() {
    return state.plan?.[state.inspectKind]?.find(line => line.id === state.selectedId);
  }

  function activeProfile() {
    return state.mode === "manual" ? state.trace : inspectedLine();
  }

  function lineName(line, kind, index) {
    if (kind === "keylines" || kind === "graded") return planKinds[kind] + " " + (index + 1);
    return planKinds[kind] + " " + (index + 1) +
      (kind === "guides" && Number.isFinite(line.offset) ? " · " + graphics.signed(line.offset, " ft", 0) : "");
  }

  function lineOverlays() {
    const overlays = [];
    for (const kind of ["transects", "guides", "graded", "keylines"]) {
      for (const line of state.plan[kind]) {
        const segments = line.segments?.length ? line.segments : [line.points];
        for (const points of segments) {
          if (points.length < 2) continue;
          overlays.push({ id: line.id, layer: kind, points, color: planColors[kind],
            width: kind === "keylines" ? 2.5 : kind === "transects" ? 1.45 : 1.4,
            dashed: kind === "transects" || kind === "graded" });
        }
      }
    }
    for (const candidate of state.plan.candidates) {
      if (!candidate.keylineId) continue;
      const index = state.plan.keylines.findIndex(line => line.id === candidate.keylineId);
      if (index < 0) continue;
      overlays.push({ id: candidate.keylineId, layer: "keylines", points: [candidate], color: "#c67534",
        label: "K" + (index + 1), marker: true });
    }
    return overlays;
  }

  const imagery = () => window.LandformLandscape?.imagerySession?.(state.site.dataset);
  const imageView = () => window.LandformLandscape?.imageryView?.(state.site.dataset);
  const visualOnlyAerial = dataset => window.LandformLandscape?.visualOnlyAerial?.(dataset);
  function hasAerial(print = false) {
    const { dataset } = state.site;
    if (print && visualOnlyAerial(dataset)) return false;
    return !dataset || Boolean(dataset.aerial || (!print && imageView()?.url));
  }

  // A swipe, a selected day and even a transparent inspection must never
  // borrow pixels from the base map. The print sheet has its own source check.
  function surfaceFor(view, print = false) {
    if (!print && landscape?.showingStudyImagery()) return "relief";
    const choice = view === "terrain" ? state.terrainSurface : layers.aerial ? "aerial" : layers.hillshade ? "relief" : "none";
    return choice === "aerial" && !hasAerial(print) ? "relief" : choice;
  }

  function mapLayersFor(view, print = false) {
    const surface = surfaceFor(view, print);
    const aerial = surface === "aerial";
    return { ...layers, aerial, hillshade: surface === "relief" || (aerial && Boolean(state.site.dataset?.aerialPartial)) };
  }

  function chooseSurface(choice) {
    state.terrainSurface = choice;
    layers.aerial = choice === "aerial";
    layers.hillshade = choice === "relief";
  }

  function visibleProfilePoint() {
    return layers[state.mode === "manual" ? "manual" : state.inspectKind] ? state.plotPoint : null;
  }

  let cachedSceneLines, studyDrainage = false, projectWorkspace, teamRoutes = [], sharedMarks = [], teamCursor, sharedCaptionKey;
  let currentStudy = state.site;
  const legend = workspace.querySelector(".atlas-legend");
  let animatedFlow = false, flowSource;
  let legendContributors, lastTerrainKey;
  function terrainKey(dataset, flat) {
    if (!dataset) return "";
    const grid = "Working grid " + U.format(dataset.spacing,"ft",3);
    if (flat && !layers.slope && !mapLayersFor("map").hillshade) return grid + ".";
    const size = terrain.reliefSize(dataset);
    const status = canvas.dataset.lodGroundStatus;
    const pitch = flat ? Math.max(size.dx, size.dy) : Number(canvas.dataset.lodMeshSpacing);
    const note = flat ? "" : status === "loading" ? " Loading terrain detail." :
      status === "unavailable" ? " Detail unavailable here." :
      status === "refined" ? " Finer heights are for display only." : "";
    return grid + " · " +
      (flat ? "Shading " : "Visible mesh target ") + (pitch > 0 ? U.format(pitch,"ft",3) : "unknown") + "." + note;
  }
  const imageContributors = () => (state.view === "terrain" ? canvas : map).imageContributors;
  function displayedImagery() {
    return imagery()?.displayLabels(imageContributors()) ?? imageView();
  }
  function drawLegend(print = false) {
    // A closed key can otherwise retain withdrawn sources until it reopens.
    const key = byId(print ? "sheet-legend" : "map-legend");
    if (!print && !legend.open) {
      if (key.firstChild) key.replaceChildren();
      return;
    }
    if (!window.LandformLandscape) return;
    const {dataset} = state.site;
    const flat = print || state.view === "map";
    const render = flat ? undefined : terrainView?.legendState();
    // The section renderer replaces the stroke pass. A depth slice also
    // replaces the entire terrain texture with the soil layer.
    const slice = render?.slice;
    const soilOnly = slice && render.scene?.subsurface?.mode === "depth";
    const manual = !slice && !state.setup && state.mode === "manual" && layers.manual && state.trace?.distance;
    const studyFlow = studyDrainage && Boolean(landscape?.getFlowLinks()?.length) && !state.setup;
    const lines = Object.fromEntries(Object.entries(planColors)
      .filter(([key]) => !slice && !state.setup && layers[key] && state.plan?.[key].length));
    const preview = !print && displayedImagery();
    const session = imagery();
    const sections = soilOnly ? [] : window.LandformLandscape.mapLegend({
      flat, layers:slice ? {slope:layers.slope} : layers, lines, manual, surface:surfaceFor(state.view,print),
      imagery:preview ? {label:preview.legend ?? preview.label,credit:preview.credit,analysis:Boolean(session?.analysisVisible),
        fallback:Boolean(preview.fallback)}
        : visualOnlyAerial(dataset) ? {label:"Original · Visual reference only",credit:dataset.aerialCredit} : undefined,
      satellite:dataset?.aerialType === "Satellite imagery" ? dataset.aerialDate : undefined,
      aerialStatus:flat ? undefined : canvas.dataset.aerialStatus,
      terrainKey: !print && !slice ? terrainKey(dataset,flat) : undefined,
      range:flat ? undefined : terrainView?.reliefRange()?.map(n => U.format(n, "ft", 1)),
      slopeBands:terrain.slopeBands, interval:U.format(state.interval, "ft", 2),
      gaps:!dataset || Boolean(map.querySelector('[data-layer="noData"]')),
      parcels:dataset?.parcels?.length || dataset?.addressParcel?.length,
      selected:state.selectedId && ["keylines","guides"].includes(state.inspectKind) && lines[state.inspectKind],
      destination:state.trace?.target, checks:state.trace?.events?.length,
      reference:state.grade !== 0 && state.reference?.points?.length,
      flow:print ? (studyFlow ? "print" : undefined) : flowSource,
      team:print || slice || state.setup ? [] : teamRoutes.filter(r=>!r.transient||r.marker)
    });
    const view = flat ? "map" : slice ? "surface" : "terrain";
    const design = soilOnly ? [] : fieldWorkspace?.getLegend(view, !print && animatedFlow, render?.scene) ?? [];
    const study = landscape?.legend(flat, print, studyFlow, render) ?? [];
    window.LandformLandscape.renderLegend(key, render?.empty ? [] : [...study, ...design, ...sections], print);
  }
  legend.addEventListener("toggle", () => drawLegend());
  function updateTerrainView() {
    // Keep the chosen terrain on Plan and Info. Never mix the unmodified
    // study with a modified drainage surface or fill a dry storm with paths.
    const dock = workspace.dataset.atlasDock;
    const studyLinks = landscape?.getFlowLinks();
    if (dock === "field" || !landscape?.usesStudyDrainage()) studyDrainage = false;
    else if (dock === "landscape") studyDrainage = true;
    fieldWorkspace?.setDrainageContext(!studyDrainage);
    const designLinks = fieldWorkspace?.getFlowLinks();
    const links = state.setup ? null : studyDrainage ? studyLinks : designLinks;
    const crossings = studyDrainage && links?.length ? landscape.getCrossings() : undefined;
    const flow = flowControl?.sync(links, state.site.boundary, state.view === "map",
      studyDrainage ? "study" : fieldWorkspace?.getFlowSource(), crossings);
    const animated = Boolean(flowControl && links != null);
    fieldWorkspace?.renderMap(map, animated);
    animatedFlow = animated;
    flowSource = flow ? (studyDrainage ? "study" : fieldWorkspace?.getFlowSource()) : undefined;
    if (state.view !== "terrain" || !terrainView) return drawLegend();
    const currentScene = landscape?.scene();
    if (currentScene?.subsurface) flowSource = undefined;
    const trace = state.mode === "manual" && layers.manual ? state.trace : null;
    const designs = fieldWorkspace?.getRoutes(animated);
    if (!cachedSceneLines || cachedSceneLines.base !== state.overlays || cachedSceneLines.designs !== designs || cachedSceneLines.trace !== trace || cachedSceneLines.crossings !== crossings) {
      const manual = [...teamRoutes];
      if (trace) {
        manual.push({id:"manual",layer:"manual",points:trace.points,color:"#095ac6",width:2.8});
        if (trace.target) manual.push({id:"manual-target",layer:"manual",points:[trace.target],color:"#007266",marker:true});
      }
      cachedSceneLines = {base:state.overlays, designs, trace, crossings,
        routes:manual.length || designs?.length || crossings?.length
          ? [...state.overlays,...manual,...(designs || []),...(crossings || [])] : state.overlays};
    }
    const overlays = cachedSceneLines.routes;
    const surface = surfaceFor("terrain");
    const sceneLayers = { ...layers, aerial: surface === "aerial", hillshade: surface === "relief" };
    const restrictedOverlay = fieldWorkspace?.field.hasSatelliteReference() || landscape?.restrictedAtlasOverlay() ||
      (sceneLayers.aerial && visualOnlyAerial(state.site.dataset));
    terrainView.render({ restrictedOverlay, dataset: state.site.dataset, boundary: state.site.boundary, layers: sceneLayers, overlays, flow,
      exaggeration: Number(byId("exaggeration").value), interval: state.interval, selection: state.selectedId,
      focus: landscape?.focus() ?? fieldWorkspace?.getInspectionPoint() ?? visibleProfilePoint(),
      landscape: currentScene, reliefOverlay: landscape?.texture(fieldWorkspace?.field.getSurface()) ?? fieldWorkspace?.field.getSurface(), surfaceElevation: fieldWorkspace?.getElevation(), scene: fieldWorkspace?.getScene(), waterElevation: fieldWorkspace?.getWater() });
    drawLegend();
  }

  function setView(view) {
    if (view === "terrain" && (state.setup || state.tool || !terrainView?.supported)) return;
    state.view = view;
    const is3d = view === "terrain";
    byId("view-map").setAttribute("aria-pressed", String(!is3d));
    byId("view-terrain").setAttribute("aria-pressed", String(is3d));
    map.toggleAttribute("hidden", is3d);
    canvas.hidden = !is3d;
    terrainView?.setVisible?.(is3d);
    if (is3d) aerialDetail?.clear();
    byId("terrain-camera").hidden = !is3d;
    byId("live-scale").hidden = is3d;
    mapStage.querySelector(".north-mark").hidden = is3d;
    fitMap.title = is3d ? "Reset 3D camera" : "Fit study area";
    fitMap.setAttribute("aria-label", fitMap.title);
    if (is3d) {
      fitMap.removeAttribute("aria-current");
      byId("zoom-in").disabled = false;
      byId("zoom-out").disabled = false;
    } else updateViewport();
    refreshLayerControls();
  }

  function renderInventory() {
    const options = state.plan?.[state.inspectKind] ?? [];
    for (const button of document.querySelectorAll("[data-line-kind]")) {
      button.setAttribute("aria-pressed", String(button.dataset.lineKind === state.inspectKind));
    }
    const reasons = {
      keylines: "No valley-break candidates at this scan bearing and spacing.",
      guides: planSettings.guideCount ? "Parallel guides need a candidate keyline and usable elevation." : "Set guides per side to generate parallel guides.",
      transects: "No scan transects have usable elevation.",
      graded: !state.plan.keylines.length ? "No candidate keyline at this scan bearing and spacing. Adjust the scan to look for a valley break."
        : planSettings.grade ? "No candidate supports a trace at this scenario grade." : "Enter a nonzero scenario grade to generate graded lines."
    };
    byId("plan-line-detail").textContent = options.length ? "" : state.site.dataset?.planningAllowed === false && state.inspectKind !== "transects"
      ? "These lines require finer bare-earth elevation." : reasons[state.inspectKind];
    const placeholder = new Option(options.length ? "Select a line" : "No lines available", "");
    inspectSelect.replaceChildren(placeholder, ...options.map((line, index) => new Option(
      lineName(line, state.inspectKind, index) + " · " + graphics.feet(line.distance), line.id)));
    inspectSelect.disabled = !options.length;
    inspectSelect.value = state.selectedId;
    updateLineDetail();
  }

  function selectedKeypoint(line) {
    if (!line || !["keylines", "graded"].includes(state.inspectKind)) return null;
    return state.plan.candidates.find(candidate => candidate.id === line.candidateId);
  }

  function updateLineDetail() {
    const line = inspectedLine();
    const kind = state.inspectKind;
    const action = byId("plan-line-action");
    const canDesign = state.site.dataset?.planningAllowed !== false;
    const keypoint = selectedKeypoint(line);
    const setGrade = !line && kind === "graded" && state.plan.keylines.length > 0 && !planSettings.grade && canDesign;
    action.hidden = !keypoint && !setGrade;
    action.textContent = keypoint ? "Trace from this keypoint" : setGrade ? "Set scenario grade" : "";
    if (!line) return;
    const values = [graphics.feet(line.distance)];
    if (kind === "graded") {
      const directions = line.legs.filter(leg => leg.distance > 0).length;
      values.push(graphics.signed(line.targetGrade, "% target"), directions === 2 ? "Two legs from the candidate" : "One leg from the candidate");
    }
    if (Number.isFinite(line.average)) values.push(graphics.signed(line.average, kind === "graded" ? "% mean outward grade" : "% mean grade", 2));
    if ((kind === "guides" || kind === "graded") && Number.isFinite(line.minGrade) && Number.isFinite(line.maxGrade)) {
      values.push(graphics.signed(line.minGrade, "%", 1) + " to " + graphics.signed(line.maxGrade, "%", 1) +
        (kind === "graded" ? " outward running grade" : " running grade"));
      if (kind === "guides" && line.minGrade < -.1 && line.maxGrade > .1) values.push("Grade reverses direction");
    }
    if (line.segments?.length > 1) values.push(line.segments.length + " sampled segments. Profile shows the longest.");
    if (kind === "keylines") {
      const point = state.plan.candidates.find(candidate => candidate.keylineId === line.id);
      if (Number.isFinite(point?.z)) values.push("Field-check at " + graphics.feet(point.z) + " elevation");
    }
    byId("plan-line-detail").textContent = values.join(" · ");
  }

  function showLineLayer(kind) {
    if (layers[kind]) return;
    layers[kind] = true;
    byId("layer-" + kind).checked = true;
    saveLayers();
  }

  function selectPlanLine(kind, id) {
    const changedKind = state.inspectKind !== kind;
    state.inspectKind = kind;
    state.selectedId = id;
    state.plotPoint = null;
    if (changedKind || !id) renderInventory();
    else {
      inspectSelect.value = id;
      byId("plan-line-detail").textContent = "";
      updateLineDetail();
    }
    if (id) showLineLayer(kind);
    refreshLayerControls();
    renderProfile();
    updateMap();
  }

  function recomputePlan(resetSelection = false) {
    state.plan = window.LandformPlanning.generate(landscape?.planningArea() ?? state.site.boundary, state.site.dataset, planSettings);
    state.overlays = lineOverlays();
    landscape?.setPlan(state.plan);
    if (resetSelection) {
      state.inspectKind = state.plan.keylines.length ? "keylines" : "transects";
      state.selectedId = "";
    }
    if (!inspectedLine()) state.selectedId = state.plan[state.inspectKind][0]?.id ?? "";
    if (state.mode === "plan") state.plotPoint = null;
    for (const kind of ["transects", "keylines", "guides"]) {
      byId("total-" + kind).textContent = state.plan[kind].length;
    }
    const { minElevation, maxElevation } = state.plan.summary;
    byId("plan-range").textContent = Number.isFinite(minElevation)
      ? U.digits(minElevation,"ft",0) + "–" + U.format(maxElevation,"ft",0) : "Elevation unavailable";
    const coverage = state.plan.summary?.coveragePercent;
    const spacing = state.plan.effectiveSpacing;
    const notes = [];
    if (Number.isFinite(coverage) && coverage < 99.5) notes.push(Math.round(coverage) + "% of sampled transect points have elevation. The grid breaks where elevation is missing.");
    if (Number.isFinite(spacing) && spacing > planSettings.spacing) notes.push("Transect spacing increased to " + graphics.feet(spacing) + " for this extent.");
    if (planSettings.grade && state.plan.graded.length < state.plan.keylines.length) {
      notes.push("Found a scenario at " + state.plan.graded.length + " of " + state.plan.keylines.length + " candidates at this grade.");
    }
    byId("plan-notes").textContent = notes.join(" ");
    byId("plan-notes").hidden = !notes.length;
    byId("plan-overview").textContent = state.site.dataset?.planningAllowed === false
      ? "Dashed lines scan the terrain. Manual traces and candidate keylines require finer bare-earth elevation."
      : state.plan.keylines.length ? "Dashed lines scan the study area. Candidate keylines and guides cluster around detected valley breaks."
      : "Dashed lines scan the study area. No valley breaks found at this bearing and spacing.";
    renderInventory();
    refreshLayerControls();
    renderProfile();
    updateMap();
  }

  function schedulePlan() {
    cancelAnimationFrame(planFrame);
    planFrame = requestAnimationFrame(() => recomputePlan());
  }

  function planBearingLabel() {
    const bearing = planSettings.bearing;
    const directions = ["N–S", "NE–SW", "E–W", "SE–NW", "N–S"];
    byId("bearing-value").textContent = bearing + "° · " + directions[Math.round(bearing / 45)];
  }

  function setMode(mode) {
    if (mode === "manual") showLineLayer("manual");
    state.mode = mode;
    state.plotPoint = null;
    byId("plan-panel").hidden = mode !== "plan" || Boolean(state.setup);
    byId("line-editor").hidden = mode !== "manual" || Boolean(state.setup);
    window.LandformAtlasShell?.showDock(state.setup ? "setup" : mode);
    if (mode === "manual") renderEditor();
    renderProfile();
    updateMap();
    refreshLayerControls();
  }

  function mapPointFromEvent(svg, event) {
    const matrix = svg.getScreenCTM();
    if (!matrix) return null;
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    return point.matrixTransform(matrix.inverse());
  }

  function studyBounds(points = state.site.boundary) {
    const xs = points.map(point => point[0]);
    const ys = points.map(point => point[1]);
    return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
  }

  function studyCenter(bounds) {
    return [(bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2];
  }

  function resetViewport(center) {
    state.center = center ? [...center] : studyCenter(studyBounds(state.setup?.boundary || state.site.boundary));
    state.zoom = 1;
    updateViewport();
  }

  function mapFrame(bounds = map.getBoundingClientRect(), restoring = false) {
    const ratio = bounds.width / bounds.height;
    const study = studyBounds(state.setup?.boundary || state.site.boundary);
    const fitWidth = Math.max(185, (study.right - study.left) * 1.18, (study.bottom - study.top) * 1.14 * ratio);
    const maxZoom = aerialDetail?.maxZoom(state.site.dataset, fitWidth, bounds, restoring) ?? 12;
    return {ratio, fitWidth, maxZoom, study};
  }

  function updateViewport() {
    const bounds = map.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const dataset = state.site.dataset;
    const {ratio, fitWidth, maxZoom, study} = mapFrame(bounds);
    const viewWidth = fitWidth / state.zoom;
    const viewHeight = viewWidth / ratio;
    const [centerX, centerY] = state.center;
    const [fitX, fitY] = state.setup?.place?.center ?? studyCenter(study);
    fitMap.setAttribute("aria-current", String(state.zoom === 1 && centerX === fitX && centerY === fitY));
    map.setAttribute("viewBox", [centerX - viewWidth / 2, centerY - viewHeight / 2, viewWidth, viewHeight].join(" "));
    const pixelsPerFoot = bounds.width / viewWidth;
    state.magnification = Math.max(.2, Math.min(dataset ? 6 : 2.35, .85 / pixelsPerFoot));
    map.style.setProperty("--map-label-mult", state.magnification);
    map.dataset.labelMult = state.magnification;
    // Choose a round distance in the display unit. Steps at most 2× apart
    // leave at least half the 158 px span for the labels at every zoom.
    const unitsPerFoot = U.factor("ft");
    const limit = 158 * unitsPerFoot / pixelsPerFoot;
    const exponent = Math.floor(Math.log10(limit));
    const magnitude = 10 ** exponent;
    const steps = limit < 100 ? [5, 2.5, 2] : [7.5, 5, 4, 3, 2];
    const step = steps.find(value => value * magnitude <= limit) ?? 1;
    const scaleFeet = step * magnitude / unitsPerFoot;
    byId("live-scale").style.width = (scaleFeet * pixelsPerFoot) + "px";
    byId("live-scale-label").textContent = U.format(scaleFeet, "ft", Math.max(0, 1 - exponent));
    byId("zoom-in").disabled = state.zoom >= maxZoom;
    byId("zoom-out").disabled = state.zoom <= .8;
    updateMap();
  }

  function drawProjectMarks() {
    window.LandformLandscape.plotRoom(map, state.setup ? [] : teamRoutes, state.magnification);
  }

  let previousStudyCredit;
  function updateMap() {
    const credit = landscape?.studyImageryCredit();
    if (previousStudyCredit !== credit) {
      previousStudyCredit = credit;
      refreshLayerControls();
    }
    const atlasMarkKey = [state.overlays, state.selectedId, state.magnification, state.setup,
      ...Object.keys(planColors).map(key => layers[key])];
    const previous = state.previousAtlasMarkKey;
    if (!previous || atlasMarkKey.some((part, index) => part !== previous[index])) {
      state.previousAtlasMarkKey = atlasMarkKey;
      graphics.planMarks(map, state.setup ? [] : state.overlays, layers, state.selectedId, state.magnification);
    }
    graphics.mapContents(map, {
      boundary: layers.boundary ? state.site.boundary : null,
      draft: state.setup?.boundary !== state.site.boundary ? state.setup?.boundary : null,
      draftPoints: state.areaPoints,
      trace: state.mode === "manual" && layers.manual && !state.setup ? state.trace : null,
      reference: state.mode === "manual" && layers.manual && !state.setup ? state.reference : null,
      grade: state.grade,
      cursor: state.tool ? state.keyboardCursor : null,
      showGap: layers.noData && !state.site.dataset,
      setup: Boolean(state.setup),
      magnification: state.magnification,
      dataset: state.site.dataset
    });
    aerialDetail?.update(state.site.dataset, state.view === "map" && surfaceFor("map") === "aerial", state.zoom);
    landscape?.map(map);
    graphics.mapFocus(map, landscape?.focus() ?? visibleProfilePoint());
    boundaryVertices?.render();
    if (teamRoutes.length) drawProjectMarks();
    projectWorkspace?.preview();
    updateTerrainView();
  }

  function setProfileCollapsed(collapsed) {
    state.profileCollapsed = collapsed;
    byId("profile-body").hidden = collapsed;
    byId("profile-toggle").setAttribute("aria-expanded", String(!collapsed));
    byId("profile-toggle").querySelector("span").textContent = collapsed ? "Expand" : "Collapse";
  }

  function setMapInstruction(message) {
    byId("map-instruction").textContent = message;
    byId("map-instruction").hidden = !message;
    if (message) announce(message);
  }

  function setTool(tool) {
    if (state.tool === "field" && tool !== "field") {state.tool = "";fieldWorkspace?.cancelDraw();}
    state.tool = tool;
    map.classList.toggle("drawing", Boolean(tool));
    byId("draw-button").setAttribute("aria-pressed", String(tool === "draw" || tool === "move"));
    state.keyboardCursor = null;
    destinationButton.setAttribute("aria-pressed", String(tool === "destination"));
    if (tool === "boundary") setMapInstruction("Select at least three corners, then finish the boundary.");
    else if (tool === "field") setMapInstruction(fieldWorkspace?.drawHint || (fieldWorkspace?.paint.enabled
      ? "Drag on covered ground to paint. Finish shares the stroke. Escape cancels."
      : "Select field points on the map or use the arrow keys and Enter."));
    else if (tool === "destination") setMapInstruction("Choose a destination inside the study area. Use the arrow keys and Enter to place it by keyboard.");
    else if (tool) setMapInstruction(tool === "move" ? "Choose a new starting point inside the study area." : "Choose a starting point inside the study area. Use the arrow keys and Enter to place it by keyboard.");
    else setMapInstruction("");
    byId("view-ar").disabled = Boolean(tool || state.setup || !landscape);
    byId("view-terrain").disabled = Boolean(tool || state.setup) || !terrainView?.supported;
    if (state.mode === "manual") renderEditor();
    updateMap();
  }

  function beginLine(move = false) {
    if (state.setup || state.site.dataset?.planningAllowed === false) return;
    if (state.tool === (move ? "move" : "draw")) {
      setTool("");
      return;
    }
    setView("map");
    setMode("manual");
    setTool(move ? "move" : "draw");
    map.focus();
  }

  function beginDestination() {
    if (!state.start || state.tool === "draw" || state.tool === "move") return;
    if (state.tool === "destination") {
      setTool("");
      return;
    }
    setView("map");
    setTool("destination");
    map.focus();
  }

  function computeLine() {
    state.plotPoint = null;
    const { boundary, dataset } = state.site;
    const options = { mode: state.direction, bearing: state.bearing, destination: state.destination };
    state.trace = state.start && dataset?.planningAllowed !== false ? terrain.trace(state.start, state.grade, options, boundary, dataset) : null;
    const feature = state.trace?.target;
    const reference = feature && (feature.kind === "ridge" || feature.kind === "valley")
      ? { ...options, mode: "destination", destination: feature } : options;
    state.reference = state.grade && state.trace?.distance ? terrain.trace(state.start, 0, reference, boundary, dataset) : null;
    renderEditor();
    renderProfile();
    updateMap();
  }

  function openSample() {
    U.useDefault(false);
    exitPreview();
    if (isBundled(state.site.dataset) && !state.site.privateProject) {
      const { site, start, grade, gradePreference, lineType, direction, bearing, destination } = state;
      farmSession = { site, start, grade, gradePreference, lineType, direction, bearing, destination };
    }
    state.loadId++;
    if (state.site.privateProject) farmSession = null;
    state.site = {...terrain.sample};
    state.isSample = true;
    state.setup = null;
    state.start = null;
    state.direction = "both";
    state.bearing = 90;
    state.destination = null;
    state.grade = 0;
    state.gradePreference = -.5;
    state.lineType = "level";
    state.areaPoints = [];
    setTool("");
    renderSite();
    resetViewport();
    setMode("plan");
    computeLine();
    recomputePlan(true);
    byId("plan-title").focus();
  }

  function openFarm() {
    if (!farmSite) return;
    U.useDefault(false);
    exitPreview();
    state.loadId++;
    Object.assign(state, farmSession ?? { site: {...farmSite}, start: null, grade: 0, gradePreference: -.5, lineType: "level", direction: "both", bearing: 90, destination: null });
    state.isSample = false;
    state.setup = null;
    state.areaPoints = [];
    state.tool = "";
    renderSite();
    setTool("");
    resetViewport();
    setMode("plan");
    computeLine();
    recomputePlan(true);
    byId("plan-title").focus();
  }

  function qualityRows(dataset, print = false) {
    if (dataset?.proposedGrade) return [
      ["Working surface", "Proposed grade over the original grid. Verify elevations in the field."],
      ...qualityRows(window.LandformLandscape.surveyDataset(dataset), print)
    ];
    if (!dataset) {
      return [
        ["Terrain source", "Bundled synthetic elevation model"],
        ["Demo grid spacing", U.format(3.125,"ft",3)],
        ["Vertical accuracy", "Unknown"],
        ["Pilot reference", "NOAA InPort 66487"]
      ];
    }
    if (dataset.live) {
      const source = dataset.source;
      const rows = [
        ["Terrain source", (source.name || "Published elevation model") + (print && source.credit ? " · " + source.credit : "")],
        ...(source.surveys?.length ? [["Survey projects at field center",source.surveys.join(" · ")]] : []),
        ["Source type", source.class === "bare-earth" ? "Bare-earth terrain" : source.class === "surface" ? "Surface model" : "Reconnaissance terrain"],
        ["Native terrain spacing", source.name?.includes("GLO-30 / GLO-90") ? "Mixed 30 / 90 m" : source.nativeSpacing ? "About " + source.nativeSpacing + " m" : "Unknown"],
        ["Delivered grid spacing", U.format(dataset.spacing,"ft",2)],
        ["Projected CRS", dataset.crs],
        ["Vertical datum", source.verticalDatum || "Source datum unconfirmed"],
        ["Vertical accuracy", source.accuracy || "Site-specific accuracy unknown"],
        ["Usable grid cells", window.LandformLandscape.overviewCoverage(dataset.dataPercent,100)]
      ];
      if (source.seamNote) rows.push(["Survey comparison",source.seamNote]);
      if (!print) rows.push(["Search limits", "Search may be incomplete. US project comparisons cover at most four adjacent rasters in one group. Other surveys may exist."]);

      if (!print && !visualOnlyAerial(dataset) && dataset.aerialAlternative) {
        const other = dataset.aerialAlternative;
        rows.push(["Newer aerial tile", other.date + " at " + other.spacing + " m. Local flight day unknown. The original overview uses the finer tile."]);
      }
      if (!print && dataset.aerial) rows.push(["Horizontal accuracy", "Unknown at this site. Pixel spacing describes detail only."]);
      if (!print && (dataset.dataPercent < 100 || source.seamNote)) rows.push(["Field check", "Walk both ends of crossings after rain. A gap or road surface can hide a culvert."]);
      if (source.fallbackNote) rows.push(["Survey availability",source.fallbackNote]);
      if (source.credit && !print) rows.push(["Elevation credit", source.credit]);
      if (source.date) rows.push([source.name === "swissALTI3D" ? "Tile editions" : "Elevation source dates", source.date]);
      if (visualOnlyAerial(dataset)) {
        const reason = dataset.aerialClipped ? "coverage changed" : "the coverage mask is unavailable";
        rows.push(["Original imagery", print ? "Omitted because " + reason + "." :
          "Visual reference only because " + reason + ". Omitted from analysis and saved copies. " + (dataset.aerialCredit || "")]);
      } else if (dataset.aerial) rows.push([dataset.aerialType, (dataset.aerialCredit || "Provider imagery") +
        (dataset.aerialDate ? (dataset.aerialType === "Aerial imagery" ?
          " · Tile date " + dataset.aerialDate + " · local day unknown" : " · " + dataset.aerialDate) : "") +
        (dataset.aerialNativeSpacing ? " · " + dataset.aerialNativeSpacing + " m at source" : "")]);
      if (!visualOnlyAerial(dataset) && dataset.aerial && dataset.imageryContributions?.length) {
        const { overviewCoverage } = window.LandformLandscape;
        const shares = dataset.imageryContributions.map(({date, percent}) => date + " · " + overviewCoverage(percent, 100));
        rows.push(["Clear overview coverage", overviewCoverage(dataset.imageryCoverage)],
          ["Overview pixels by acquisition", shares.join(" / ")]);
      }
      return rows;
    }
    if (dataset.localImport) return [
      ["Terrain source", dataset.name],
      ["Grid spacing", U.format(dataset.spacing,"ft",2)],
      ["Projected CRS", dataset.crs || "Not supplied"],
      ["Vertical datum", dataset.verticalDatum || "Not supplied"],
      ["Usable grid cells", window.LandformLandscape.overviewCoverage(dataset.dataPercent,100)],
      ["Vertical accuracy", "Site-specific accuracy unknown"]
    ];
    const rows = [
      ["Terrain source", "NC Emergency Management LiDAR DEM"],
      ["Acquisition", "2016–17 · NOAA InPort 66487"],
      ["Grid spacing", U.format(dataset.spacing,"ft",3)],
      ["Vertical datum", "NAVD88 · US survey feet"],
      ["Vertical accuracy", "Site-specific accuracy unknown"]
    ];
    if (!print) rows.push(
      ["Source grid", "3.125 US survey ft · EPSG:6543 · NAVD88 (GEOID12B)"],
      ["Search limits", "Packaged DEM from six tiles. No search for newer surveys. The exact flight day is unknown."],
      ["Source LiDAR test", "0.47 ft at 95% in unvegetated areas (project-wide)"],
      ["Aerial imagery", "NC OneMap · 2026 · 0.5 ft native samples · exposure day unverified"],
      ["Field check", "The photo is newer than the survey. Verify road crossings and outlets after rain."]
    );
    else {
      if (surfaceFor(state.view, true) === "aerial" && dataset.aerial) {
        rows[0][1] += " · " + rows[1][1];
        rows.splice(1, 1);
        rows.push(["Aerial imagery", dataset.aerialCredit || "NC OneMap · NC CGIA and NC 911 Board"]);
      }
      if (layers.parcels) rows.push(["Parcel outlines", "MapForsyth tax GIS"]);
    }
    return rows;
  }

  function renderDefinitionList(target, rows) {
    target.replaceChildren(...rows.map(([label, value]) => {
      const item = document.createElement("div");
      const term = document.createElement("dt");
      const definition = document.createElement("dd");
      term.textContent = label;
      definition.textContent = value;
      item.append(term, definition);
      return item;
    }));
  }

  function renderSite(fieldDraft) {
    if (currentStudy !== state.site) {
      if ((currentStudy.privateProject && !state.site.privateProject) || currentStudy.dataset !== state.site.dataset ||
          (!currentStudy.dataset && currentStudy.name !== state.site.name)) {
        projectWorkspace?.siteChanged();
        teamCursor = undefined;
      }
      currentStudy = state.site;
    }
    const dataset = state.site.dataset;
    const overviewOnly = dataset?.planningAllowed === false;
    const displayedDataset = displayedSite.dataset;
    // Different private projects can share the packaged survey or the
    // simulation. Retire the previous frame and its pickers even in Map.
    const projectChanged = displayedSite !== state.site && (displayedSite.privateProject || state.site.privateProject);
    displayedSite = state.site;
    if (dataset !== displayedDataset) {
      // A reference can be printed over a packaged study with no live aerial task.
      if (byId("sheet-map").querySelector("[data-field-surface]")) clearPrintImages();
      pendingTerrain?.abort();
      if (imageryTask && imageryTask.dataset !== dataset) stopImagery();
      imageryPoint = null;
      if (displayedDataset?.live && displayedDataset.aerial?.startsWith("blob:") &&
          displayedDataset.aerial !== dataset?.aerial) URL.revokeObjectURL(displayedDataset.aerial);
      graphics.mountMap(map, dataset);
      state.previousAtlasMarkKey = null;
    }
    if (dataset !== displayedDataset || projectChanged) terrainView?.reset(true);
    fieldWorkspace?.setSite(state.site, fieldDraft);
    landscape?.setSite(state.site);
    if (imageryTask?.dataset === dataset && imageryTask) {
      if (state.site.privateProject) stopImagery();
      else if (imageryTask.session) imageryTask.session.setSite(state.site);
      else imageryTask.context.site = state.site;
    }
    byId("atlas-units").value = U.isMetric() ? "metric" : "imperial";
    for (const id of ["plan-interval", "plan-spacing", "plan-guide-spacing"]) {
      for (const option of byId(id).options) option.textContent = U.format(Number(option.value),"ft",2);
    }
    const intervals = byId("plan-interval");
    const bundledLidar = isBundled(dataset);
    for (const option of intervals.options) option.disabled = Number(option.value) < (bundledLidar ? 1 : dataset?.minimumInterval ?? 5);
    if (intervals.selectedOptions[0]?.disabled) intervals.value = Array.from(intervals.options).find(option => !option.disabled)?.value ?? "80";
    state.interval = Number(intervals.value);
    refreshLayerControls();
    byId("site-type").textContent = dataset?.proposedGrade ? "Proposed grade"
      : overviewOnly ? "Terrain overview" : dataset?.live ? "Bare-earth study area"
      : bundledLidar ? "LiDAR study area" : dataset ? "Imported study area" : "Simulated study area";
    byId("site-title").textContent = state.site.name;
    byId("location-name").textContent = state.site.location;
    byId("area-label").textContent = U.format(terrain.acreage(state.site.boundary),"acres",1) + " study area";
    byId("farm-button").hidden = !farmSite || bundledLidar;
    byId("line-editor").hidden = Boolean(state.setup) || state.mode !== "manual";
    byId("plan-panel").hidden = Boolean(state.setup) || state.mode !== "plan";
    setup.hidden = !state.setup;
    byId("gap-example").hidden = !state.isSample || Boolean(state.setup);
    byId("grade-note").textContent = overviewOnly
      ? "Scan bearing and spacing remain available. Manual traces, candidate keylines, guides and graded scenarios require bare-earth elevation with source and working grid spacing of 3 m or finer."
      : "A scenario grade from −3% to 3% traces outward from each candidate. Zero shows the level keyline alone.";
    byId("draw-button").disabled = Boolean(state.setup) || overviewOnly;
    byId("draw-button").title = overviewOnly ? "Manual tracing requires a bare-earth elevation grid of 3 m or finer." : "";
    for (const id of ["plan-guide-spacing", "plan-guide-count", "plan-grade", "plan-limit"]) byId(id).disabled = overviewOnly;
    byId("map-progress").hidden = !state.setup?.loading;
    byId("view-ar").disabled = Boolean(state.setup || state.tool || !landscape);
    byId("view-terrain").disabled = Boolean(state.setup || state.tool) || !terrainView?.supported;
    byId("view-terrain").title = !terrainView?.supported ? "3D requires WebGL. The map and line profiles are available." : "";
    byId("parcel-control").hidden = !bundledLidar;
    byId("parcel-source-link").hidden = !bundledLidar;
    const sourceLink = byId("noaa-source-link");
    sourceLink.hidden = Boolean(dataset?.localImport || (dataset?.live && !dataset.source.link));
    sourceLink.href = dataset?.live && dataset.source.link ? dataset.source.link : "https://www.fisheries.noaa.gov/inport/item/66487";
    sourceLink.textContent = dataset?.live ? "Elevation provider" : "NOAA elevation metadata";
    byId("address-parcel").hidden = !bundledLidar;
    renderTerrainInfo(dataset);
  }

  function activeMapCenter() {
    return state.view === "terrain" ? terrainView?.groundCenter?.() : [...state.center];
  }

  let imageryPoint;
  const imageryPanel = window.LandformLandscape?.mountImageryPanel?.({
    center() {
      const point = activeMapCenter();
      imageryPoint = point ? { x: point[0], y: point[1] } : null;
      imageryReadout(point ? undefined : "3D camera unavailable. Return to Map or try again.");
    },
    openInfo() {
      showLayers(false);
      byId("atlas-info-tab").click();
      byId("source-details").open = true;
    }
  });
  function imageryReadout(text) {
    const session = imagery();
    const visible = surfaceFor(state.view) === "aerial";
    if (imageryPoint && session && !session.context.denied) {
      const {x,y} = imageryPoint;
      const detail = visible && (state.view === "terrain"
        ? terrainView?.sampleImagery?.(x,y) : aerialDetail?.sample?.(x,y));
      text = detail || session.probe(x,y);
    }
    const zoom = visible ? imageContributors() : undefined;
    imageryPanel?.update(session, visible, text, zoom ? displayedImagery()?.legend : undefined, zoom);
  }

  function paintImagery(dataset) {
    const preview = imageView();
    aerialDetail?.refresh?.(dataset);
    // An ordinary photo choice keeps the mesh. A closed or refused study
    // must also release any previously installed display-only elevations.
    terrainView?.refreshImagery?.(!imageryTask || !!imageryTask.context.denied);
    graphics.addAerial(map, dataset, preview ? preview.url : dataset.aerial, preview?.frame);
    if (state.view === "map") byId("zoom-in").disabled = state.zoom >= mapFrame().maxZoom;
    refreshLayerControls();
    drawLegend();
  }

  function renderTerrainInfo(dataset) {
    imageryReadout();
    const bundledLidar = isBundled(dataset);
    byId("terrain-context").textContent = bundledLidar
      ? "The initial planning area covers " + U.format(74.8,"acres",1) + " and surrounds an address parcel of " + U.format(.49,"acres",2) + ". Change study area to switch to the county tax outline."
      : dataset?.live ? dataset.aerial ? "The imagery and terrain share this local property grid. Elevation gaps stay visible."
        : (imageryStatus.get(dataset) ?? "No usable overhead imagery was available.") + " Hillshade is available."
      : dataset ? "The map uses the imported grid in a local coordinate frame."
      : "The sample uses simulated terrain and includes a data gap.";
    const quality = qualityRows(dataset);
    quality.push(["Contour sampling", U.format(terrain.contourData(dataset, state.interval).spacing,"ft",2)]);
    renderDefinitionList(byId("terrain-quality"), quality);

  }

  function formatPosition(point) {
    return graphics.feet(point.outwardDistance ?? point.distance) + " from start";
  }

  function eventExplanation(event) {
    const position = formatPosition(event.point);
    if (event.reason === "gap") return position + ". Elevation data is missing beyond this point.";
    if (event.reason === "limit") return position + ". The trace reached the maximum search length.";
    if (event.reason === "resolution") return position + ". The tracer could not find the next point at the chosen grade on this grid.";
    return position + ". Check elevations here and at the start.";
  }

  function traceOutcome(trace) {
    if (!trace || trace.stop === "waiting") return "";
    if (trace.stop === "no-feature") return "No estimated " + state.direction + " was found along a trace at this grade.";
    if (trace.stop === "feature") return "Reached an estimated " + trace.target.kind + ". Verify it in the field.";
    if (trace.stop === "destination") return "The trace reached the destination within the DEM sampling tolerance.";
    if (Number.isFinite(trace.targetDistance)) return "The trace came within " + graphics.feet(trace.targetDistance) + " of the destination.";
    const stops = [...new Set(trace.legs.map(leg => leg.stop))];
    const labels = {
      boundary: "Reached the study boundary.",
      closed: "Returned to the start on a closed contour.",
      gap: "Stopped at a gap in elevation data.",
      resolution: "Could not resolve the next segment on this grid.",
      limit: "Reached the maximum search length."
    };
    if (trace.legs.length < 2 || stops.length === 1) return labels[stops[0]] ?? "";
    return trace.legs.map((leg, index) => "Leg " + (index + 1) + " · " + (labels[leg.stop] ?? "")).join(" ");
  }

  function measurements() {
    const trace = state.trace;
    const legs = trace?.legs ?? [];
    const change = legs.length > 1
      ? legs.map(leg => leg.distance ? graphics.signed(leg.change, " ft") : "—").join(" / ")
      : graphics.signed(trace?.change ?? 0, " ft");
    const changeLabel = legs.length > 1 ? "Change by leg" : "Elevation change";
    byId("metric-change-label").textContent = changeLabel;
    const averageLabel = legs.length > 1 ? "Mean outward grade" : "Average grade";
    byId("metric-average-label").textContent = averageLabel;
    return [
      ["Length", trace?.distance ? graphics.feet(trace.distance) : "—", "metric-length"],
      [changeLabel, trace?.distance ? change : "—", "metric-change"],
      ["Target grade", graphics.signed(state.grade, "%"), "metric-target"],
      [averageLabel, trace?.distance ? graphics.signed(trace.average, "%", 2) : "—", "metric-average"]
    ];
  }

  function renderEditor() {
    const trace = state.trace;
    const placingStart = state.tool === "draw" || state.tool === "move";
    const level = state.lineType === "level";
    byId("editor-empty").hidden = Boolean(state.start);
    byId("empty-draw").hidden = placingStart;
    byId("line-results").hidden = !trace;
    byId("editor-description").textContent = placingStart ? "Choose the starting point on the map. You can change the line type, grade, and direction here."
      : state.start ? "Adjust the line from its fixed starting point." : "Set the line type and direction before or after placing the start.";
    for (const input of lineTypeInputs) input.checked = input.value === state.lineType;
    directionSelect.value = state.direction;
    byId("trace-bearing-row").hidden = state.direction !== "bearing";
    if (document.activeElement !== traceBearing) traceBearing.value = state.bearing;
    destinationButton.hidden = state.direction !== "destination" || !state.start || placingStart;
    destinationButton.disabled = !state.start || placingStart;
    destinationButton.querySelector("span").textContent = state.tool === "destination" ? "Cancel destination placement"
      : state.destination ? "Move destination" : "Choose destination on map";
    byId("trace-direction-help").textContent = state.direction === "destination" && destinationButton.disabled
      ? "Place the start, then the destination on the map." : directionsHelp[state.direction];
    const outcome = traceOutcome(trace);
    byId("trace-outcome").textContent = outcome;
    byId("trace-outcome").hidden = !outcome;
    byId("fixed-grade").hidden = !level;
    byId("adjustable-grade").hidden = level;
    gradeRange.disabled = level;
    gradeNumber.disabled = level;
    gradeRange.value = state.grade;
    if (document.activeElement !== gradeNumber) gradeNumber.value = state.grade.toFixed(1);
    const sideText = state.direction === "both" ? " on each leg away from the start" : " away from the start";
    byId("grade-help").textContent = level ? "A level line follows a contour of equal elevation."
      : state.grade < 0 ? "Falls " + Math.abs(state.grade).toFixed(1) + " " + U.symbol("ft") + " per 100 " + U.symbol("ft") + sideText + "."
      : state.grade > 0 ? "Rises " + state.grade.toFixed(1) + " " + U.symbol("ft") + " per 100 " + U.symbol("ft") + sideText + "."
      : "A 0% target follows a level contour.";
    for (const [, value, id] of measurements()) byId(id).textContent = value;
    const event = trace?.events.find(candidate => candidate.type === "stop") ?? trace?.events.find(candidate => candidate.type === "uphill") ?? trace?.events[0];
    byId("field-check").hidden = !event;
    byId("try-grade").hidden = !trace || !["gap", "resolution", "no-feature", "closest"].includes(trace.stop);
    if (event) {
      byId("check-title").textContent = event.label;
      byId("check-summary").textContent = eventExplanation(event);
      byId("show-check").onclick = () => inspect(event.point.distance, true);
    }
  }

  function renderProfile() {
    const trace = activeProfile();
    const available = Boolean(trace?.distance);
    byId("profile-subtitle").textContent = state.mode === "manual" ? "Sampled ground along the manual line" :
      trace ? lineName(trace, state.inspectKind, state.plan[state.inspectKind].indexOf(trace)) +
        (trace.kind === "graded" ? " · sampled ground and outward target grade" : " · estimated ground elevation")
      : "Inspect any candidate, guide, or scan transect";
    byId("profile-empty").hidden = available;
    byId("profile-plot").hidden = !available;
    byId("profile-empty").textContent = trace
      ? (trace.stop === "waiting" ? "Choose a destination to see the elevation profile." :
        "No line profile is available for the current direction and grade.")
      : (state.mode === "manual" ? "Draw a line to see its elevation profile." : "Select a line in the property plan to see its profile.");
    if (!available) return;
    graphics.plot(profile, trace, mobile.matches);
    scrubber.max = trace.distance || 1;
    scrubber.step = Math.max(1, trace.distance / 120);
    scrubber.value = state.plotPoint?.distance ?? trace.start?.distance ?? 0;
    scrubber.disabled = !trace.distance;
    byId("profile-reading").textContent = state.plotPoint ? readingAt(state.plotPoint) : "Move along the profile to find the same point on the map.";
    byId("profile-events").replaceChildren(...(trace.events ?? []).map(event => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "event-button";
      button.innerHTML = '<svg class="od-icon" aria-hidden="true"><use href="#i-target"/></svg>';
      const label = document.createElement("span");
      label.textContent = event.label + " · " + graphics.feet(event.point.outwardDistance ?? event.point.distance);
      button.append(label);
      button.addEventListener("click", () => inspect(event.point.distance, true));
      return button;
    }));
    graphics.profileFocus(profile, state.plotPoint);
  }

  function readingAt(point) {
    if (Number.isFinite(point.targetZ)) {
      return graphics.feet(point.outwardDistance) + " from candidate · Ground " + U.format(point.z,"ft",2) + " · Target " + U.format(point.targetZ,"ft",2);
    }
    return formatPosition(point) + " · " + U.format(point.z,"ft",1) + " elevation";
  }

  function inspect(distance, locate = false) {
    const points = activeProfile()?.points;
    if (!points?.length) return;
    if (locate) {
      showLineLayer(state.mode === "manual" ? "manual" : state.inspectKind);
      setView("map");
    }
    const point = points.reduce((closest, candidate) => Math.abs(candidate.distance - distance) < Math.abs(closest.distance - distance) ? candidate : closest, points[0]);
    state.plotPoint = point;
    scrubber.value = Math.max(0, Math.min(safeMax(), distance));
    scrubber.setAttribute("aria-valuetext", readingAt(point));
    byId("profile-reading").textContent = readingAt(point);
    graphics.profileFocus(profile, point);
    graphics.mapFocus(map, visibleProfilePoint());
    updateTerrainView();
    if (locate) {
      const view = map.viewBox.baseVal;
      if (point.x < view.x || point.x > view.x + view.width || point.y < view.y || point.y > view.y + view.height) {
        state.center = [point.x, point.y];
        updateViewport();
      }
      announce(readingAt(point) + " is highlighted on the map.");
    }
  }

  function safeMax() {
    return activeProfile()?.distance || 1;
  }

  function applyGrade(value) {
    if (state.lineType !== "graded" || !Number.isFinite(value)) return;
    const grade = Math.round(terrain.clamp(value, -3, 3) * 10) / 10;
    if (grade === state.grade) return;
    state.grade = grade;
    state.gradePreference = grade;
    computeLine();
  }

  function setLineType(type) {
    state.lineType = type;
    state.grade = type === "level" ? 0 : state.gradePreference;
    computeLine();
  }

  function choosePoint(point) {
    if (state.tool === "field") {fieldWorkspace.addPoint([point.x,point.y]);return;}
    const dataset = state.site.dataset;
    const x = terrain.clamp(point.x, 0, dataset?.width ?? terrain.width);
    const y = terrain.clamp(point.y, 0, dataset?.height ?? terrain.height);
    if (state.tool === "boundary") {
      if (state.areaPoints.length >= 120) {
        setSetupStatus("The outline supports up to 120 corners. Finish or undo a corner.");
        return;
      }
      if (x !== point.x || y !== point.y) {
        setSetupStatus("Choose a corner within the available terrain.");
        return;
      }
      if (state.areaPoints.some(([px, py]) => Math.hypot(px - x, py - y) < .5)) {
        setSetupStatus("That corner is already on the outline.");
        return;
      }
      setSetupStatus("");
      state.areaPoints.push([x, y]);
      byId("boundary-description").textContent = state.areaPoints.length + (state.areaPoints.length === 1 ? " corner" : " corners") + " placed.";
      byId("finish-area").disabled = state.areaPoints.length < 3;
      updateMap();
      announce(byId("boundary-description").textContent);
      return;
    }
    if (!state.tool) return;
    if (!terrain.inside(x, y, state.site.boundary)) {
      setMapInstruction("That point is outside the study area. Choose a point inside the dashed boundary.");
      return;
    }
    if (terrain.inGap(x, y, dataset)) {
      setMapInstruction(dataset ? "Elevation is unavailable at that point. Choose another location." : "That point is in a data gap. Choose a point outside the hatched area.");
      return;
    }
    if (state.tool === "destination") {
      if (Math.hypot(state.start.x - x, state.start.y - y) < 2) {
        setMapInstruction("Choose a destination at least " + U.format(2,"ft",2) + " from the starting point.");
        return;
      }
      state.destination = { x, y };
      setTool("");
      computeLine();
      announce(byId("trace-outcome").textContent);
      destinationButton.focus({ preventScroll: true });
      return;
    }
    const moving = state.tool === "move";
    state.start = { x, y };
    if (!moving || state.destination && Math.hypot(state.destination.x - x, state.destination.y - y) < 2) state.destination = null;
    const needsDestination = state.direction === "destination" && !state.destination;
    setTool(needsDestination ? "destination" : "");
    computeLine();
    setProfileCollapsed(false);
    if (needsDestination) map.focus({preventScroll:true});
    announce(needsDestination ? "Starting point set. Choose a destination."
      : moving ? "Starting point moved." : "Starting point set. " + byId("trace-outcome").textContent);
  }

  function refreshSurfaceLabel() {
    const dataset = state.site.dataset;
    const in3D = state.view === "terrain";
    if (in3D) byId("zoom-in").disabled = canvas.dataset.lodZoomAtLimit === "true";
    const activeSurface = surfaceFor(state.view);
    const aerial = activeSurface === "aerial";
    const aerialStatus = in3D ? canvas.dataset.aerialStatus : "ready";
    const baseLabel = dataset?.live ? (dataset.planningAllowed ? "Bare-earth terrain" : "Terrain overview")
      : dataset?.localImport ? "Imported elevation" : dataset ? "LiDAR terrain" : "Simulated terrain";
    let label = activeSurface === "none" ? (in3D ? "Plain 3D surface" : "No base map") : baseLabel;
    if (aerial) {
      if (aerialStatus === "ready") label = dataset?.live ? dataset.aerialType + " · " + baseLabel
        : dataset ? "Aerial imagery · LiDAR terrain" : "Aerial context · Simulated terrain";
      else if (aerialStatus === "unavailable") label = "Aerial imagery unavailable";
      else label = "Loading aerial imagery…";
    }
    const pitch = (in3D ? canvas : map).dataset.imagePitch;
    if (aerial && aerialStatus === "ready" && pitch) {
      const kind = dataset?.aerialType === "Satellite imagery" ? "Satellite" : "Aerial";
      if (pitch === "mixed") label = kind + " · Mixed detail";
      else if (Number(pitch) > 0) label = kind + " · " + U.format(Number(pitch), "ft", 2) + "/px grid";
    }
    const preview = displayedImagery();
    if (aerial && preview) {
      label = preview.label;
      if (pitch === "mixed") label += " · Mixed detail";
      else if (Number(pitch) > 0) label += " · " + U.format(Number(pitch), "ft", 2) + "/px grid";
    }
    const studyCredit = landscape?.studyImageryCredit();
    if (studyCredit !== undefined) label = studyCredit ? "Study imagery" : "Study imagery hidden";
    const mode = byId("map-mode-label");
    if (dataset?.proposedGrade) label = "Proposed grade" + (aerial || studyCredit ? " · Aerial imagery" : "");
    if (aerial && !preview && studyCredit === undefined && visualOnlyAerial(dataset)) label += " · Visual reference only";
    if (pendingImagery && pendingImagery.dataset === dataset) label += " · Imagery loading";
    if (in3D && dataset) {
      const ground = canvas.dataset.lodGroundStatus;
      if (ground === "refined") label += " · Terrain preview only";
      else if (ground === "loading") label += " · Loading terrain detail";
      else if (ground === "unavailable") label += " · Study grid, detail unavailable";
    }
    if (mode.textContent !== label) mode.textContent = label;
    const credit = studyCredit ?? preview?.credit ?? dataset?.aerialCredit ?? terrain.aerialCredit;
    const attribution = byId("map-credit");
    if (attribution.baseCredit !== credit) {
      attribution.baseCredit = credit;
      attribution.textContent = credit;
      if ((preview || studyCredit) && credit) {
        window.LandformLandscape.appendImageryAttribution(attribution, credit);
      }
    }
    attribution.hidden = !credit || (studyCredit === undefined && (!aerial || aerialStatus !== "ready"));
    // 3D also reports camera motion. Redraw an open legend only when the
    // installed detail actually changes, including when it disappears.
    const contributors = aerial ? imageContributors() : undefined;
    const terrainSignature = in3D ? canvas.dataset.lodMeshSpacing + "/" + canvas.dataset.lodGroundStatus : "";
    if (legendContributors !== contributors || lastTerrainKey !== terrainSignature) {
      lastTerrainKey = terrainSignature;
      legendContributors = contributors;
      drawLegend();
    }
    imageryReadout();
  }

  function refreshLayerControls() {
    const dataset = state.site.dataset;
    graphics.mapContours(map, dataset, state.interval);
    graphics.mapLayers(map, mapLayersFor("map"));
    const activeSurface = surfaceFor(state.view);
    const paused = fieldWorkspace?.field.setImageryPreview(Boolean(imageView() || landscape?.showingStudyImagery()),
      visualOnlyAerial(dataset) && activeSurface === "aerial");
    if (paused) {
      if (!preview.hidden) openPrint();
      else if (byId("sheet-map").querySelector("[data-field-surface]")) clearPrintImages();
    }
    fieldWorkspace?.field.applyMap(map);
    const aerialAvailable = hasAerial();
    const surface = byId("terrain-surface");
    surface.querySelector('[value="aerial"]').disabled = !aerialAvailable;
    surface.value = surfaceFor("terrain");
    const aerialControl = byId("layer-aerial");
    aerialControl.disabled = !aerialAvailable;
    aerialControl.checked = activeSurface === "aerial";
    const hillshadeControl = byId("layer-hillshade");
    hillshadeControl.checked = activeSurface === "relief";
    byId("manual-layer-control").hidden = state.mode !== "manual";
    refreshSurfaceLabel();
    const hasGaps = !dataset || Boolean(map.querySelector('[data-layer="noData"]'));
    byId("gap-layer-control").hidden = state.view === "terrain" || !hasGaps;
    updateTerrainView();
  }

  function openSetup() {
    exitPreview();
    if (state.setup) {
      window.LandformAtlasShell?.showDock("setup");
      byId("setup-title").focus({preventScroll:true});
      return;
    }
    setView("map");
    state.setup = { place: null, boundary: state.site.boundary, loading: false };
    state.areaPoints = [];
    const search = byId("place-search");
    const customGrid = Boolean(state.site.dataset?.localImport || state.site.dataset?.live);
    search.closest(".search-field").hidden = customGrid;
    search.labels[0].hidden = customGrid;
    byId("place-results").hidden = customGrid;
    search.value = "";
    byId("place-search").placeholder = state.site.dataset ? "Search the imported address" : "Search the pilot places";
    byId("place-description").textContent = state.site.dataset ? "Outline the part of the imported terrain you want to study." : "Choose a location to center the demo map.";
    setTool("");
    renderSite();
    renderPlaceResults();
    renderBoundary();
    setSetupStatus("");
    window.LandformAtlasShell?.showDock("setup");
    byId("setup-title").focus({preventScroll:true});
  }

  function matchingPlaces() {
    const words = byId("place-search").value.toLowerCase().trim().split(/[\s,]+/).filter(Boolean);
    const places = isBundled(state.site.dataset) ? [farmPlace] : state.site.dataset ? [] : terrain.places;
    return places.filter(place => words.every(word => [place.name, place.county, place.terms].join(" ").toLowerCase().includes(word)));
  }

  function renderPlaceResults() {
    const matches = matchingPlaces();
    if (!matches.length) {
      const message = document.createElement("p");
      message.className = "small muted";
      message.textContent = state.site.dataset ? "The loaded terrain is for 3805 Transou Rd." : "No bundled match. Try Lewisville, Clemmons, or Yadkinville.";
      byId("place-results").replaceChildren(message);
      return;
    }
    byId("place-results").replaceChildren(...matches.map(place => {
      const button = document.createElement("button");
      const name = document.createElement("strong");
      const county = document.createElement("small");
      button.className = "place-result";
      button.type = "button";
      button.dataset.place = place.id;
      button.setAttribute("aria-pressed", String(state.setup?.place?.id === place.id));
      name.textContent = place.name;
      county.textContent = place.county;
      button.append(name, county);
      button.addEventListener("click", () => choosePlace(place, true));
      return button;
    }));
  }

  function choosePlace(place, focusResult) {
    if (!state.setup) return;
    state.loadId++;
    state.setup.loading = false;
    state.setup.place = place;
    state.setup.boundary = place.boundary;
    state.areaPoints = [];
    setTool("");
    resetViewport(place.center);
    setSetupStatus("");
    renderSite();
    renderPlaceResults();
    renderBoundary();
    byId("place-description").textContent = place.name + " selected. Review or redraw the study area.";
    if (focusResult) byId("place-results").querySelector('[data-place="' + place.id + '"]')?.focus();
  }

  function renderBoundary() {
    const editing = state.tool === "boundary";
    byId("import-field-outline").hidden = editing || !window.LandformIO.transform(state.site);
    byId("field-outline-choice-row").hidden = editing || (state.setup?.importedFields?.length ?? 0) < 2;
    byId("edit-area").hidden = editing;
    byId("adjust-area").hidden=editing || !state.setup?.boundary?.length;
    byId("edit-area").textContent = state.setup?.boundary !== state.site.boundary ? "Redraw boundary" : "Draw boundary";
    byId("finish-area").hidden = !editing;
    byId("undo-vertex").hidden = !editing;
    byId("cancel-area").hidden = !editing;
    byId("finish-area").disabled = state.areaPoints.length < 3;
    byId("load-terrain").disabled = editing || Boolean(state.setup?.loading);
    const draft = state.setup?.boundary;
    if (!editing && draft?.length) byId("boundary-description").textContent = U.format(terrain.acreage(draft),"acres",1) + " outlined. Edit its corners or draw a new boundary.";
  }

  function setSetupStatus(message) {
    byId("setup-status").textContent = message;
    byId("setup-status").hidden = !message;
  }

  function finishBoundary() {
    if (state.areaPoints.length < 3) return;
    const valid = terrain.simplePolygon(state.areaPoints, 1e-6) && terrain.acreage(state.areaPoints) >= .03;
    if (!valid) {
      setSetupStatus("Draw a larger outline with edges that do not cross. Undo the last corner to continue.");
      return;
    }
    state.setup.boundary = state.areaPoints.slice();
    state.areaPoints = [];
    const movedIntoPilot = state.setup.place?.outside && state.setup.boundary.every(([x, y]) => terrain.inside(x, y, terrain.pilotBoundary));
    if (movedIntoPilot) {
      state.setup.place = null;
      byId("place-description").textContent = "Your new outline is inside the Forsyth County pilot.";
      renderPlaceResults();
    }
    setTool("");
    setSetupStatus("");
    renderBoundary();
    byId("edit-area").focus();
  }

  function cancelBoundary() {
    state.areaPoints = [];
    setTool("");
    setSetupStatus("");
    renderBoundary();
    byId("edit-area").focus();
  }

  function leaveSetup() {
    state.loadId++;
    state.setup = null;
    state.areaPoints = [];
    setTool("");
    renderSite();
    resetViewport();
    byId("draw-button").focus();
  }

  function loadTerrain() {
    const current = state.setup;
    if (!current || current.loading || state.tool === "boundary") return;
    if (state.site.dataset?.proposedGrade && current.boundary !== state.site.boundary) {
      setSetupStatus("This grade uses the current outline. Clear the grade in Edit before replacing the boundary.");
      return;
    }
    const request = ++state.loadId;
    current.loading = true;
    setSetupStatus("");
    renderSite();
    renderBoundary();
    window.setTimeout(() => {
      if (request !== state.loadId) return;
      current.loading = false;
      renderSite();
      renderBoundary();
      const dataset = state.site.dataset;
      const coverage = dataset?.coverage ?? terrain.pilotBoundary;
      const outside = current.place?.outside || current.boundary.some(([x, y]) => dataset
        ? x < 0 || x > dataset.width || y < 0 || y > dataset.height : !terrain.inside(x, y, coverage));
      if (outside) {
        const preserved = state.trace ? " Your selected line and " + graphics.signed(state.grade, "%") + " target are still on the map." : "";
        const message = dataset ? "Part of this outline falls outside the imported elevation grid. Redraw it within the loaded map."
          : "This area is outside pilot coverage. Choose a Forsyth County place or redraw inside the pilot boundary.";
        setSetupStatus(message + preserved);
        byId("edit-area").focus();
        return;
      }
      const parcelBoundary = current.boundary === dataset?.addressParcel?.[0];
      const customGrid = dataset?.localImport || dataset?.live;
      const name = customGrid ? state.site.name : dataset
        ? farmSite.name : current.place ? current.place.name + " study area" : "My study area";
      const location = customGrid ? state.site.location : dataset ? farmSite.location : "Forsyth County, North Carolina";
      state.site = { ...state.site, name, location, boundary: parcelBoundary ? current.boundary.slice(0, -1) : current.boundary, dataset };
      if (state.start && !terrain.inside(state.start.x, state.start.y, state.site.boundary)) state.start = null;
      if (state.destination && !terrain.inside(state.destination.x, state.destination.y, state.site.boundary)) state.destination = null;
      state.isSample = false;
      state.setup = null;
      setTool("");
      renderSite();
      resetViewport();
      setMode("plan");
      computeLine();
      recomputePlan(true);
      byId("plan-title").focus();
      announce("Property plan updated for " + name + ".");
    }, 30);
  }

  function exitPreview() {
    if (preview.hidden) return;
    preview.hidden = true;
    workspace.hidden = false;
    updateViewport();
  }

  function openPrint() {
    if (preview.hidden) state.printReturn = document.activeElement;
    const dataset = state.site.dataset;
    const sheetMap = byId("sheet-map");
    const { left, right, top, bottom } = studyBounds();
    const width = Math.max((right - left) * 1.19, (bottom - top) * 1.19 * 1.92);
    const height = width / 1.92;
    const x = (left + right - width) / 2;
    const y = (top + bottom - height) / 2;
    const scale = [1000, 500, 250, 100, 50, 25, 10, 5].find(value => value <= width / 4) ?? 5;
    const trace = activeProfile();
    sheetMap.setAttribute("viewBox", [x, y, width, height].join(" "));
    graphics.mountMap(sheetMap, dataset);
    if (visualOnlyAerial(dataset)) sheetMap.querySelector('[data-layer="aerial"]')?.remove();
    graphics.mapContours(sheetMap, dataset, state.interval);
    graphics.mapLayers(sheetMap, mapLayersFor(state.view, true));
    graphics.planMarks(sheetMap, state.overlays, layers, state.selectedId, width / 760, false);
    graphics.mapContents(sheetMap, {
      boundary: layers.boundary ? state.site.boundary : null,
      draft: null,
      draftPoints: [],
      trace: state.mode === "manual" && layers.manual ? state.trace : null,
      reference: state.mode === "manual" && layers.manual ? state.reference : null,
      grade: state.grade,
      showGap: layers.noData && !dataset,
      magnification: width / 760,
      printBounds: { left: x, right: x + width, top: y, bottom: y + height },
      printScale: scale,
      dataset
    }, true);
    fieldWorkspace?.field.applyMap(sheetMap);
    const sheetNotice = landscape?.map(sheetMap, studyDrainage);
    fieldWorkspace?.renderMap(sheetMap);
    const report = fieldWorkspace?.getReport();
    const sheetEngineering = byId("sheet-engineering");
    sheetEngineering.hidden = !report;
    sheetEngineering.textContent = report || "";
    const sheetProfile = byId("sheet-profile");
    sheetProfile.toggleAttribute("hidden", !trace?.distance);
    if (trace?.distance) graphics.plot(sheetProfile, trace);
    const label = state.mode === "manual" ? "Manual trace" :
      trace ? lineName(trace, state.inspectKind, state.plan[state.inspectKind].indexOf(trace)) : "Property overview";
    byId("sheet-profile-title").textContent = label + (trace?.distance ? " elevation profile" : "");
    byId("sheet-title").textContent = state.site.name;
    byId("sheet-location").textContent = state.site.location + " · " + U.format(terrain.acreage(state.site.boundary),"acres",1);
    byId("sheet-status").textContent = byId("site-type").textContent + (sheetNotice ? " · " + sheetNotice : "");
    drawLegend(true);
    const details = qualityRows(dataset, true);
    const imageLabel = visualOnlyAerial(dataset) ? "Original imagery" : dataset?.aerialType || "Aerial imagery";
    const aerial = dataset?.aerial && details.find(([label]) => label === imageLabel);
    renderDefinitionList(byId("sheet-quality"), aerial ? [...details.slice(0, 4), aerial] : details.slice(0, 5));
    renderDefinitionList(byId("sheet-metrics"), [
      ["Transects", state.plan.transects.length],
      ["Candidate keylines", state.plan.keylines.length],
      ["Parallel guides", state.plan.guides.length],
      ["Scan", planSettings.bearing + "° / " + graphics.feet(state.plan.effectiveSpacing ?? planSettings.spacing)]
    ]);
    byId("sheet-checks").textContent = state.plan.keylines.length && layers.keylines
      ? "Check the marked valley breaks in the field. Verify elevations and running grades along any planned rows."
      : "Confirm the property outline, local elevations and running grades in the field.";
    workspace.hidden = true;
    preview.hidden = false;
    window.scrollTo(0, 0);
    byId("back-from-print").focus();
  }

  byId("view-map").addEventListener("click", () => setView("map"));
  byId("view-ar").addEventListener("click", () => landscape?.ar());
  byId("view-terrain").addEventListener("click", () => setView("terrain"));
  byId("terrain-surface").addEventListener("change", event => {
    chooseSurface(event.target.value);
    saveLayers();
    refreshLayerControls();
  });
  canvas.addEventListener("aerialstatuschange", () => {
    refreshSurfaceLabel();
    drawLegend();
  });
  canvas.addEventListener("terraindetailchange", refreshSurfaceLabel);
  map.addEventListener("aerialdetailchange", refreshSurfaceLabel);
  byId("exaggeration").addEventListener("change", updateTerrainView);
  byId("back-to-plan").addEventListener("click", () => {
    setTool("");
    setMode("plan");
    byId("plan-title").focus();
  });
  for (const [id, key] of Object.entries(planFields)) {
    const input = byId(id);
    const handle = () => {
      const value = Number(input.value);
      if (input.value === "" || !Number.isFinite(value) || !input.validity.valid) return;
      if (planSettings[key] === value) return;
      planSettings[key] = value;
      if (key === "bearing") planBearingLabel();
      schedulePlan();
    };
    input.addEventListener("input", handle);
    input.addEventListener("change", handle);
    if (key === "grade") input.addEventListener("blur", () => {
      if (!input.validity.valid || input.value === "") input.value = planSettings.grade;
    });
  }
  byId("plan-interval").addEventListener("change", event => {
    state.interval = Number(event.target.value);
    refreshLayerControls();
  });
  document.querySelectorAll("[data-line-kind]").forEach(button => button.addEventListener("click", () => {
    const kind = button.dataset.lineKind;
    selectPlanLine(kind, state.plan[kind][0]?.id ?? "");
  }));
  inspectSelect.addEventListener("change", () => selectPlanLine(state.inspectKind, inspectSelect.value));

  byId("plan-line-action").addEventListener("click", () => {
    const line = inspectedLine();
    const keypoint = selectedKeypoint(line);
    if (!keypoint) {
      const scenario = byId("plan-grade");
      if (!scenario.disabled) { scenario.focus(); scenario.select(); }
      return;
    }
    setTool("");
    state.start = {x:keypoint.x, y:keypoint.y};
    state.destination = null;
    state.direction = "both";
    setMode("manual");
    if (state.inspectKind === "graded") state.gradePreference = line.targetGrade;
    setLineType(state.inspectKind === "graded" ? "graded" : "level");
    setProfileCollapsed(false);
    byId("editor-title").focus();
    announce("Manual trace starts at the selected candidate keypoint.");
  });
  byId("edit-target-grade").addEventListener("click", () => {
    setLineType("graded");
    gradeNumber.focus();
    gradeNumber.select();
  });

  byId("sample-button").addEventListener("click", openSample);
  byId("farm-button").addEventListener("click", openFarm);
  byId("custom-button").addEventListener("click", openSetup);
  byId("draw-button").addEventListener("click", () => beginLine());
  byId("empty-draw").addEventListener("click", () => beginLine());
  byId("move-start").addEventListener("click", () => beginLine(true));
  byId("try-grade").addEventListener("click", () => {
    if (state.lineType === "level") setLineType("graded");
    gradeRange.focus();
  });
  byId("profile-toggle").addEventListener("click", () => setProfileCollapsed(!state.profileCollapsed));
  byId("print-button").addEventListener("click", openPrint);
  byId("back-from-print").addEventListener("click", () => {
    exitPreview();
    state.printReturn?.focus();
  });
  byId("send-print").addEventListener("click", () => window.print());

  lineTypeInputs.forEach(input => input.addEventListener("change", () => setLineType(input.value)));
  directionSelect.addEventListener("change", () => {
    if (state.tool === "destination") setTool("");
    state.direction = directionSelect.value;
    computeLine();
  });
  traceBearing.addEventListener("input", () => {
    if (!Number.isInteger(traceBearing.valueAsNumber) || !traceBearing.validity.valid) return;
    state.bearing = traceBearing.valueAsNumber;
    computeLine();
  });
  traceBearing.addEventListener("blur", () => { traceBearing.value = state.bearing; });
  destinationButton.addEventListener("click", beginDestination);
  gradeRange.addEventListener("input", () => applyGrade(gradeRange.valueAsNumber));
  gradeNumber.addEventListener("input", () => {
    const value = gradeNumber.valueAsNumber;
    if (Number.isFinite(value) && value >= -3 && value <= 3) applyGrade(value);
  });
  gradeNumber.addEventListener("blur", () => {
    applyGrade(gradeNumber.valueAsNumber);
    gradeNumber.value = state.grade.toFixed(1);
  });
  gradeNumber.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      gradeNumber.blur();
    }
  });

  const layersButton = byId("layers-button");
  const layersPanel = byId("layers-panel");
  function showLayers(show) {
    layersPanel.hidden = !show;
    layersButton.setAttribute("aria-expanded", String(show));
  }
  layersButton.addEventListener("click", () => showLayers(layersPanel.hidden));
  document.addEventListener("click", event => {
    if (!layersPanel.hidden && !event.target.closest(".layers-wrap")) showLayers(false);
  });
  for (const name of Object.keys(layers)) {
    const control = byId("layer-" + name);
    control.addEventListener("change", () => {
      if (name === "aerial" || name === "hillshade") {
        chooseSurface(control.checked ? (name === "aerial" ? "aerial" : "relief") : "none");
      } else {
        layers[name] = control.checked;
        if (planBeforeLandscape && name in planColors) planBeforeLandscape[name] = control.checked;
        if (name === "design") fieldWorkspace.setDesignVisible(control.checked);
      }
      saveLayers();
      refreshLayerControls();
      updateMap();
    });
  }

  byId("hide-all-layers").addEventListener("click", () => {
    planBeforeLandscape = null;
    landscape?.clearStudyImagery();
    for (const name of Object.keys(layers)) {
      layers[name] = false;
      byId("layer-" + name).checked = false;
    }
    chooseSurface("none");
    fieldWorkspace.setDesignVisible(false);
    fieldWorkspace.field.hideOverlays();
    landscape?.config(false);
    saveLayers();
    refreshLayerControls();
    updateMap();
    announce("All map layers hidden.");
  });

  const dialog = byId("keyline-dialog");
  byId("keyline-button").addEventListener("click", () => {
    dialog.showModal();
    byId("close-keyline").focus();
  });
  byId("close-keyline").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => byId("keyline-button").focus());
  byId("gap-example").addEventListener("click", () => {
    const { x, y, rx } = terrain.gap;
    const options = [72, 54, 38, 22, 10].flatMap(offset =>
      [-35, -12, 0, 15].map(vertical => ({ x: x - rx - offset, y: y + vertical }))
    );
    const candidate = options.find(point =>
      terrain.inside(point.x, point.y, state.site.boundary) &&
      terrain.trace(point, -.5, 1, state.site.boundary).stop === "gap"
    );
    if (!candidate) return;
    setView("map");
    setMode("manual");
    state.start = candidate;
    state.lineType = "graded";
    state.grade = -.5;
    state.gradePreference = -.5;
    state.direction = "bearing";
    state.bearing = 90;
    state.destination = null;
    setTool("");
    computeLine();
    setProfileCollapsed(false);
    const stop = state.trace.events.find(event => event.type === "stop");
    if (stop) inspect(stop.point.distance, true);
  });

  scrubber.addEventListener("input", () => inspect(scrubber.valueAsNumber));
  const scrubAtPointer = event => {
    const trace = activeProfile();
    if (!trace?.distance || !profile.landformPlot) return;
    const point = mapPointFromEvent(profile, event);
    const { left, right } = profile.landformPlot;
    if (point) inspect(trace.distance * terrain.clamp((point.x - left) / (right - left), 0, 1));
  };
  profile.addEventListener("pointermove", event => {
    if (event.pointerType !== "touch") scrubAtPointer(event);
  });
  profile.addEventListener("pointerdown", scrubAtPointer);

  byId("zoom-in").addEventListener("click", () => {
    if (state.view === "terrain") return terrainView.zoom(1.32);
    state.zoom = Math.min(mapFrame().maxZoom, state.zoom * 1.32);
    updateViewport();
  });
  byId("zoom-out").addEventListener("click", () => {
    if (state.view === "terrain") return terrainView.zoom(1 / 1.32);
    state.zoom = Math.max(.8, state.zoom / 1.32);
    updateViewport();
  });
  fitMap.addEventListener("click", () => {
    if (state.view === "terrain") terrainView.reset();
    else resetViewport(state.setup?.place?.center);
  });
  function setMapCenter(x, y) {
    const dataset = state.site.dataset;
    state.center = [terrain.clamp(x, dataset ? 0 : 140, dataset?.width ?? 1060),
      terrain.clamp(y, dataset ? 0 : 120, dataset?.height ?? 600)];
    updateViewport();
  }

  function defaultKeyboardPoint() {
    if (state.tool === "destination" && state.start) return state.destination ?? state.start;
    if (state.tool === "move" && state.start) return state.start;
    if (!state.site.dataset) return { x: 390, y: 375 };
    const bounds = studyBounds();
    return { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 };
  }

  const pointers = new Map();
  let pan = null, pinch = null, gestureMoved = false;

  function zoomAt(zoom, world, clientX, clientY) {
    const rect = map.getBoundingClientRect();
    if (!world || !rect.width) return;
    // Switching to a coarser flight keeps the camera and allows a gradual zoom out.
    const next = terrain.clamp(zoom, .8, Math.max(state.zoom, mapFrame(rect).maxZoom));
    const scale = map.viewBox.baseVal.width / rect.width * state.zoom / next;
    state.zoom = next;
    setMapCenter(world.x - (clientX - rect.left - rect.width / 2) * scale,
                 world.y - (clientY - rect.top - rect.height / 2) * scale);
  }

  map.addEventListener("wheel", event => {
    event.preventDefault();
    fieldWorkspace?.paint.cancel();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? map.clientHeight : 1;
    zoomAt(state.zoom * Math.exp(-event.deltaY * unit * .002),
      mapPointFromEvent(map, event), event.clientX, event.clientY);
  }, { passive: false });

  function touchPair() {
    const [a,b] = pointers.values();
    return {clientX:(a.x+b.x)/2, clientY:(a.y+b.y)/2, distance:Math.hypot(a.x-b.x,a.y-b.y)};
  }
  map.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    if (!pointers.size) gestureMoved = false;
    pointers.set(event.pointerId, {x:event.clientX, y:event.clientY});
    if (fieldWorkspace?.paint.enabled) {
      gestureMoved = true;
      map.setPointerCapture(event.pointerId);
      if (pointers.size === 1) {
        fieldWorkspace.paint.start(event);
        return;
      }
      fieldWorkspace.paint.cancel();
    }
    if (pointers.size === 2) {
      const pair = touchPair();
      pinch = {anchor:mapPointFromEvent(map,pair), zoom:state.zoom, distance:Math.max(1,pair.distance)};
      pan = null;
      gestureMoved = true;
    } else if (pointers.size === 1) {
      pan = {x:event.clientX, y:event.clientY, center:[...state.center], id:event.pointerId};
    }
  });
  map.addEventListener("pointermove", event => {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, {x:event.clientX, y:event.clientY});
    if (fieldWorkspace?.paint.active) {
      fieldWorkspace.paint.move(event);
      return;
    }
    if (pinch && pointers.size >= 2) {
      const pair = touchPair();
      zoomAt(pinch.zoom * pair.distance / pinch.distance, pinch.anchor, pair.clientX, pair.clientY);
    } else if (pan && event.pointerId === pan.id) {
      const dx=event.clientX-pan.x, dy=event.clientY-pan.y;
      if (!gestureMoved && Math.hypot(dx,dy)<4) return;
      gestureMoved = true;
      map.setPointerCapture(event.pointerId);
      const scale=map.viewBox.baseVal.width / map.getBoundingClientRect().width;
      setMapCenter(pan.center[0]-dx*scale,pan.center[1]-dy*scale);
    }
  });
  function releasePointer(event) {
    fieldWorkspace?.paint.end(event);
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pan?.id === event.pointerId) pan = null;
  }
  // Mouse releases outside the SVG also end a pending click or drag.
  window.addEventListener("pointerup", releasePointer);
  window.addEventListener("pointercancel", releasePointer);
  map.addEventListener("lostpointercapture", event => {
    if (event.target === map) releasePointer(event);
  });
  window.addEventListener("blur", () => {
    fieldWorkspace?.paint.cancel();
    pointers.clear();
    pinch = pan = null;
  });
  map.addEventListener("click", event => {
    if (gestureMoved) return;
    if (!state.setup && imagery() && layers.aerial) {
      imageryPoint = mapPointFromEvent(map, event);
      imageryReadout();
    }
    if (state.tool) {
      const point = mapPointFromEvent(map, event);
      if (point) choosePoint(point);
      return;
    }
    if (!state.setup && projectWorkspace) {
      const point = mapPointFromEvent(map, event);
      const dock = workspace.dataset.atlasDock;
      const blankPlan = dock === "plan" && !event.target.closest("[data-plan-line]") && !workspace.classList.contains("atlas-map-focus");
      if (point && projectWorkspace.pick([point.x, point.y],
          (event.pointerType === "touch" ? 16 : 10) * map.viewBox.baseVal.width / map.getBoundingClientRect().width,
          dock === "edit" || blankPlan, event.target.closest("[data-edit-mark]")?.dataset.editMark)) return;
    }
    if (!state.setup && landscape?.active()) {
      const p = mapPointFromEvent(map, event);
      if (p) landscape.pick(p.x, p.y);
      return;
    }
    if (state.setup || state.mode !== "plan") return;
    const hitId = event.target.closest("[data-plan-line]")?.dataset.planLine;
    if (!hitId) return;
    const kind = Object.keys(planKinds).find(key => state.plan[key].some(line => line.id === hitId));
    if (kind) {
      selectPlanLine(kind, hitId);
      setProfileCollapsed(false);
    }
  });
  map.addEventListener("keydown", event => {
    const offsets = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const delta = offsets[event.key];
    if (delta) {
      event.preventDefault();
      const step = (event.shiftKey ? 65 : 18) * Math.max(1, state.magnification);
      if (state.tool) {
        const current = state.keyboardCursor ?? defaultKeyboardPoint();
        state.keyboardCursor = {
          x: terrain.clamp(current.x + step * delta[0], 0, state.site.dataset?.width ?? terrain.width),
          y: terrain.clamp(current.y + step * delta[1], 0, state.site.dataset?.height ?? terrain.height)
        };
        updateMap();
      } else {
        setMapCenter(state.center[0] + step * delta[0], state.center[1] + step * delta[1]);
      }
    } else if (event.key === "Enter" && state.tool) {
      event.preventDefault();
      choosePoint(state.keyboardCursor ?? defaultKeyboardPoint());
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("dialog[open]")) return;
    if (!layersPanel.hidden) {
      event.preventDefault();
      showLayers(false);
      layersButton.focus({preventScroll:true});
      return;
    }
    if (!state.tool || document.querySelector("#atlas-property-menu[open], .atlas-legend[open]")) return;
    event.preventDefault();
    if (state.tool === "boundary") cancelBoundary();
    else if (state.tool === "field") fieldWorkspace.cancelDraw(true);
    else {
      const cancelButton = state.tool === "destination" ? destinationButton : byId("draw-button");
      setTool("");
      cancelButton.focus({preventScroll:true});
    }
  });

  byId("place-search").addEventListener("input", renderPlaceResults);
  byId("place-search").addEventListener("keydown", event => {
    if (event.key === "Enter") {
      event.preventDefault();
      const [place] = matchingPlaces();
      if (place) choosePlace(place, true);
    }
  });
  function startBoundaryEdit(existing) {
    if (state.setup.loading) {
      state.loadId++;
      state.setup.loading = false;
      renderSite();
    }
    state.areaPoints = existing ? state.setup.boundary.map(p=>p.slice()) : [];
    if(existing && state.areaPoints.length>1 && state.areaPoints[0].every((v,i)=>v===state.areaPoints.at(-1)[i])) state.areaPoints.pop();
    setSetupStatus("");
    setTool("boundary");
    byId("boundary-description").textContent = "Drag a corner or focus it and use the arrow keys. Select the map to add a corner.";
    renderBoundary();
    if(existing)boundaryVertices.focusFirst();else map.focus();
  }
  byId("edit-area").addEventListener("click",()=>startBoundaryEdit(false));
  byId("adjust-area").addEventListener("click",()=>startBoundaryEdit(true));
  byId("undo-vertex").addEventListener("click", () => {
    state.areaPoints.pop();
    byId("boundary-description").textContent = state.areaPoints.length + (state.areaPoints.length === 1 ? " corner" : " corners") + " placed.";
    renderBoundary();
    updateMap();
  });
  byId("cancel-area").addEventListener("click", cancelBoundary);
  byId("finish-area").addEventListener("click", finishBoundary);
  byId("back-to-editor").addEventListener("click", leaveSetup);
  byId("load-terrain").addEventListener("click", loadTerrain);
  const fieldFile = byId("field-outline-file");
  const fieldChoice = byId("field-outline-choice");
  byId("import-field-outline").onclick = () => {fieldFile.value = ""; fieldFile.click();};
  function applyFieldOutline() {
    const selected = state.setup?.importedFields?.[Number(fieldChoice.value)];
    if (!selected) return;
    try {
      const geographic = window.LandformExplorer.readGeoJSON(JSON.stringify(selected));
      const transform = window.LandformIO.transform(state.site);
      const outline = geographic.map(p => transform.toLocal(...p));
      const {width,height} = state.site.dataset;
      if (outline.some(([x,y]) => !(x >= 0 && y >= 0 && x <= width && y <= height))) {
        throw Error("This outline extends beyond the loaded terrain. Use Explore properties to load its location.");
      }
      state.setup.boundary = outline; state.setup.place = null; state.areaPoints = [];
      setTool(""); renderBoundary(); updateMap();
      setSetupStatus("Outline ready. Select Load terrain to apply it.");
    } catch(error) {setSetupStatus(error.message);}
  }
  fieldChoice.onchange = applyFieldOutline;
  fieldFile.onchange = async () => {
    const setup = state.setup, file = fieldFile.files[0];
    if (!setup || !file) return;
    const version = setup.fileVersion = (setup.fileVersion ?? 0) + 1;
    try {
      const features = await window.LandformIO.read(file);
      if (setup !== state.setup || setup.fileVersion !== version) return;
      const fields = features.filter(f => f.geometry?.type === "Polygon");
      if (!fields.length || fields.length > 400) throw Error("Choose a file containing 1 to 400 polygon fields.");
      setup.importedFields = fields;
      fieldChoice.replaceChildren(...fields.map((f,i) => new Option(String(f.properties?.name || f.properties?.FIELD_NAME || "Field " + (i+1)),String(i))));
      renderBoundary(); applyFieldOutline();
    } catch(error) {if (setup === state.setup) setSetupStatus(error.message);}
  };
  byId("address-parcel").addEventListener("click", () => {
    if (!state.setup || !isBundled(state.site.dataset)) return;
    if (state.tool === "boundary") cancelBoundary();
    state.setup.place = null;
    state.setup.boundary = imported.addressParcel[0];
    loadTerrain();
  });

  const lastFieldKey = () => localKey("landform-last-atlas-view");
  let restoreController, liveSelection;
  function saveViewport() {
    if (offline || demo || checkingProfile || restoreController || state.setup || state.site.privateProject) return;
    const kind = state.site.dataset?.live ? "live" : isBundled(state.site.dataset) ? "farm" : state.isSample ? "sample" : null;
    try {
      if (!kind) { localStorage.removeItem(lastFieldKey()); return; }
      localStorage.setItem(lastFieldKey(), JSON.stringify({kind, input:kind === "live" ? liveSelection : null,
        boundary:state.site.boundary, name:state.site.name, location:state.site.location,
        zoom:state.zoom, center:state.center}));
    } catch {}
  }
  window.addEventListener("pagehide",saveViewport);
  window.addEventListener("pagehide", event => {
    if (event.persisted && account) {
      projectWorkspace?.discardSession?.(true);
      resetAccountStudy(true);
    } else {
      suspendStudyReads();
      if (event.persisted && !demo) explorer?.resume?.();
      stopImagery();
    }
  });
  let interacted = false;
  function cancelRestore() { interacted = true; restoreController?.abort(); }
  for (const type of ["pointerdown","keydown","wheel"]) document.addEventListener(type,cancelRestore,{capture:true,passive:true});
  const explorerButton = byId("explorer-button");
  if (!window.LandformExplorer) explorerButton.disabled = true;
  function clearPrintImages() {
    byId("sheet-map").replaceChildren();
    byId("sheet-quality").replaceChildren();
    byId("sheet-legend").replaceChildren();
  }

  function clearLiveImage(dataset) {
    projectWorkspace?.withdrawImagery?.();
    fieldWorkspace?.field.clearCaptures?.();
    // Grade undo and exports use the underlying survey. Clear its cached SVG
    // as well as the working surface so neither can restore an old photo.
    const survey = window.LandformLandscape?.surveyDataset?.(dataset) ?? dataset;
    for (const source of new Set([dataset, survey])) {
      if (source.aerial?.startsWith("blob:")) URL.revokeObjectURL(source.aerial);
      for (const field of ["aerial","aerialCredit","aerialType","aerialDate","aerialNativeSpacing",
          "satelliteOverview","aerialAlternative","aerialClipped","aerialMaskUnknown","imageryCoverage","imageryContributions"]) delete source[field];
      window.LandformLandscape?.previewImagery?.(source);
      if (source !== dataset) graphics.addAerial(map, source);
    }
    imageryPoint = null;
    landscape?.clearStudyImagery();
    landscape?.revokeImagery(true);
    clearPrintImages();
  }

  // A supplier can withdraw a live overlay after a field sheet or a
  // recording has captured it, even while its inspector is hidden.
  function clearRenderedOutputs({ shown = true, retireElevation = false } = {}) {
    if (shown) {
      fieldWorkspace?.field.clearCaptures?.();
      clearPrintImages();
      exitPreview();
    }
    terrainView?.refreshImagery?.(retireElevation);
  }

  let referenceSession;
  function enableReferences() {
    if (referenceSession) return;
    const session = referenceSession = {};
    import("./field-data.mjs").then(m => {
      if (session !== referenceSession) return;
      fieldWorkspace.field.setReferences(m.referenceLayers, m.referenceImageUrl, (response, affected) => {
        if (expiredSession(response)) return;
        clearRenderedOutputs(affected);
      });
    }).catch(() => { if (session === referenceSession) referenceSession = undefined; });
  }

  function discardAccountImagery(cached = false) {
    referenceSession = undefined;
    const hadReferences = fieldWorkspace?.field.setReferences();
    const { dataset, privateProject } = state.site;
    const live = dataset?.live && !dataset.localImport && !privateProject;
    const hadAtlas = landscape?.discardLiveAtlas();
    stopImagery(!cached || live || hadAtlas || hadReferences);
    // A live overlay can be displayed over a packaged or saved background.
    if ((hadAtlas || hadReferences) && !live) terrainView?.refreshImagery?.();
    if (live) {
      imageryStatus.set(dataset, "Live imagery was cleared. Reopen this study to load it again.");
      renderTerrainInfo(dataset);
    }
  }

  // A navigation can stall, or the browser can keep this document alive.
  // Stop its separate readers together before dismissing any of the views.
  function suspendStudyReads() {
    checkingProfile = !!account;
    if (hosted && (account || demo)) landscape?.suspendLive?.();
    explorer?.discardSession?.();
    pendingTerrain?.abort();
  }

  function resetAccountStudy(cached = false) {
    suspendStudyReads();
    discardAccountImagery(cached);
    if (!state.site.privateProject) return;
    // A saved photograph belongs to the property. Replace the whole study
    // before navigation, even if the browser never finishes the reload.
    // The example itself may have this profile's saved notes and drawings.
    clearProjectOutputs();
    farmSession = null;
    fieldWorkspace.cancelDraw();
    currentStudy = farmSite ?? terrain.sample;
    if (farmSite) openFarm(); else openSample();
    terrainView?.refreshImagery?.();
    announce("Private property closed. Reopen it from Projects after signing in.");
  }

  // A project can reuse the packaged survey from the example or another
  // property. Its identity cannot carry a reference choice or a capture.
  function clearProjectOutputs() {
    fieldWorkspace?.field.clearCaptures?.();
    fieldWorkspace?.field.clearReferences();
    state.printReturn = null;
    clearPrintImages();
    byId("sheet-map").removeAttribute("viewBox");
    for (const id of ["sheet-title", "sheet-location", "sheet-status", "sheet-engineering",
        "sheet-profile-title", "sheet-profile", "sheet-metrics", "sheet-checks"]) byId(id).replaceChildren();
  }

  function stopImagery(discard = false) {
    const task = imageryTask;
    if (!task && !discard) return;
    // A grade proposal can still use the original after the provider task ends.
    // Leave packaged and saved files intact.
    const dataset = task?.dataset ?? state.site.dataset;
    if (!task && (!dataset?.live || dataset.localImport || state.site.privateProject)) {
      fieldWorkspace?.field.clearCaptures?.();
      landscape?.revokeImagery(true);
      clearPrintImages();
      exitPreview();
      return;
    }
    imageryTask = pendingImagery = undefined;
    window.LandformLandscape?.previewImagery?.(dataset);
    task?.session?.dispose();
    task?.controller.abort();
    if (discard) {
      clearLiveImage(dataset);
      exitPreview();
    } else {
      clearPrintImages();
      landscape?.revokeImagery();
    }
    imageryStatus.delete(dataset);
    imageryPoint = null;
    imageryPanel?.update(undefined, false);
    if (state.site.dataset === dataset) {
      // A cached page can resume with the same study. Drop the Atlas composite
      // before the next draw can mark the original overview safe to capture.
      landscape?.imageryChanged();
      paintImagery(dataset);
    }
  }

  function expiredSession(error) {
    if (error.status !== 401) return false;
    // Recheck the account before reusing a private viewport or study.
    demo = true;
    account = "";
    document.body.setAttribute("data-demo", "");
    projectWorkspace?.discardSession?.();
    resetAccountStudy();
    location.reload();
    return true;
  }

  async function finishImagery(task, loadImagery) {
    const { dataset, signal, context } = task;
    const current = () => imageryTask === task && !signal.aborted && state.site.dataset === dataset && !state.site.privateProject && !demo;
    const host = window.LandformLandscape;
    // A 3D elevation crop can expire while the first photo is still loading.
    // Clear any progressive preview before the session takes over this hook.
    context.onDenied = status => {
      if (!current() || expiredSession({status})) return;
      clearLiveImage(dataset);
      paintImagery(dataset);
      if (!preview.hidden) openPrint();
    };
    let notice;
    try {
      notice = await loadImagery(current, first => {
        if (!current()) return;
        host.previewImagery(dataset,first);
        paintImagery(dataset);
      });
    } catch (error) {
      if (!current() || expiredSession(error)) return;
      notice = "Imagery access is unavailable.";
    }
    if (!current()) return;
    if (notice) imageryStatus.set(dataset, notice);
    else imageryStatus.delete(dataset);
    let withdrewOriginal = false;
    const session = task.session = host.beginImagery(context, event => {
      if (!current()) return;
      if (event === "status") return imageryReadout();
      // A painted first image can precede its decoded footprint and date controls.
      if (event === "revoked" || !session.preparing) pendingImagery = undefined;
      // A catalog or classification correction can arrive without a URL
      // change. Withdraw any results made from the old support once.
      const corrected = !withdrewOriginal && dataset.aerialClipped && event !== "revoked";
      if (corrected) {
        withdrewOriginal = true;
        projectWorkspace?.withdrawImagery?.();
        fieldWorkspace?.field.clearCaptures?.();
        clearPrintImages();
        landscape?.revokeImagery(true);
        renderTerrainInfo(dataset);
      }
      if (event === "revoked") {
        // A denial can be a revoked grant. Drop live pixels before another
        // render, project operation or export. Only a 401 restarts sign-in.
        clearLiveImage(dataset);
        imageryStatus.set(dataset,"Imagery access is unavailable. " + session.notice);
        renderTerrainInfo(dataset);
      }
      if (event === "revoked" || (event === "paint" && session.original)) {
        landscape?.clearStudyImagery();
        if (session.original) chooseSurface(dataset.aerial ? "aerial" : "relief");
      }
      paintImagery(dataset);
      landscape?.imageryChanged();
      if (corrected && !preview.hidden) openPrint();
      if (event === "revoked" && !expiredSession({status:context.denied})) {
        if (!preview.hidden) openPrint();
        announce(session.notice);
      }
    });
    session.notice = notice ?? "";
    if (!context.denied) {
      paintImagery(dataset);
      renderTerrainInfo(dataset);
      landscape?.imageryChanged();
    }
    await session.ready();
    if (current() && notice && !context.denied) announce(notice);
  }

  async function loadExplorerField(input, restoring = false) {
      if (window.location.protocol === "file:") {
        throw new Error("Live property terrain needs the hosted or local Worker preview. Bundled terrain and file imports work offline.");
      }
      pendingTerrain?.abort();
      const controller = pendingTerrain = new AbortController();
      const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
      let result;
      try {
        const { loadLiveTerrain } = await import("./live-terrain.mjs");
        result = await loadLiveTerrain({ ...input, signal });
        signal.throwIfAborted();
      } catch (error) {
        if (!signal.aborted) expiredSession(error);
        throw error;
      } finally {
        if (pendingTerrain === controller) pendingTerrain = undefined;
      }
      const { site, loadImagery, imageryContext } = result;
      stopImagery();
      const task = pendingImagery = imageryTask = { dataset: site.dataset, signal, controller, context: imageryContext };
      imageryStatus.set(site.dataset, "Imagery loading.");
      if (isBundled(state.site.dataset) && !state.site.privateProject) {
        const { site: originalSite, start, grade, gradePreference, lineType, direction, bearing, destination } = state;
        farmSession = { site: originalSite, start, grade, gradePreference, lineType, direction, bearing, destination };
      }
      exitPreview();
      cancelAnimationFrame(planFrame);
      state.loadId++;
      Object.assign(state, {
        site, isSample: false, start: null, grade: 0, gradePreference: -.5, lineType: "level",
        direction: "both", bearing: 90, destination: null, trace: null, reference: null, setup: null, areaPoints: [], plotPoint: null
      });
      liveSelection = {lat:input.lat,lon:input.lon,name:input.name,boundary:input.boundary};
      U.useDefault(!site.dataset.source?.link?.includes("usgs.gov"));
      setView("map");
      setTool("");
      setMode("plan");
      renderSite();
      resetViewport();
      recomputePlan(true);
      announce("Study area loaded for " + site.name + ".");
      if (!restoring && input.landscape) landscape?.open(input.groundwater ? "groundwater" : "land");
      else if (!restoring) window.setTimeout(() => byId("plan-title").focus(), 0);
      void finishImagery(task, loadImagery);
    }
  let explorer;
  function enablePlanner(userId = "") {
    if (account && userId === account) {
      checkingProfile = false;
      landscape?.resumeLive?.();
      explorer?.resume?.();
      enableReferences();
    }
    if (explorer || offline) return;
    demo = false;
    account = userId;
    window.LandformLandscape?.bindProviderProfile?.(account);
    document.body.removeAttribute("data-demo");
    explorer = window.LandformExplorer?.create({
      button: explorerButton,
      viewKey: localKey("landform-explorer-camera-v1"),
      initialLocation: { lat: 36.16849, lon: -80.36104, name: "Pfafftown, North Carolina" },
      onLoad: loadExplorerField,
      onExpiredSession: expiredSession
    });
    if (hosted) {
      fieldWorkspace.refreshStorage();
      landscape.enableLive();
      enableReferences();
    }
    if (!interacted && !workspaceLink && !studyLink) void restoreViewport();
  }
  async function restoreViewport() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(lastFieldKey())); } catch {}
    if (!saved || !["live","farm","sample"].includes(saved.kind)) return;
    const controller = new AbortController();
    restoreController = controller;
    try {
      if (saved.kind === "live") {
        if (!saved.input) return;
        await loadExplorerField({...saved.input,signal:controller.signal},true);
      } else if (saved.kind === "sample" && !state.isSample) openSample();
      if (controller.signal.aborted) return;
      const polygon = saved.boundary;
      if (polygon?.length >= 3 && polygon.length <= 500 && polygon.every(p=>Array.isArray(p) && p.length===2 && p.every(Number.isFinite))
          && JSON.stringify(polygon) !== JSON.stringify(state.site.boundary)) {
        state.site = {...state.site,boundary:polygon,name:saved.name || state.site.name,location:saved.location || state.site.location};
        renderSite(); recomputePlan(true);
      }
      if (Array.isArray(saved.center) && saved.center.length === 2 && saved.center.every(Number.isFinite) && Number.isFinite(saved.zoom)) {
        state.zoom = terrain.clamp(saved.zoom, .8, mapFrame(undefined, true).maxZoom);
        setMapCenter(...saved.center);
      }
    } catch (error) {
      if (!controller.signal.aborted) announce("Could not reload the last field. Open Explore to retry.");
    } finally { restoreController = null; }
  }

  const importer = byId("import-dialog");
  const demFile = byId("dem-file");
  const importStatus = byId("import-status");
  const submitImport = byId("submit-import");
  byId("import-button").addEventListener("click", () => {
    importStatus.hidden = true;
    importer.showModal();
  });
  byId("close-import").addEventListener("click", () => importer.close());
  byId("import-form").addEventListener("submit", async event => {
    event.preventDefault();
    const file = demFile.files[0];
    const importerAPI = window.LandformDEM;
    if (!file || submitImport.disabled) return;
    submitImport.disabled = true;
    importStatus.hidden = false;
    importStatus.textContent = "Reading elevation grid…";
    try {
      if (file.size > importerAPI.sizeLimit) throw new Error("Use an elevation grid under 20 MB.");
      const text = await file.text();
      if (!importer.open) return;
      const dataset = importerAPI.parse(text, {
        horizontal: byId("dem-horizontal").value,
        vertical: byId("dem-vertical").value,
        crs: byId("dem-crs").value,
        datum: byId("dem-datum").value,
        name: file.name
      });
      if (isBundled(state.site.dataset) && !state.site.privateProject) {
        const { site, start, grade, gradePreference, lineType, direction, bearing, destination } = state;
        farmSession = { site, start, grade, gradePreference, lineType, direction, bearing, destination };
      }
      state.loadId++;
      state.site = {
        name: file.name.replace(/\.[^.]+$/, ""),
        location: dataset.crs ? "Imported grid · " + dataset.crs : "Imported elevation grid",
        dataset, boundary: dataset.studyArea
      };
      state.start = null;
      state.grade = 0;
      state.gradePreference = -.5;
      state.lineType = "level";
      state.direction = "both";
      state.bearing = 90;
      state.destination = null;
      state.isSample = false;
      state.setup = null;
      state.areaPoints = [];
      setTool("");
      setMode("plan");
      importer.close();
      event.target.reset();
      renderSite();
      resetViewport();
      computeLine();
      recomputePlan(true);
      byId("plan-title").focus();
      announce("Elevation grid loaded. Change study area to refine the outline.");
    } catch (error) {
      importStatus.textContent = error.message;
    } finally {
      submitImport.disabled = false;
    }
  });

  for (const name of Object.keys(layers)) byId("layer-" + name).checked = layers[name];
  boundaryVertices = window.LandformFieldVertices.attach(map,{
    label:"boundary corner",getPoints:()=>state.tool==="boundary"?state.areaPoints:[],
    onMove:(i,p,commit)=>{
      const d=state.site.dataset;
      if(p[0]<0 || p[1]<0 || p[0]>(d?.width??terrain.width) || p[1]>(d?.height??terrain.height)) {
        if(commit)setSetupStatus("Choose a point inside the terrain coverage.");return;
      }
      state.areaPoints[i]=p;setSetupStatus("");updateMap();
      if(commit)announce("Boundary corner "+(i+1)+" moved.");
    }
  });
  flowControl = window.LandformLandscape?.mountFlow(updateTerrainView);
  fieldWorkspace = window.LandformFieldWorkspace.mount({map,localKey,designVisible: layers.design,
    openFlowScenario: window.LandformLandscape?.openFlowScenario,
    onDesignVisibility: visible => {
      layers.design = visible;
      byId("layer-design").checked = visible;
      saveLayers();
    },camera:terrainView,root:byId("field-tools"),getSite:()=>state.site,
    showMap:()=>setView("map"),show3D:()=>setView("terrain"),update3D:updateTerrainView,
    onPickMode:active=>setTool(active?"field":"")});
  landscape = window.LandformLandscape?.mount({
    demo, localKey, expireSession: () => expiredSession({ status: 401 }),
    invalidateAtlasOutputs: clearRenderedOutputs,
    root: byId("landscape-tools"), units: U, ground: terrain.ground, simulatedGap: terrain.inGap, core: window.LandformFieldCore,
    transform: window.LandformIO.transform, bundled: imported, redraw: updateMap, mapCenter: activeMapCenter,
    savedBase: () => ({ terrainSurface: surfaceFor("terrain", true),
      aerial: surfaceFor("map", true) === "aerial", hillshade: surfaceFor("map", true) === "relief" }),
    regenerate: () => recomputePlan(true), draw: fieldWorkspace.draw,
    localDrawings: () => projectWorkspace?.offlineDrawings?.(),
    localDrawingFiles: () => projectWorkspace?.offlineDrawingFiles?.(),
    flowChecks: () => projectWorkspace?.canShareCheck ? projectWorkspace : undefined,
    arInputs: () => ({
      sharedMarks,
      contours: terrain.contourData(state.site.dataset, state.interval).lines, interval: state.interval,
      trace: state.mode === "manual" ? state.trace : null, design: fieldWorkspace.getRoutes(false),
      selected: state.mode === "manual" ? "manual" : state.selectedId, inGap: terrain.inGap,
      designSurface: fieldWorkspace.field.getSurface(),
      designLegend: fieldWorkspace.getLegend("surface", false),
      designKey: fieldWorkspace.getRouteLegend(),
      slopeBands: terrain.slopeBands
    }),
    restorePlan: restorePlanLayers,
    exploreWell: at => explorer?.openWell(at),
    preset(showLines, scene) {
      if (state.setup) return;
      setTool("");
      if (hasAerial()) chooseSurface("aerial");
      planBeforeLandscape ??= Object.fromEntries(Object.keys(planColors).map(key => [key, layers[key]]));
      for (const key of Object.keys(planColors)) {
        layers[key] = showLines && key !== "transects";
        byId("layer-" + key).checked = layers[key];
      }
      if (scene) setView("terrain");
      else if (showLines) setView("map");
      refreshLayerControls();
    },
    focus(point) {
      if (state.view === "terrain") terrainView?.focusAt?.(point);
      else { setMapCenter(...point); updateViewport(); }
    }
  });
  byId("atlas-units").onchange = e => U.setMetric(e.target.value === "metric");
  U.subscribe(() => {
    renderSite();
    if (state.plan) recomputePlan();
    renderEditor();
    renderProfile();
    updateViewport();
    if (!preview.hidden) openPrint();
  });
  planBearingLabel();
  setProfileCollapsed(true);
  renderSite();
  computeLine();
  recomputePlan(true);
  resetViewport();
  const workspaceLink = /^#(?:project=|pair(?:=|$)|workspace$)/.test(location.hash) || new URLSearchParams(location.search).has("signin");
  const studyLink = ["#ar", "#model", "#online", "#water", "#subsurface", "#atlas", "#groundwater"].includes(location.hash);
  if (landscape) {
    const pointAt = ([x,y]) => {
      const z = terrain.ground(x,y,state.site.dataset);
      if (Number.isFinite(z) && !terrain.inGap(x,y,state.site.dataset)) return [x,y,z];
    };
    map.addEventListener("pointermove", event => {
      if (!sharingPointer || state.view !== "map" || state.setup) return;
      const p = mapPointFromEvent(map,event);
      teamCursor = p && terrain.inside(p.x,p.y,state.site.boundary) ? pointAt([p.x,p.y]) : undefined;
    });
    map.addEventListener("pointerleave", () => { teamCursor = undefined; });
    let teamSession = false, sharingPointer = false;
    projectWorkspace = window.LandformLandscape.connectWorkspace({
      enablePlanner, hosted, measure: U, localDrawings: offline?.drawings, localDrawingFiles: offline?.drawingFiles,
      tabletop: () => landscape.tabletop(),
      presence(enabled) {
        sharingPointer = enabled;
        teamCursor = undefined;
      },
      ground: terrain.ground,
      applyGradeSurface(dataset) {
        if (state.setup || state.tool) throw Error("Finish the active tool before grading.");
        cancelAnimationFrame(planFrame);
        planFrame = 0;
        // Keep the property, team and viewport. Fresh identities invalidate
        // contours, meshes, field grids and every terrain-dependent result.
        const fieldDraft = fieldWorkspace.projectField();
        state.site = currentStudy = {...state.site, dataset};
        teamCursor = cachedSceneLines = undefined;
        landscape.regrade(state.site);
        renderSite(fieldDraft);
        computeLine();
        recomputePlan(true);
        updateViewport();
        announce(dataset.proposedGrade ? "Proposed grade applied." : "Original terrain restored.");
      },
      site: () => state.site, bundled: imported, transform: window.LandformIO.transform,
      capture(){
        if (state.setup || state.tool) throw Error("Finish drawing or close the active tool before saving.");
        if (planFrame) { cancelAnimationFrame(planFrame); planFrame = 0; recomputePlan(); }
        const {mode,grade,gradePreference,bearing,start,destination,lineType,direction} = state;
        return {...landscape.projectInput(), settings:{...planSettings}, layers:{...layers,...planBeforeLandscape},
          surface:state.terrainSurface, interval:state.interval, terrain:state.view === "terrain",
          exaggeration:Number(byId("exaggeration").value), field:fieldWorkspace.projectField(),
          line:{mode,grade,gradePreference,bearing,start,destination,lineType,direction}};
      },
      saved(keepOriginal){
        const firstSave = !state.site.privateProject;
        state.site.privateProject = true;
        const { dataset } = state.site;
        const survey = window.LandformLandscape?.surveyDataset?.(dataset) ?? dataset;
        if (firstSave && survey?.live && !survey.localImport) {
          // A grade or undo may have already ended the lookup. Retire live
          // metadata on both surfaces before another review can use it.
          for (const source of new Set([dataset, survey])) {
            delete source.detailSource;
            delete source.satelliteOverview;
            delete source.aerialAlternative;
          }
          if (imageryTask?.dataset === dataset) {
            stopImagery(!keepOriginal && !!dataset.aerial);
          } else if (!keepOriginal && dataset.aerial) {
            clearLiveImage(dataset);
            exitPreview();
            paintImagery(dataset);
          } else {
            clearPrintImages();
            landscape.revokeImagery();
          }
          renderTerrainInfo(dataset);
        }
        farmSession = null;
        landscape.projectSaved();
      },
      apply(site,saved){
        cancelRestore();
        exitPreview();
        cancelAnimationFrame(planFrame);
        planFrame = 0;
        fieldWorkspace.cancelDraw();
        setTool("");
        farmSession = null;
        planBeforeLandscape = null;
        currentStudy = site;
        teamCursor = undefined;
        state.loadId++;
        Object.assign(state, saved.line, {site,isSample:!site.dataset,terrainSurface:saved.surface,
          setup:null, areaPoints:[],trace:null,reference:null,plotPoint:null,previousAtlasMarkKey:null});
        Object.assign(planSettings,saved.settings);
        for (const [id,key] of Object.entries(planFields)) byId(id).value = planSettings[key];
        for (const key of Object.keys(layers)) {
          if (typeof saved.layers[key] === "boolean") layers[key] = saved.layers[key];
          byId("layer-"+key).checked = layers[key];
        }
        byId("plan-interval").value = saved.interval;
        byId("exaggeration").value = saved.exaggeration;
        setView("map");
        renderSite();
        planBearingLabel();
        resetViewport();
        setMode(saved.line.mode);
        computeLine();
        recomputePlan(true);
        if (saved.terrain) setView("terrain");
        announce("Opened " + site.name + ".");
      },
      units(value){ U.setMetric(value === "metric"); },
      reset: resetAccountStudy,
      clearProjectOutputs,
      display(routes,active,captionKey){
        const leaving = teamSession && !active;
        teamSession = active;
        const marks = active ? routes.filter(r => !r.transient) : [];
        if (leaving || sharedCaptionKey !== captionKey || JSON.stringify(sharedMarks) !== JSON.stringify(marks)) {
          sharedCaptionKey = captionKey;
          sharedMarks = marks;
          landscape.sessionMarks(active);
        }
        if (!active) teamCursor = undefined;
        if (JSON.stringify(teamRoutes) === JSON.stringify(routes)) return;
        const liveOnly = active && !leaving && state.view === "map" &&
          teamRoutes.length === routes.length && routes.every((r,i) => r.id === teamRoutes[i].id &&
            r.color === teamRoutes[i].color && (r.transient || r.version === teamRoutes[i].version));
        teamRoutes = routes;
        cachedSceneLines = undefined;
        drawProjectMarks();
        if (!liveOnly) updateTerrainView();
      },
      draw(kind,{color,signal,coveredStroke,start,review,manualOnly,radius,progress}){
        return new Promise((resolve,reject) => {
          const cancel = () => fieldWorkspace.cancelDraw();
          signal.addEventListener("abort",cancel,{once:true});
          const { editTools, editOutline, sampleDrawing, maxLiveSketch } = window.LandformLandscape;
          const tool = editTools[kind];
          const freehand = tool.kind === "stroke" || tool.kind === "surface";
          const point = tool.kind === "point";
          fieldWorkspace.draw({
            label:tool.title, hint:review ? tool.hint + (point ? "" : " Finish to review.") : undefined,
            min:point ? 1 : 2, max:point ? 1 : tool.kind === "shape" ? 2 : 256,
            initialPoints:start && !freehand && !point ? [start] : [],
            preview:review && !point && !freehand ? points => editOutline(kind, points) : undefined,
            radius, review, manualOnly, freehand, explicitFinish:!point, color,
            progress: progress && (pts => progress(pts.length > 1 ?
              sampleDrawing(kind, pts.slice(-maxLiveSketch), state.site, pointAt) || [] : [])),
            accepts:(a,b) => a && tool.kind !== "shape" ? coveredStroke(a,b,state.site,pointAt) : !!pointAt(b),
            onDone(points){
              signal.removeEventListener("abort",cancel);
              const placed = sampleDrawing(kind,points,state.site,pointAt);
              if (!placed) reject(Error("Keep the entire drawing on covered ground inside the study. Try a different shape."));
              else resolve(placed);
            },
            onCancel(){
              signal.removeEventListener("abort",cancel);
              resolve([]);
            }
          });
        });
      },
      checkPoint(point){
        if (!state.setup) return pointAt(point);
      },
      focus([x,y],mapOnly){
        if (mapOnly && state.view !== "map") setView("map");
        if (state.view === "terrain") terrainView?.focusAt?.([x,y]);
        else { setMapCenter(x,y); updateViewport(); }
      },
      cursor: () => state.view === "map" ? teamCursor : undefined
    });
  }
  // A dock can resize the atlas without resizing the browser window.
  const mapResize = new ResizeObserver(() => {
    if (state.view === "map" && !workspace.hidden) updateViewport();
  });
  mapResize.observe(mapStage);
  mobile.addEventListener("change", renderProfile);
  if (!offline && location.hash === "#model" && landscape) {
    document.addEventListener("DOMContentLoaded", () => landscape.model(), { once: true });
  } else if (!offline && location.hash === "#ar" && landscape) {
    document.addEventListener("DOMContentLoaded", () => landscape.ar(), { once: true });
  } else if (!offline && studyLink && landscape) {
    // The deferred atlas shell binds the dock tabs after this script.
    document.addEventListener("DOMContentLoaded", () => {
      setView("terrain");
      landscape.open(location.hash.slice(1));
    }, { once: true });
  }
  if (!hosted) enablePlanner();
})();

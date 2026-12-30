export { overviewCoverage } from "./property-catalog.ts";
import type { StudyServices } from "../shared/evidence/transport.ts";
export { bindProviderProfile, providerHeaders, providerError, stopService } from "../shared/evidence/transport.ts";
export { hasRegionalImagery } from "./imagery-discovery.ts";
export { mountImageryPanel, appendImageryAttribution } from "./imagery-panel.ts";
export { beginImagery, imagerySession, imageryView, previewImagery } from "./imagery-session.ts";
import { modelImage } from "./imagery-regions.ts";
import { modelExclusionSignal, originalSatellite } from "./imagery-model.ts";
import { permitted, excluded, atlasFor } from "./evidence.ts";
import { tracePointOnStudy, type FlowChecks, type TraceStart } from "./flow-inspector.ts";
import { siteModel } from "./site-model.ts";
import { openAR, type ARInputs } from "./ar.ts";
import { studyLegend, type StudyDisplay } from "./legend-study.ts";
import { groundControls } from "./groundwater-controller.ts";
import { groundDefaults, groundPainter, groundScene } from "./groundwater.ts";
import { groundCaption } from "./groundwater-view.ts";
import { atlasControls } from "./atlas-controller.ts";
import { atlasImagery, atlasImageryCredit, clearAtlasImagery } from "./atlas-imagery.ts";
import { defaultsAtlas, proposed, initialize, siteFrame } from "./atlas.ts";
import { atlasCaption } from "./atlas-view.ts";
import { atlasPainter } from "./atlas-paint.ts";
import { subBadge } from "./subsurface-view.ts";
import { across, nearest, subDefaults, subScene, type SubState } from "./subsurface.ts";
import { subControls } from "./subsurface-controller.ts";
import { readLogs } from "./subsurface-records.ts";
import { drawSection, slicePainter } from "./subsurface-section.ts";
import { inspectPixels, reviewTexture } from "./vision-inspect.ts";
import { exportTerrain } from "./terrain-export.ts";
import { VisionSession } from "./vision.ts";
import { geologyReader } from "./geology.ts";
import { studyGeology } from "./geology-study.ts";
import { buildTerrainModel } from "./terrain-model.ts";
import { surveyDataset } from "./grade.ts";
import { infer } from "./inference.ts";
import { coverReader } from "./cover.ts";
import { soilReader } from "./soils.ts";
import { loadStudy } from "./study.ts";
import { siteAccess, watchSiteSession } from "./site-request.ts";
import { bindGroundAccess } from "./groundwater-access.ts";
import { evaluate, coverage, routeWater } from "./analysis.ts";
import type { FieldCore, Water, Assessment } from "./analysis.ts";
import { imageCrossings } from "./review.ts";
import { canopy, displayCanopy, defaults, surfaceLayer } from "./paint.ts";
import type { Mode } from "./paint.ts";
import {
  area,
  bounds,
  center,
  emptyEvidence,
  inRing,
  labels,
  locationKey,
  emptyEdits,
  readEdits,
  validPolygon,
  workRings,
} from "./model.ts";
import type { Dataset, Plan, Site, Transform, Edits, Kind, Evidence } from "./model.ts";
import type { XY, Ring, Scene } from "./types.ts";
import { markup, rainfall } from "./view.ts";
import type { Ground, Units, ViewState } from "./view.ts";
import { section } from "./profile.ts";
import { exportReview } from "./export.ts";
import { readOffline, saveOffline } from "./offline.ts";

export { renderLegend, mapLegend } from "./legend.ts";
export { surveyDataset };

// The field map and terrain detail run in separate bundles. Bind their
// service stops to the original survey, including through grade and undo.
type SurveyAccess = StudyServices & { direct: ReturnType<typeof siteAccess> };
const servicesBySurvey = new WeakMap<Dataset, SurveyAccess>();
export function studyServices(dataset?: Dataset): SurveyAccess {
  const survey = surveyDataset(dataset);
  const existing = survey && servicesBySurvey.get(survey);
  if (existing) return existing;
  const services = { sda: {}, terrascope: {}, elevation: {}, direct: siteAccess() };
  if (survey) servicesBySurvey.set(survey, services);
  return services;
}

export { visualOnlyAerial } from "./model.ts";
export * as scene from "./scene.ts";
export { openFlowScenario } from "./flow-scenario.ts";
export { createFlowRenderer } from "./flow-gl.ts";
export { mountFlow, flowTime } from "./flow.ts";
export const offline = readOffline();
interface Bridge {
  demo?: boolean;
  expireSession?: () => void;
  invalidateAtlasOutputs?: () => void;
  localKey: (name: string) => string;
  arInputs: () => ARInputs;
  flowChecks?: () => FlowChecks | undefined;
  localDrawings?: () => import("../shared/schema.ts").ProjectDraft | undefined;
  localDrawingFiles?: () => Record<string, Blob> | undefined;
  root: HTMLElement;
  units: Units;
  ground: Ground;
  simulatedGap?: (x: number, y: number) => boolean;
  core: FieldCore;
  transform: (s: Site) => Transform | null;
  bundled?: Dataset;
  redraw: () => void;
  mapCenter?: () => XY | undefined;
  savedBase?: () => import("./offline.ts").SavedBase;
  regenerate: () => void;
  draw: (spec: {
    label: string;
    min: number;
    max: number;
    initialPoints?: Ring;
    onDone: (points: Ring) => void;
  }) => void;
  restorePlan: () => void;
  preset: (lines: boolean, scene: boolean) => void;
  exploreWell: (at: { lon: number; lat: number; name: string }) => void;
  focus: (point: XY) => void;
}
const id = (name: string) => document.getElementById(name)!;
const click = (name: string) => id(name).click();
const checked = (name: string, value: boolean) => {
  (id(name) as HTMLInputElement).checked = value;
};
export function mount(api: Bridge) {
  const { root, units: u, ground } = api;
  let demo = !!api.demo;
  let services: SurveyAccess;
  let fieldAR: ReturnType<typeof openAR>;
  let site: Site, plan: Plan, transform: Transform | null, edits: Edits, storage: string;
  let sub: SubState,
    atlas = defaultsAtlas(!!offline);
  let gw = groundDefaults(!!offline);
  const groundUI = groundControls({
    root,
    state,
    active: () => active() && maps.mode === "groundwater",
    denied,
    explore: api.exploreWell,
    setProbe: (p) => {
      probe = p;
    },
    render: () => {
      surface = undefined;
      if (enabled) refresh();
    },
  });
  const atlasUI = atlasControls({
    invalidateOutputs: (exportable, id) => {
      // These inspectors can hold their own rendered copy even when the
      // live map is ineligible for print, recording or export.
      fieldAR?.withdrawAtlas(id);
      models.withdrawAtlas(id);
      refreshAfterWithdrawal();
      if (exportable) api.invalidateAtlasOutputs?.();
    },
    denied,
    root,
    state,
    visit,
    pick,
    inspectCenter() {
      const point = api.mapCenter?.();
      if (point) pick(...point);
      else notice("3D camera unavailable. Return to Map or try again.");
    },
    draw: api.draw,
    active: () => active() && maps.mode === "atlas",
    render: (rebuild = true) => {
      surface = undefined;
      refresh(rebuild);
    },
    storm: (amount, hours) => {
      rain = amount;
      sub.tab = "water";
      sub.layer = "storage";
      sub.mode = "surface";
      sub.water = { ...sub.water, durationHours: hours, elapsedMinutes: hours * 60 };
      if (sub.cut === "off") sub.cut = "left";
      if (nearest(sub.section, probe).distance > 1) sub.section = across(site, probe);
      chooseMode("subsurface");
    },
  });
  const logKey = () => "landform-soil-logs-v1:" + storage;
  const controls = subControls({
    root,
    state,
    pick,
    draw: api.draw,
    storage: logKey,
    setRain: (n) => {
      rain = n;
    },
    render: (redraw = true) => {
      surface = undefined;
      refresh(redraw);
    },
  });
  let probe: XY, water: Water | undefined, checks: Assessment | undefined;
  let data: Evidence = emptyEvidence(),
    maps = defaults(),
    rain = 1;
  let shares: ReturnType<typeof coverage> = [],
    surface: ReturnType<typeof surfaceLayer> | undefined;
  let loading: AbortController | undefined,
    pending = 0,
    started = false,
    enabled = false,
    saving = false,
    exporting = false;
  const vision = new VisionSession();
  let replay = false;
  function review(action: string, file?: File) {
    if (!modelImage(site.dataset) || (demo && action !== "example")) return;
    if (pending) return;
    if (vision.controller) return;
    if (action === "prepare" || action === "focus") initialize(atlas, siteFrame(state()));
    const request = vision.handle(
      action,
      site,
      data,
      edits,
      probe,
      (result) => {
        if (result || vision.prepared) watchModelExclusions();
        if (result) {
          data = { ...data, online: result };
          surface = undefined;
          maps.match = false;
          maps.suggestions = true;
          maps.analysisPhoto = result.kind !== "example";
        }
        if (enabled) refresh();
      },
      file,
      () => Object.keys(atlas.layers)
        .filter((id) => permitted(atlas, id, "ai") && !(id === "alphaearth" && atlas.anchor))
        .map((id) => atlas.layers[id]),
    );
    if (maps.mode === "online") input<HTMLElement>(".ls-online")?.scrollIntoView({ block: "start" });
    return request;
  }
  let modelJob: AbortController | undefined,
    analysisError = "";
  let message = "",
    kind: Kind = "parking",
    draft = "";
  let planningArea: Ring[] = [];
  const input = <T extends HTMLElement>(s: string) => root.querySelector<T>(s);
  const active = () => enabled && !root.hidden;
  const panelOnly = () => maps.mode === "subsurface" || maps.mode === "atlas" || maps.mode === "groundwater";
  let modelGaps: AbortSignal | undefined;
  function watchModelExclusions() {
    if (modelGaps) return;
    modelGaps = modelExclusionSignal(originalSatellite(site.dataset));
    modelGaps?.addEventListener("abort", expireEstimates, { once: true });
  }
  function expireEstimates() {
    modelGaps = undefined;
    // A review acquiring fresh detail can itself discover this gap. Drop
    // the earlier estimates and any already prepared or submitted review.
    const estimates = !!data.inference || !!data.online;
    if (!vision.discardStale(site) && !modelJob && !estimates) return;
    // An open viewer can hold its own copy of a surface or review pins.
    // Check its current selection before rebuilding the available choices.
    if (data.online?.points.length) {
      fieldAR?.close();
      models.close();
    } else if (estimates) {
      for (const id of ["ai", "online"]) {
        fieldAR?.withdrawAtlas(id);
        models.withdrawAtlas(id);
      }
    }
    clearEstimates();
    checks = surface = undefined;
    if (estimates) {
      fieldAR?.refresh();
      models.refresh();
    }
    if (enabled && plan) {
      if (root.hidden) rebuild(state());
      refresh();
    }
  }
  function clearInference() {
    modelGaps?.removeEventListener("abort", expireEstimates);
    modelGaps = undefined;
    vision.reset();
    clearEstimates();
  }
  function clearEstimates() {
    modelJob?.abort();
    modelJob = undefined;
    analysisError = "";
    // Replacing the evidence object also invalidates in-flight exports.
    data = { ...data, inference: undefined, online: undefined };
    maps.match = false;
    maps.analysisPhoto = false;
  }
  async function analyze() {
    if (modelJob || pending || !modelImage(site.dataset)) return;
    const job = (modelJob = new AbortController());
    if (!data.photo) watchModelExclusions();
    analysisError = "";
    refresh();
    try {
      const prediction = await infer(site, data, edits, job.signal);
      if (!job.signal.aborted) {
        data = { ...data, inference: prediction };
        surface = undefined;
      }
    } catch (error) {
      if (!job.signal.aborted)
        analysisError = error instanceof Error ? error.message : "Unable to read this image.";
    } finally {
      if (modelJob === job) {
        modelJob = undefined;
        if (enabled) refresh();
      }
    }
  }
  function setSite(next: Site) {
    if (next === site) return;
    models.reset();
    fieldAR?.close();
    clearInference();
    api.restorePlan();
    id("ls-credit").hidden = true;
    // These readings live on the map, outside the inspector we reset below.
    for (const name of ["ss-probe", "atlas-caption", "gw-caption"]) {
      const badge = id(name);
      badge.hidden = true;
      badge.replaceChildren();
    }
    groundUI.reset();
    services = studyServices(next.dataset);
    atlasUI.reset(atlas, services);
    loading?.abort();
    loading = undefined;
    site = next;
    transform = api.transform(site);
    storage = api.localKey(locationKey(site, transform));
    coverJobs = undefined;
    soilJobs = undefined;
    geologyJobs = undefined;
    started = enabled = false;
    pending = 0;
    water = checks = surface = undefined;
    message = draft = "";
    shares = [];
    kind = "parking";
    const saved = offline?.site === site ? offline : null;
    data = saved?.data ?? emptyEvidence();
    edits =
      saved?.edits ??
      (!storage || site.privateProject
        ? (site.projectEdits ?? emptyEdits())
        : readEdits(storage, site.boundary));
    maps = saved?.maps ?? defaults();
    rain = saved?.rain ?? 1;
    const address = site.dataset?.address;
    probe = saved?.probe ?? (address && inRing(address, site.boundary) ? address : center(site.boundary));
    gw = saved?.gw ?? groundDefaults(!!offline || demo);
    bindGroundAccess(gw, services.direct);
    atlas = saved?.atlas ?? defaultsAtlas(!!offline || demo);
    controls.reset(site);
    sub = saved?.sub ?? subDefaults(site, probe, ground);
    if (storage && !saved && !site.privateProject) sub.logs = readLogs(logKey(), site.boundary);
    planningArea = workRings(site.boundary, edits);
    root.replaceChildren();
    if (!root.hidden) placeholder();
    if (saved) {
      shares = coverage(data.cover.classes, site.boundary);
    }
    checked("ls-enabled", false);
  }
  let terrainJob: AbortController | undefined;
  function terrainAnalysis(token: AbortController) {
    terrainJob?.abort();
    const job = (terrainJob = new AbortController());
    const signal = AbortSignal.any([token.signal, job.signal]);
    return buildTerrainModel(site, ground, signal).then(
      (m) => () => {
        if (!signal.aborted) {
          data.terrain = m;
          data.terrainError = undefined;
        }
      },
      () => () => {
        if (!signal.aborted)
          data.terrainError = "Terrain analysis needs a registered grid with enough valid neighboring cells.";
      },
    );
  }
  // Same property and registration. Retain soil observations, mapped inputs
  // and edits without fetching sources again. Invalidate only dependent work.
  function regrade(next: Site) {
    models.reset();
    fieldAR?.close();
    clearInference();
    controls.reset(next);
    if (offline?.site === site) offline.site = next;
    site = next;
    data = { ...data, terrain: undefined, terrainError: undefined };
    checks = surface = undefined;
    if (water) water = routeWater(site, api.core, water.threshold);
    if (started && loading) track(loading, [terrainAnalysis(loading)]);
  }
  let coverJobs: ReturnType<typeof coverReader> | undefined;
  let soilJobs: ReturnType<typeof soilReader> | undefined;
  let geologyJobs: ReturnType<typeof geologyReader> | undefined;
  function load(retry = false) {
    if (started || !site) return;
    started = true;
    const token = new AbortController();
    loading = token;
    const jobs: Promise<() => void>[] = [];
    if (site.dataset && !data.terrain) jobs.push(terrainAnalysis(token));
    if (offline?.site !== site) {
      if (site.dataset && surveyDataset(site.dataset) === api.bundled) {
        jobs.push(
          loadStudy().then((d) => () => {
            data = { ...data, ...d, geology: studyGeology };
          }),
        );
      } else if (!demo && transform && location.protocol !== "file:") {
        watchSiteSession(token.signal, denied);
        const frame = { ...bounds(site.boundary), boundary: site.boundary, ...transform };
        const delays: number[] = [];
        const deferred = (until: number) => delays.push(until);
        coverJobs ??= coverReader(frame, services.direct);
        for (const job of coverJobs(token.signal, deferred))
          jobs.push(
            job.then((c) => () => {
              data.cover = c;
            }),
          );
        soilJobs ??= soilReader(frame, services.sda, services.direct);
        geologyJobs ??= geologyReader(frame, services.direct);
        for (const job of soilJobs(token.signal, deferred))
          jobs.push(
            job.then((next) => () => {
              data.soils = next;
            }),
          );
        for (const job of geologyJobs(token.signal, deferred))
          jobs.push(
            job.then((next) => () => {
              data.geology = next;
            }),
          );
        if (retry && delays.length) {
          const next = Math.min(...delays);
          message = Number.isFinite(next)
            ? "Some sources are limited. Retry after " + new Date(next).toLocaleTimeString() + "."
            : "Some sources require renewed access.";
        } else if (retry && !jobs.length) message = "All available site layers have finished loading.";
        if (retry && jobs.length) clearInference();
      } else
        message = site.dataset
          ? "No online sources for this local grid. Use the terrain and your own outlines."
          : "Simulated terrain. External observations are disabled.";
    }
    pending = 0;
    track(token, jobs);
  }
  function track(token: AbortController, jobs: Promise<() => void>[]) {
    pending += jobs.length;
    for (const job of jobs)
      job
        .then((apply) => {
          if (token.signal.aborted) return;
          const previous = data.cover.classes;
          apply();
          if (data.cover.classes !== previous) shares = coverage(data.cover.classes, site.boundary);
        })
        .catch(() => {
          if (!token.signal.aborted)
            message = "Some sources did not respond. Check Sources & limits or retry.";
        })
        .finally(() => {
          if (token.signal.aborted) return;
          pending--;
          if (!data.points && maps.mode === "cloud") maps.mode = "land";
          checks = surface = undefined;
          if (!pending) {
            fieldAR?.refresh();
            models.refresh();
          }
          if (enabled) refresh();
          if (!pending && replay) {
            replay = false;
            if (enabled && maps.mode === "online" && !edits.patches.length && data.photo)
              void review("example");
          }
        });
  }
  function setThreshold(n: number) {
    if (!Number.isFinite(n) || n <= 0) return;
    water = routeWater(site, api.core, n);
    maps.flow = true;
    checks = surface = undefined;
    refresh();
  }
  function state(): ViewState {
    if (!water) {
      const acres = area(site.boundary) / 43560;
      // Keep small survey windows useful with sub-acre tributaries.
      const threshold = acres < 2 ? 0.01 : acres < 10 ? 0.1 : 1;
      water = routeWater(site, api.core, offline?.threshold ?? threshold);
    }
    checks ??= evaluate(plan, site, data, edits, water, canopy(data, maps));
    const pieces = [
      data.cover.classes ? "Cover" : "",
      data.cover.canopy || data.lidar ? "Canopy" : "",
      data.soils.units.length ? "Soils" : "",
      data.geology?.units.length ? "Geology" : "",
      data.cover.buildings.length ? data.cover.buildings.length + " roofs" : "",
      data.soils.zones.length ? "Flood screening" : "",
    ].filter(Boolean);
    const status = pending
      ? "Reading site layers… " + pieces.join(" · ")
      : message || pieces.join(" · ") || "No mapped layers returned. Check sources.";
    return {
      demo,
      bundledSurvey: !!api.bundled && surveyDataset(site.dataset) === api.bundled,
      site,
      plan,
      data,
      edits,
      maps,
      pending,
      checks,
      water,
      probe,
      ground:
        site.dataset || !api.simulatedGap ? ground : (x, y) => (api.simulatedGap!(x, y) ? NaN : ground(x, y)),
      u,
      transform,
      rain,
      status,
      vision,
      analyzing: !!modelJob,
      analysisError,
      sub,
      gw,
      atlas,
    };
  }
  let logProbe: XY | undefined;
  function rebuild(v: ViewState) {
    if (maps.mode === "online") vision.discardStale(site);
    const box = root.parentElement!,
      scroll = box.scrollTop;
    const current = document.activeElement as HTMLElement | null;
    const selector =
      current && root.contains(current)
        ? ["do", "toggle", "plan", "control", "choose", "edit", "atlas", "gw"].find(
            (k) => k in current.dataset,
          )
        : undefined;
    const open = new Map(
      Array.from(root.querySelectorAll("details")).map((d) => [d.dataset.section, d.open]),
    );
    const note = input<HTMLInputElement>("#ls-note");
    if (note) draft = note.value;
    const log = input<HTMLFormElement>("#ss-log-form");
    // Keep a partially entered interval across layer refreshes at the same point.
    const wellForm = input<HTMLFormElement>("#gw-add");
    const wellFields = wellForm && wellForm.dataset.unit === u.symbol("ft") ? new FormData(wellForm) : null;
    const focusedWell = wellForm?.contains(current) ? current?.getAttribute("name") : null;
    const fields = log && logProbe === v.probe ? new FormData(log) : null;
    const activeField = fields && current && log?.contains(current) ? current.getAttribute("name") : null;
    logProbe = v.probe;
    root.innerHTML = markup(v, shares);
    const nextWell = input<HTMLFormElement>("#gw-add");
    if (nextWell && wellFields)
      wellFields.forEach((value, key) => {
        const el = nextWell.elements.namedItem(key);
        if (el instanceof HTMLInputElement) {
          el.value = String(value);
          if (focusedWell === key) el.focus({ preventScroll: true });
        }
      });
    if (maps.mode === "subsurface") {
      controls.decorate();
      const next = input<HTMLFormElement>("#ss-log-form");
      if (next && fields)
        fields.forEach((value, key) => {
          const field = next.elements.namedItem(key);
          if (field instanceof HTMLInputElement || field instanceof HTMLSelectElement)
            field.value = String(value);
        });
      if (activeField)
        next
          ?.querySelector<HTMLElement>(`[name="${CSS.escape(activeField)}"]`)
          ?.focus({ preventScroll: true });
      const diagram = input<HTMLCanvasElement>("#ss-section");
      if (diagram) drawSection(diagram, v);
    }
    for (const d of root.querySelectorAll("details"))
      if (open.has(d.dataset.section)) d.open = !!open.get(d.dataset.section);
    const material = input<HTMLSelectElement>('[data-choose="material"]');
    if (material) material.value = kind;
    const nextNote = input<HTMLInputElement>("#ls-note");
    if (nextNote) {
      nextNote.value = draft;
      if (note && note === current) {
        nextNote.focus({ preventScroll: true });
        nextNote.setSelectionRange(note.selectionStart, note.selectionEnd);
      }
    }
    if (offline || demo) {
      for (const el of root.querySelectorAll<HTMLElement>('[data-do="address"],[data-do="retry"]'))
        el.hidden = true;
    }
    const save = input<HTMLButtonElement>("#ls-save");
    const gis = input<HTMLButtonElement>('[data-do="terrain-export"]');
    if (gis) gis.disabled = exporting;
    if (save)
      save.disabled =
        saving || gw.pending || !!atlas.pending.length || !!pending || !!modelJob || !!vision.controller;
    if (selector && current)
      input<HTMLElement>("[data-" + selector + '="' + CSS.escape(current.dataset[selector]!) + '"]')?.focus({
        preventScroll: true,
      });
    box.scrollTop = scroll;
    const windowCanvas = input<HTMLCanvasElement>("#ls-pixels");
    if (windowCanvas && data.online) inspectPixels(windowCanvas, data.online, probe);
    const slice = input<HTMLCanvasElement>("#ls-section");
    if (slice) section(slice, v, pickSection);
  }
  // The field sheet has a separate SVG and key. Read the same permitted
  // completed layers for both, without modifying the interactive comparison.
  function printState() {
    const v = state();
    if (maps.mode !== "atlas") return v;
    return { ...v, atlas: atlasFor({ ...v.atlas, pending: [] }, "export") };
  }
  function refresh(render = true) {
    const caption = id("atlas-caption");
    caption.hidden = !active() || !plan || maps.mode !== "atlas";
    const hud = id("gw-caption");
    hud.hidden = !active() || !plan || maps.mode !== "groundwater";
    const badge = id("ss-probe");
    badge.hidden = !active() || !plan || maps.mode !== "subsurface";
    if (enabled && plan) {
      id("ls-credit").hidden = !data.cover.sources.some((s) => s.label === "OpenFreeMap");
      const v = state();
      if (!caption.hidden) caption.innerHTML = atlasCaption(v);
      if (!hud.hidden) hud.innerHTML = groundCaption(v);
      if (!badge.hidden) badge.innerHTML = subBadge(v);
      if (render && !root.hidden) rebuild(v);
      surface ??= surfaceLayer(
        site,
        data,
        maps,
        edits,
        v.water,
        v.checks,
        probe,
        maps.mode === "groundwater"
          ? groundPainter(gw)
          : maps.mode === "subsurface"
            ? slicePainter(v)
            : maps.mode === "atlas"
              ? atlasPainter(v)
              : undefined,
        maps.mode === "atlas" && (!render || atlasImagery(atlas)),
      );
    }
    api.redraw();
  }
  function notice(s: string) {
    message = s;
    const el = input(".ls-status");
    if (el) {
      el.textContent = s;
      if (maps.mode === "subsurface" || maps.mode === "atlas") el.hidden = !s;
    }
  }
  function store(next: Edits, regen = false) {
    try {
      const rings = workRings(site.boundary, next);
      if (!rings.length) throw Error();
      planningArea = rings;
    } catch {
      notice("Exclusions would remove the whole field. Adjust the outline.");
      return;
    }
    if (edits.patches !== next.patches) clearInference();
    edits = next;
    message = "";
    checks = surface = undefined;
    try {
      if (!demo && storage && !site.privateProject) localStorage.setItem(storage, JSON.stringify(edits));
    } catch {
      message = "Local storage unavailable. Edits last until closing the page.";
    }
    if (regen) api.regenerate();
    else refresh();
  }
  function placeholder() {
    root.innerHTML =
      '<div class="ls-head"><h2>Landscape</h2></div><p>Compare terrain, surface cover, soil and drainage for this area.</p><button data-do="resume">Show landscape</button>';
  }
  function config(on: boolean) {
    enabled = on;
    checked("ls-enabled", on);
    if (on) {
      load();
      refresh();
    } else {
      modelJob?.abort();
      modelJob = undefined;
      vision.cancel();
      id("ls-credit").hidden = true;
      id("ss-probe").hidden = true;
      id("gw-caption").hidden = true;
      id("atlas-caption").hidden = true;
      atlasUI.pause(atlas);
      controls.cancel();
      api.restorePlan();
      surface = undefined;
      api.redraw();
      placeholder();
    }
  }
  function chooseMode(mode: Mode) {
    const showLines = mode === "passes";
    maps = {
      ...defaults(),
      mode,
      analysisPhoto: mode === "online" && !!data.online && data.online.kind !== "example",
      chm: maps.chm,
      roofs: mode === "land" || mode === "cover",
      trees: mode === "land",
      surfaces: mode === "cover",
      flow: showLines || mode === "water" || (mode === "atlas" && atlas.lens === "water"),
      flood: mode === "water" || mode === "soil",
      checks: showLines,
      reference: showLines && !!data.reference,
    };
    surface = undefined;
    if (mode === "subsurface") sub.error = "";
    else controls.cancel();
    atlasUI.pause(atlas);
    if (mode === "atlas") {
      maps.roofs = maps.trees = atlas.lens === "plant";
      atlasUI.enter();
    }
    if (mode === "groundwater") groundUI.enter();
    api.preset(
      showLines,
      mode === "groundwater" ||
        mode === "land" ||
        mode === "cloud" ||
        mode === "subsurface" ||
        mode === "atlas",
    );
    refresh();
    const editor = input<HTMLDetailsElement>('[data-section="edits"]');
    if (editor && mode === "cover") editor.open = true;
    root.parentElement!.scrollTop = 0;
  }
  function pickSection(x: number, y: number) {
    pick(x, y, true);
  }
  function pick(x: number, y: number, fromSection = false) {
    if (!active() || !inRing([x, y], site.boundary)) {
      notice("Choose a point inside the study area.");
      return;
    }
    if (maps.mode === "subsurface") {
      sub.error = "";
      sub.componentKey = "";
      surface = undefined;
    }
    if (maps.mode === "groundwater" && groundUI.pick([x, y])) return;
    probe = [x, y];
    message = "";
    if (maps.trace || maps.mode === "atlas") surface = undefined;
    refresh();
    if (fromSection) return;
    if (maps.mode === "online")
      input<HTMLElement>('.ls-check button[aria-pressed="true"]')?.parentElement?.scrollIntoView({
        block: "nearest",
      });
    if (maps.mode === "passes") input<HTMLElement>(".ls-location")?.scrollIntoView({ block: "nearest" });
  }
  function visit(p?: XY) {
    if (!p || !inRing(p, site.boundary)) {
      notice("That feature is outside the study outline.");
      return;
    }
    pick(...p);
    api.focus(p);
  }
  function place(raw: string) {
    const [what, k] = raw.split(":"),
      i = Number(k);
    switch (what) {
      case "center":
        return visit(center(site.boundary));
      case "address":
        return visit(site.dataset?.address);
      case "example":
        return visit(center(data.examples[i].ring));
      case "patch":
        return visit(center(edits.patches[i].ring));
      case "mark":
        return visit(edits.marks[i].point);
      case "reference":
        maps.reference = true;
        surface = undefined;
        return visit(data.reference?.[30]);
      case "roof":
        return visit(center(data.cover.buildings[0].rings[0]));
      case "soil":
        return visit(center(data.soils.units[i].rings[0]));
    }
  }
  function draw(type: "field" | Kind, at = -1) {
    const name = type === "field" ? "Working field" : labels[type];
    if (type !== "field" && at < 0 && edits.patches.length >= 60) {
      notice("This study has 60 outlines. Remove one to add another.");
      return;
    }
    const selected = type === "field" ? edits.field : edits.patches[at]?.ring;
    const before = site;
    api.draw({
      label: name,
      min: 3,
      max: 150,
      initialPoints: selected,
      onDone: (r) => {
        if (before !== site) return;
        if (!validPolygon(r, site.boundary)) {
          notice("Draw a simple polygon inside the study outline. Its edges cannot cross.");
          return;
        }
        if (type === "field") store({ ...edits, field: r }, true);
        else {
          const patches = edits.patches.slice();
          patches[at < 0 ? patches.length : at] = { kind: type, name, ring: r };
          store({ ...edits, patches }, true);
        }
      },
    });
  }
  root.addEventListener("change", (event) => {
    const el = event.target as HTMLInputElement;
    const { toggle, choose, plan: parameter, control, edit } = el.dataset;
    if (maps.mode === "groundwater" && groundUI.change(el)) return;
    if (maps.mode === "atlas" && atlasUI.change(el)) return;
    if (maps.mode === "subsurface" && controls.change(el)) return;
    if (el.id === "ls-import-review") {
      const file = el.files?.[0];
      if (file) void review("file", file);
      return;
    }
    if (toggle) {
      maps = { ...maps, [toggle]: el.checked };
      if (toggle === "match" && el.checked) maps.trees = true;
      if (toggle === "trees" && !el.checked) maps.match = false;
      surface = undefined;
      refresh();
    } else if (choose === "place") place(el.value);
    else if (choose === "canopy") {
      maps.chm = el.value === "chm";
      maps.trees = true;
      checks = surface = undefined;
      refresh();
    } else if (choose === "material") kind = el.value as Kind;
    else if (choose === "threshold") {
      setThreshold(+el.value);
    } else if (parameter) {
      const original = id("plan-" + parameter) as HTMLSelectElement;
      original.value = el.value;
      original.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (edit === "exclude")
      store({ ...edits, controls: { ...edits.controls, exclude: el.checked } }, true);
    else if (control) {
      if (!el.validity.valid || el.value === "") {
        notice("Enter a valid non-negative distance.");
        return;
      }
      store({ ...edits, controls: { ...edits.controls, [control]: el.valueAsNumber / u.factor("ft") } });
    }
  });
  root.addEventListener("input", (event) => {
    const el = event.target as HTMLInputElement;
    if (maps.mode === "subsurface") {
      controls.input(el);
      return;
    }
    if (maps.mode === "atlas") return atlasUI.input(el);
    if (el.id !== "ls-rain") return;
    rain = el.valueAsNumber;
    id("ls-depth").textContent = u.format(rain, "in", 2);
    id("ls-gross").innerHTML = rainfall(edits.patches.slice().reverse().concat(data.examples), site, rain, u);
  });
  root.addEventListener("click", async (event) => {
    const target = event.target as HTMLElement;
    if (maps.mode === "groundwater" && groundUI.click(event)) return;
    if (maps.mode === "atlas" && atlasUI.click(event)) return;
    if (maps.mode === "subsurface" && controls.click(event)) return;
    if (target.id === "ls-section") {
      const rect = target.getBoundingClientRect(),
        b = bounds(site.boundary);
      return pickSection(b.left + b.width * ((event.clientX - rect.left - 44) / (rect.width - 50)), probe[1]);
    }
    const button = target.closest("button");
    if (!button?.dataset.do) return;
    const [act, p, i] = button.dataset.do.split(":");
    switch (act) {
      case "flow-model":
        return showModel(p === "probe" ? "probe" : "longest");
      case "model":
        return openModel();
      case "mode":
        if (p === "subsurface" && i === "probe") {
          // The comparison link should expose the selected ground on the cut face.
          // Preserve a custom A–B if the probe is already on it.
          if (nearest(sub.section, probe).distance > 1) sub.section = across(site, probe);
          sub.mode = "surface";
          if (sub.cut === "off") sub.cut = "left";
          sub.tab = "soil";
          sub.componentKey = "";
          sub.layer = "texture";
        }
        return chooseMode(p as Mode);
      case "vision":
        return review(p);
      case "vision-new":
        input<HTMLElement>('[data-do="vision:prepare"]')?.focus();
        input<HTMLElement>("#ls-new-review")?.scrollIntoView({ block: "start" });
        return;
      case "vision-cancel":
        vision.cancel();
        return refresh();
      case "vision-discard":
        vision.reset();
        return refresh();
      case "vision-reset":
        vision.reset();
        data = { ...data, online: undefined };
        maps.match = false;
        surface = undefined;
        return refresh();
      case "vision-job":
        vision.download();
        if (!vision.prepared) refresh();
        return;
      case "vision-import":
        return click("ls-import-review");
      case "vision-hit":
        return visit(data.online?.points[+p]);
      case "geology-point":
        return visit(data.geology?.point?.xy);
      case "review":
        return chooseMode("ai");
      case "analyze":
        return analyze();
      case "address":
        return click("explorer-button");
      case "field":
        return draw("field");
      case "avoid":
        return draw("avoid");
      case "draw":
        return draw(kind);
      case "edit":
        return draw(edits.patches[+p].kind, +p);
      case "beds":
        return store({ ...edits, field: data.examples.find((a) => a.name === "Curved beds")?.ring }, true);
      case "unfield":
        return store({ ...edits, field: undefined }, true);
      case "remove":
        return store({ ...edits, patches: edits.patches.filter((_, i) => i !== +p) }, true);
      case "go":
        return place(p + ":" + i);
      case "ai-check":
        maps.flow = true;
        surface = undefined;
        return visit(water && imageCrossings(data, water, maps.mode)[+p]?.point);
      case "hit":
        return visit(checks?.checks[+p]?.point);
      case "line": {
        const line = [...plan.keylines, ...plan.guides, ...plan.graded].find((r) => r.id === p);
        const pt = line?.points[Math.floor(line.points.length / 2)];
        const hit = checks?.results.find((r) => r.id === p)?.hits[0];
        if (hit) {
          visit(hit.point);
          notice(
            p +
              " crossing · " +
              u.format(hit.acres, "acres", 1) +
              " upstream" +
              (hit.partial ? " · partial catchment at grid edge" : ""),
          );
        } else if (pt) visit([pt.x, pt.y]);
        return;
      }
      case "note": {
        const input = id("ls-note") as HTMLInputElement;
        const label = input.value.trim();
        if (!label || edits.marks.length >= 150) {
          notice("Enter an observation. Each study holds up to 150.");
          return;
        }
        draft = input.value = "";
        return store({
          ...edits,
          marks: [...edits.marks, { point: probe, label, date: new Date().toISOString() }],
        });
      }
      case "forget":
        return store({ ...edits, marks: edits.marks.filter((_, i) => i !== +p) });
      case "storm": {
        click("atlas-field-tab");
        click("ft-tab-drainage");
        const controls = document.querySelector<HTMLDetailsElement>("[data-storm-controls]")!;
        controls.open = true;
        controls.querySelector("summary")?.focus();
        return;
      }
      case "plan":
        click("mobile-editor");
        return;
      case "clear":
        return config(false);
      case "resume":
        return config(true);
      case "retry":
        loading?.abort();
        started = false;
        message = "";
        checks = surface = undefined;
        load(true);
        refresh();
        return;
      case "terrain-export": {
        if (exporting || !data.terrain) return;
        exporting = true;
        button.disabled = true;
        const evidence = data;
        const current = () => data === evidence;
        try {
          await exportTerrain(site, data, current);
        } catch {
          if (current()) notice("Could not export this grid. Try a smaller area.");
        } finally {
          exporting = false;
          refresh();
        }
        return;
      }
      case "export":
        return exportReview(state());
      case "save": {
        if (pending || saving || modelJob || vision.controller || gw.pending || atlas.pending.length) return;
        const prev = site;
        saving = button.disabled = true;
        notice("Preparing the offline study…");
        try {
          initialize(atlas, siteFrame(state()));
          const drawings = api.localDrawings?.();
          const evidence = data,
            generation = atlas,
            demoAtStart = demo;
          const missing = excluded(atlas, "offline");
          const original = surveyDataset(site.dataset);
          if (original?.aerialClipped) missing.unshift("original imagery (coverage changed)");
          else if (original?.aerialMaskUnknown) missing.unshift("original imagery (coverage mask unavailable)");
          await saveOffline(
            state(),
            drawings,
            drawings && api.localDrawingFiles?.(),
            () =>
              site === prev &&
              data === evidence &&
              atlas === generation &&
              !atlas.pending.length &&
              demoAtStart === demo,
            api.savedBase?.(),
          );
          if (site === prev && missing.length) {
            notice("Study saved. Excluded from this copy · " + missing.join(", ") + ".");
            return;
          }
          if (site === prev) notice("Study saved. Open the downloaded file offline.");
        } catch (error) {
          if (site === prev) notice(error instanceof Error ? error.message : "Could not save the study.");
        } finally {
          saving = button.disabled = false;
          const save = input<HTMLButtonElement>("#ls-save");
          if (save) save.disabled = !!pending || !!modelJob || !!vision.controller;
        }
      }
    }
  });
  id("ls-enabled").onchange = (event) => config((event.target as HTMLInputElement).checked);
  id("atlas-landscape-tab").addEventListener("click", () => {
    if (!enabled) config(true);
  });
  const models = siteModel({
    setThreshold,
    state,
    flowActions: {
      checks: api.flowChecks,
      showOnMap(point) {
        if (!tracePointOnStudy(point, site.boundary)) return;
        click("view-map");
        click("atlas-landscape-tab");
        probe = [...point];
        chooseMode("water");
        api.focus(probe);
        id("map").focus({ preventScroll: true });
      },
    },
    inputs: api.arInputs,
    offline: !!offline,
    visit(to, surface, overlay) {
      if (to === "field") return openField(surface, overlay);
      if (to === "dem") return click("import-button");
      if (to === "outline") {
        click("custom-button");
        return click("import-field-outline");
      }
      if (to === "review") {
        click("view-terrain");
        click("atlas-landscape-tab");
        chooseMode("online");
        return;
      }
      if (to === "notes") {
        click("atlas-landscape-tab");
        if (!input("#ls-note")) chooseMode("land");
        const marks = input<HTMLDetailsElement>('[data-section="marks"]');
        if (marks) marks.open = true;
        input<HTMLInputElement>("#ls-note")?.focus();
        return;
      }
      click(to === "atlas" ? "open-atlas" : "open-landscape");
    },
  });
  function openField(surface?: string, overlay?: string) {
    if (!site || !plan || fieldAR || (id("view-ar") as HTMLButtonElement).disabled) return;
    if (!site.dataset?.localImport) load();
    initialize(atlas, siteFrame(state()));
    fieldAR = openAR(
      state,
      api.arInputs(),
      () => {
        fieldAR = undefined;
      },
      api.localKey("profile") || "guest",
      { openModel, surface, overlay },
    );
  }
  function openModel() {
    showModel();
  }
  function showModel(start?: TraceStart, forceStudy = false) {
    if (!site || !plan || fieldAR) return;
    // Only hydrate packaged evidence here. Live layers are loaded by their
    // existing surfaces and never as a side effect of opening a capture.
    if (site.dataset && surveyDataset(site.dataset) === api.bundled) load();
    initialize(atlas, siteFrame(state()));
    models.open(start, forceStudy);
  }
  id("open-site-model").onclick = openModel;
  id("open-atlas").onclick = () => {
    click("atlas-landscape-tab");
    chooseMode("atlas");
  };
  id("open-landscape").onclick = () => {
    click("atlas-landscape-tab");
    chooseMode("land");
  };
  function suspendLive() {
    if (offline || demo) return;
    demo = gw.offline = atlas.offline = true;
    // Cover, soils and geology share this token. Leave packaged studies
    // loading normally and keep a fresh token for local regrading.
    if (loading && coverJobs) {
      loading.abort();
      loading = new AbortController();
      pending = 0;
    }
    groundUI.reset();
    gw.pending = false;
    controls.cancel();
    if (enabled && plan) rebuild(state());
  }
  function denied() {
    suspendLive();
    clearInference();
    fieldAR?.close();
    models.reset();
    if (api.expireSession) api.expireSession();
    else discardLiveAtlas();
  }
  function discardLiveAtlas() {
    if (!atlasUI.discardLive(atlas)) return false;
    refreshAfterWithdrawal();
    return true;
  }
  function refreshAfterWithdrawal() {
    id("atlas-caption").replaceChildren();
    const staleReview = vision.discardStale(site);
    if (enabled && plan && (maps.mode === "atlas" || (staleReview && maps.mode === "online"))) {
      surface = undefined;
      // Info can hide the inspector with previous dates and charts intact.
      if (root.hidden) rebuild(state());
      refresh();
    }
  }
  let wasHidden = root.hidden;
  const refreshTab = () => {
    if (wasHidden === root.hidden) return;
    wasHidden = root.hidden;
    if (root.hidden) {
      id("atlas-caption").hidden = true;
      id("gw-caption").hidden = true;
      atlasUI.pause(atlas);
      // A pending refresh may replace or revoke any Atlas layer while hidden.
      // Recompose both views from the remaining layers when the tab returns.
      if (maps.mode === "atlas") surface = undefined;
      id("ss-probe").hidden = true;
      controls.cancel();
      api.restorePlan();
    }
    if (!root.hidden && !enabled) config(true);
    else if (!root.hidden && enabled) refresh();
    else api.redraw();
  };
  new MutationObserver(refreshTab).observe(root, { attributes: true, attributeFilter: ["hidden"] });
  new ResizeObserver(() => {
    const s = input<HTMLCanvasElement>("#ls-section");
    if (s && active() && water && checks) section(s, state(), pickSection);
    const subGraph = input<HTMLCanvasElement>("#ss-section");
    if (subGraph && active() && water && checks) drawSection(subGraph, state());
  }).observe(root);
  return {
    setSite,
    showingStudyImagery() {
      return active() && maps.mode === "atlas" && atlasImagery(atlas);
    },
    restrictedAtlasOverlay() {
      // Capture includes all painted layers, even when another source owns
      // the timeline. Keep the underlying relief or original photo unchanged.
      return active() && maps.mode === "atlas" && (atlasImagery(atlas) ||
        atlas.visible.some(id => atlas.layers[id] && !permitted(atlas, id, "export")));
    },
    studyImageryCredit() {
      return active() && maps.mode === "atlas" && atlasImagery(atlas) ? atlasImageryCredit(atlas) : undefined;
    },
    discardLiveAtlas,
    suspendLive,
    resumeLive() {
      if (offline || !demo) return;
      // The same profile was confirmed. Keep unsaved edits and let the
      // user retry interrupted reads without replaying a previous lookup.
      demo = gw.offline = atlas.offline = false;
      if (enabled && plan) rebuild(state());
    },
    clearStudyImagery() {
      if (!atlasImagery(atlas)) return;
      atlasUI.pause(atlas);
      clearAtlasImagery(atlas);
      surface = undefined;
    },
    revokeImagery(accessLost = false) {
      if (accessLost) {
        // Closing also withdraws private comparison dialogs and pending
        // decodes. Keep unrelated local scenes and drafts until a site reset.
        fieldAR?.close();
        models.close();
      }
      const reviewing = maps.mode === "ai" || maps.mode === "online";
      const hadResults = !!data.online || !!data.inference;
      clearInference();
      replay = false;
      if (!reviewing && !hadResults) return;
      checks = surface = undefined;
      if (reviewing) maps.mode = "land";
      // The review JPEG and the rendered map are separate copies. Clear
      // both immediately, including while Info hides the Landscape panel.
      if (enabled && plan && !panelOnly()) {
        rebuild(state());
        refresh(false);
      }
    },
    imageryChanged() {
      atlasUI.imageryChanged(atlas, site);
      surface = undefined;
      if (active()) refresh();
    },
    regrade,
    enableLive() {
      if (offline || !demo) return;
      const resumeModel = models.isOpen();
      models.reset();
      demo = gw.offline = atlas.offline = false;
      storage = api.localKey(locationKey(site, transform));
      edits = readEdits(storage, site.boundary);
      sub.logs = readLogs(logKey(), site.boundary);
      planningArea = workRings(site.boundary, edits);
      checks = surface = undefined;
      api.regenerate();
      if (enabled) refresh();
      if (resumeModel) openModel();
    },
    projectSaved() {
      if (active() && maps.mode === "atlas" && atlas.id === "gridmet") refresh();
    },
    projectInput() {
      const view = state();
      // Room annotations are authorized separately and must never enter a saved scene.
      const extras = { ...api.arInputs() };
      delete extras.sharedMarks;
      return { view, extras };
    },
    sessionMarks(active: boolean) {
      if (!active) fieldAR?.close();
      else fieldAR?.updateSharedMarks(api.arInputs().sharedMarks ?? []);
      models.refresh(true);
    },
    model: openModel,
    tabletop: () => showModel(undefined, true),
    ar: openField,
    config,
    pick,
    active,
    open(panel: Mode = "land") {
      replay = panel === "online";
      click("atlas-landscape-tab");
      chooseMode(panel);
    },
    setPlan(next: Plan) {
      plan = next;
      checks = undefined;
      if (maps.checks || maps.flow) surface = undefined;
      if (enabled) refresh();
      const text = id("ls-plan-note");
      text.hidden = !edits.field && !edits.patches.some((p) => p.kind === "avoid" || edits.controls.exclude);
      text.textContent =
        "Scanning your working field with exclusions applied. Edit the outline in Landscape → Lines.";
    },
    planningArea: () => planningArea,
    usesStudyDrainage: () => enabled && (maps.mode === "water" || maps.flow),
    getFlowLinks: () =>
      enabled && (maps.mode !== "atlas" || active()) && maps.flow && water ? water.links : null,
    getCrossings: () =>
      enabled && (maps.mode !== "atlas" || active()) && maps.flow ? surface?.crossings : undefined,
    focus: () => (active() ? { x: probe[0], y: probe[1] } : null),
    legend(flat: boolean, print = false, showFlow = true, display: StudyDisplay = {}) {
      if (!enabled || !surface || (panelOnly() && !active())) return [];
      return studyLegend(print ? printState() : state(), flat, true, {
        ...display,
        print,
        showFlow,
        imageHits: surface.imageHits,
      });
    },
    map(svg: SVGElement, printFlow = false) {
      if (panelOnly() && (!active() || svg.hasAttribute("hidden"))) {
        svg.querySelector("[data-landscape]")?.remove();
        return;
      }
      if (enabled && surface && maps.mode === "atlas" && svg.id === "sheet-map") {
        const v = printState();
        surfaceLayer(site, data, maps, edits, v.water, v.checks, probe, atlasPainter(v)).map(svg, printFlow);
        return v.atlas.notice;
      }
      if (enabled && surface) surface.map(svg, printFlow);
      else svg.querySelector("[data-landscape]")?.remove();
      return undefined;
    },
    texture: (base?: HTMLCanvasElement) =>
      enabled && surface && (!panelOnly() || active()) ? surface.texture(base) : base,
    scene(): Scene | undefined {
      if (!enabled) return;
      if (maps.mode === "subsurface" && active() && site && plan)
        return { subsurface: subScene(state(), controls.pick3d) };
      if (maps.mode === "groundwater")
        return active()
          ? { groundwater: groundScene(gw, u.isMetric(), groundUI.choose), onPick: pick }
          : undefined;
      if (maps.mode === "atlas" && !active()) return;
      const cloud = maps.mode === "cloud";
      return {
        proposal: maps.mode === "atlas" && plan ? proposed(state())?.trees : undefined,
        canopy: maps.trees && !cloud ? displayCanopy(data, maps) : undefined,
        buildings: maps.roofs && !cloud ? data.cover.buildings : undefined,
        points: cloud ? data.points : undefined,
        review:
          maps.mode === "online" && data.online
            ? reviewTexture(data.online, maps.analysisPhoto, maps.suggestions)
            : undefined,
        reviewPins: maps.mode === "online" ? data.online?.points : undefined,
        onPick: active() ? pick : undefined,
      };
    },
  };
}

export { connectWorkspace, plotRoom } from "./project-bridge.ts";

export { maxLiveSketch } from "../shared/live.ts";
export { editTools, outline as editOutline, sampleDrawing } from "./edit-tools.ts";

import { retryWatershed } from "./atlas-vectors.ts";
import { atlasFor, permitted, regionalAvailability } from "./evidence.ts";
import {
  initialize,
  provider,
  siteFrame,
  frames,
  menus,
  isSpatial,
  nearestFeature,
  sources,
  sampleLine,
  strongest,
  stormChoice,
  proposed,
  type Lens,
  type AtlasState,
} from "./atlas.ts";
import { embeddingLayer, type Embeddings } from "./atlas-embeddings.ts";
import { importAtlas } from "./atlas-import.ts";
import { signals } from "./atlas-signals.ts";
import { cropHistory, loadCrop, timelineDate } from "./atlas-crops.ts";
import { invalidatesLayer, landCoverYears } from "./atlas-annual.ts";
import {
  atlasImagery,
  clearAtlasImagery,
  imageReview,
  releaseAtlasImages,
  startAtlasImagery,
  syncAtlasImagery,
} from "./atlas-imagery.ts";
import { previewArea, resetArea, useArea } from "./atlas-imagery-area.ts";
import { areaStatus } from "./atlas-imagery-view.ts";
import { ProviderError, requestScope, watershedRefusal, type StudyServices } from "../shared/evidence/transport.ts";
import type { ViewState } from "./view.ts";
import type { Ring, XY } from "./types.ts";
import { center, inRing, type Site } from "./model.ts";
import type { AtlasLayer } from "../shared/providers/atlas-contract.ts";

export function atlasControls(api: {
  root: HTMLElement;
  state: () => ViewState;
  render: (rebuild?: boolean) => void;
  active: () => boolean;
  denied: () => void;
  invalidateOutputs?: (exportable: boolean, id: string) => void;
  storm: (rain: number, hours: number) => void;
  visit: (p: XY) => void;
  pick: (x: number, y: number) => void;
  inspectCenter: () => void;
  draw: (spec: {
    label: string;
    min: number;
    max: number;
    initialPoints?: Ring;
    onDone: (p: Ring) => void;
  }) => void;
}) {
  let survey: StudyServices | undefined;
  let study = new AbortController(),
    task = requestScope(study.signal),
    timer: number | undefined,
    preview = 0,
    nextHistoryPaint = 0;
  // These two range readers bypass the Atlas GET queue. Carry their
  // refusals and cooldowns across cancellation within the same study.
  const rangeStops = new Map<string, ProviderError>();
  const state = () => api.state().atlas;
  const top = () => {
    api.root.parentElement!.scrollTop = 0;
  };
  function pause(a?: AtlasState) {
    cancelAnimationFrame(preview);
    clearInterval(timer);
    timer = undefined;
    if (a) {
      a.playing = false;
      const review = imageReview(a);
      if (review) review.playing = false;
    }
  }
  function imageryChanged(a: AtlasState, site: Site) {
    syncAtlasImagery(a, site);
    if (api.root.querySelector(".pa-imagery") && !imageReview(a)?.playing) pause(a);
    if (api.root.hidden && !atlasImagery(a)) {
      // A hidden inspector isn't rebuilt until the user comes back.
      api.root.querySelector(".pa-imagery")?.remove();
      api.root.querySelector('[data-atlas="id"] option[value="imagery"]')?.remove();
      document.getElementById("atlas-caption")?.replaceChildren();
    }
  }
  const reset = (a?: AtlasState, shared?: StudyServices) => {
    pause(a);
    if (a) clearAtlasImagery(a);
    cancelAnimationFrame(nextHistoryPaint);
    nextHistoryPaint = 0;
    // Applying an outline keeps the same survey. Cancel
    // the old shape's reads without renewing supplier access or quotas.
    if (shared && shared === survey) {
      task.abort();
    } else {
      study.abort();
      rangeStops.clear();
      study = new AbortController();
      survey = shared;
    }
    task = requestScope(study.signal, shared);
  };
  function cancel(a: AtlasState) {
    task.abort();
    task = requestScope(study.signal);
    cancelAnimationFrame(nextHistoryPaint);
    nextHistoryPaint = 0;
    delete a.nlcdProgress;
    a.pending = [];
  }
  function removeLive(a: AtlasState, id: string) {
    delete a.layers[id];
    delete a.origin[id];
    a.visible = a.visible.filter((name) => name !== id);
    if (id === "alphaearth") a.pack = a.anchor = undefined;
    if (a.id === id && !atlasImagery(a)) {
      pause(a);
      resetArea(a);
      a.pin = -1;
      a.index = 0;
    }
  }
  function discardLive(a: AtlasState) {
    const live = Object.keys(a.origin).filter((id) => a.origin[id] === "live");
    if (!live.length && !a.pending.length) return false;
    // Stop callbacks, including partial annual history, without resetting
    // the study's service refusals, cooldowns or byte limits.
    cancel(a);
    for (const id of live) removeLive(a, id);
    a.report = "";
    a.notice = a.offline ? "" : "Live maps were cleared. Load a source to see it again.";
    return true;
  }
  function activate(a: AtlasState, id: string) {
    clearAtlasImagery(a);
    a.id = id;
    a.index = Math.max(0, frames(a).length - 1);
    a.pin = -1;
    a.notice = "";
    a.report = "";
    if (isSpatial(a.layers[id])) {
      const visible = a.visible.filter((k) => k !== id && !a.layers[k]?.frames?.some((f) => f.grid));
      a.visible = [id, ...visible];
    }
  }
  function enter() {
    const v = api.state(),
      a = v.atlas;
    initialize(a, siteFrame(v));
    if (
      !a.layers[a.id] &&
      a.lens === "water" &&
      siteFrame(v) &&
      !a.offline &&
      /^https?:$/.test(location.protocol)
    ) {
      for (const id of ["usgs3dhp", "nwi", "barriers"]) if (!a.layers[id]) void request(id);
    }
  }
  function switchLens(lens: Lens, id = menus[lens][0]) {
    const v = api.state(),
      a = v.atlas;
    pause(a);
    clearAtlasImagery(a);
    a.lens = lens;
    if (lens !== "sources") {
      a.visible = (
        {
          water: ["nwi", "usgs3dhp", "barriers"],
          field: ["csb"],
          climate: ["usgs3dhp", "nwi"],
          plant: ["nwi"],
          wildlife: ["nwi"],
          model: [],
        } as Record<string, string[]>
      )[lens];
      v.maps.flow = lens === "water";
      v.maps.trees = lens === "plant";
      v.maps.roofs = lens === "plant";
      v.maps.flood = false;
      activate(a, id);
    }
    api.render();
    top();
  }
  async function request(id: string, { file, mode }: { file?: File; mode?: "history" | "watershed" } = {}) {
    const history = mode === "history";
    const v = api.state(),
      { atlas: a, site, transform } = v,
      f = siteFrame(v),
      { signal } = task;
    if (v.demo || !f || a.pending.includes(id)) return;
    // Both operations would contact the refused supplement. A stale
    // control may still fire after the valid primary has been displayed.
    if (id === "hydrobasins" && watershedRefusal(signal)) return;
    const year = a.nlcdYear ?? landCoverYears[0];
    const previous = a.origin.nlcd === "live" ? a.layers.nlcd : undefined;
    if (history && !previous?.frames?.some((f) => f.annual?.verifiedYear)) return;
    // Grading replaces the site but preserves the Atlas and its requests.
    // Only the original site can accept data. A refusal still applies to
    // the retained layer until the request or the whole Atlas is retired.
    const sameAtlas = () => !signal.aborted && state() === a;
    const current = () => {
      if (signal.aborted) return false;
      const now = api.state();
      return (
        now.atlas === a &&
        now.site === site &&
        now.site.boundary === f.boundary &&
        now.transform === transform &&
        !now.demo
      );
    };
    let withdrawnExportable: boolean | undefined;
    a.pending.push(id);
    delete a.errors[id];
    api.render();
    // The selected and pinned objects belong to the old order. Resolve their
    // positions in the new order without activating a layer on every arrival.
    function commit(layer: AtlasLayer, pack?: Embeddings) {
      if (!current()) return;
      const old = frames(a),
        selected = old[a.index],
        pinned = old[a.pin];
      a.layers[id] = layer;
      a.origin[id] = file ? "local" : "live";
      if (pack) {
        a.anchor = undefined;
        a.pack = pack;
      }
      if (a.id === id && !atlasImagery(a)) {
        const items = frames(a);
        if (history) {
          a.index = Math.max(0, items.indexOf(selected));
          a.pin = items.indexOf(pinned);
        } else {
          pause(a);
          activate(a, id);
          if (id === "nlcd") {
            a.index = Math.max(
              0,
              items.findIndex((f) => f.annual?.requestedYear === year),
            );
            a.pin = items.indexOf(pinned);
            if (pinned && a.pin < 0) a.notice = "The pinned map changed. Choose a new comparison.";
          }
        }
      }
      if (!isSpatial(layer)) a.visible = a.visible.filter((x) => x !== id);
    }
    try {
      let layer: AtlasLayer, pack: Embeddings | undefined;
      if (file && id === "alphaearth") {
        if (file.size > 7500000) throw Error("Use a pack smaller than 7.5 MB.");
        const json = await file.text();
        if (!current()) return;
        pack = JSON.parse(json) as Embeddings;
        layer = embeddingLayer(pack, f);
      } else if (file) layer = await importAtlas(id, file, f, signal);
      else {
        const load = provider(id);
        if (!load || (a.offline && id !== "plants")) return;
        const blocked = rangeStops.get(id);
        if (blocked && (blocked.retryAt === undefined || blocked.retryAt > Date.now())) throw blocked;
        const unavailable = regionalAvailability(id, f.toGeo(f.left + f.width / 2, f.top + f.height / 2));
        if (unavailable) throw Error(unavailable);
        layer =
          mode === "watershed"
            ? await retryWatershed(a.layers.hydrobasins, f, signal)
            : id === "nlcd"
              ? await loadCrop(id, f, signal, {
                  year,
                  history,
                  previous,
                  publish(layer, progress) {
                    if (!current()) return;
                    commit(layer);
                    a.nlcdProgress = progress;
                    if (!nextHistoryPaint)
                      nextHistoryPaint = requestAnimationFrame(() => {
                        nextHistoryPaint = 0;
                        if (current() && api.active()) api.render();
                      });
                  },
                })
              : await load(id, f, signal);
      }
      commit(layer, pack);
    } catch (e) {
      // A cooldown on a range source also belongs to the study across grading.
      const withdrawn = invalidatesLayer(e);
      const rangeStop = (id === "csb" || id === "jrc") && e instanceof ProviderError &&
        (withdrawn || e.retryAt !== undefined);
      if (withdrawn || rangeStop ? sameAtlas() : current()) {
        if (e instanceof ProviderError && e.sessionExpired) {
          // The session cleanup needs the live origins and pending requests
          // to invalidate both the map and terrain before the browser reloads.
          a.offline = true;
          a.errors = {};
          api.denied();
          return;
        }
        // A provider can decline access while the planner account remains
        // valid. The shared queue has already stopped its sibling requests.
        if (rangeStop) rangeStops.set(id, e);
        if (withdrawn && a.origin[id] === "live") {
          withdrawnExportable = permitted(a, id, "export");
          removeLive(a, id);
        }
        const retry =
          e instanceof ProviderError && e.retryAt !== undefined
            ? " Retry after " + new Date(e.retryAt).toLocaleTimeString() + "."
            : "";
        a.errors[id] =
          (e instanceof Error ? e.message.slice(0, 200) : "Unavailable. Check coverage.") + retry;
      }
    } finally {
      if (sameAtlas()) {
        a.pending = a.pending.filter((x) => x !== id);
        if (id === "nlcd") {
          delete a.nlcdProgress;
          cancelAnimationFrame(nextHistoryPaint);
          nextHistoryPaint = 0;
        }
        if (withdrawnExportable !== undefined && api.invalidateOutputs)
          api.invalidateOutputs(withdrawnExportable, id);
        else if (api.active()) api.render();
      }
    }
  }
  function exportAtlas(v: ViewState) {
    const a = atlasFor(v.atlas, "export");
    v = { ...v, atlas: a };
    const plan = proposed(v, true);
    const exportDate = (index: number) => {
      const frame = frames(a)[index];
      return frame?.annual?.verifiedYear === null ? undefined : frame?.date;
    };
    const extract = {
      schema: "landform.atlas/1",
      coordinates: "Local feet east and south from dataset NW origin",
      boundary: v.site.boundary,
      geographicBoundary: v.transform ? v.site.boundary.map((p) => v.transform!.toGeo(...p)) : null,
      probe: v.probe,
      exclusions: a.notice || undefined,
      visible: a.visible,
      selected: a.id,
      displayDate: exportDate(a.index),
      compareDate: exportDate(a.pin),
      sources: Object.values(a.layers).map((l) => ({ ...l, origin: a.origin[l.id], url: sources[l.id].url })),
      proposal: plan,
      reference: a.anchor,
      observations: signals(v),
      fieldHistory: cropHistory(a.layers.cdl, a.layers.csb, v.probe),
      designStorm: stormChoice(a),
    };
    const href = URL.createObjectURL(new Blob([JSON.stringify(extract)], { type: "application/json" }));
    const link = document.createElement("a");
    link.download = "landform-atlas.json";
    link.href = href;
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 30000);
  }
  function click(event: MouseEvent) {
    const data = (event.target as HTMLElement).closest("button")?.dataset.atlas;
    if (!data) return false;
    const [action, n] = data.split(":"),
      v = api.state(),
      a = v.atlas,
      images = imageReview(a),
      controls = images ?? a,
      items = images?.dates ?? frames(a);
    a.notice = "";
    if (action === "play" && !controls.playing && items.length > 1) {
      controls.playing = true;
      timer = window.setInterval(() => {
        if (!api.active() || document.hidden || imageReview(a) !== images || !controls.playing) {
          pause(a);
          if (api.active()) api.render();
          return;
        }
        controls.index = (controls.index + 1) % (images?.dates ?? frames(a)).length;
        api.render();
      }, 1300);
      api.render();
      return true;
    }
    pause(a);
    switch (action) {
      case "inspect-center":
        api.inspectCenter();
        return true;
      case "original":
        clearAtlasImagery(a);
        images?.session.restore();
        break;
      case "around":
        previewArea(v);
        break;
      case "apply-area":
        useArea(v, images ? undefined : frames(a)[a.index]?.grid);
        break;
      case "outline":
        resetArea(a);
        break;
      case "layers": {
        const panel = api.root.querySelector<HTMLDetailsElement>('[data-section="pa-layers"]');
        if (panel) {
          panel.open = true;
          panel.scrollIntoView({ block: "start" });
          panel.querySelector("summary")?.focus({ preventScroll: true });
        }
        return true;
      }
      case "lens":
        switchLens(n as Lens);
        return true;
      case "open":
        switchLens(
          (Object.keys(menus) as Lens[]).find((k) => k !== "sources" && menus[k].includes(n)) ?? "water",
          n,
        );
        return true;
      case "load":
        void request(n || a.id);
        return true;
      case "watershed":
        if (a.id === "hydrobasins" && a.layers.hydrobasins?.basin?.wbd.state === "failed")
          void request(a.id, { mode: "watershed" });
        break;
      case "history":
        if (a.id === "nlcd") void request(a.id, { mode: "history" });
        return true;
      case "export":
        if (!a.pending.length) exportAtlas(v);
        break;
      case "cancel":
        cancel(a);
        a.notice = "Loading cancelled. Completed maps remain available.";
        break;
      case "next":
        controls.index = (controls.index + 1) % items.length;
        break;
      case "prev":
        controls.index = (controls.index - 1 + items.length) % items.length;
        break;
      case "stage":
        a.stage = Number(n);
        break;
      case "compare":
        if (items.length < 2) return true;
        if (images) {
          if (images.pin >= 0) images.pin = -1;
          else {
            images.pin = images.index;
            const date = images.dates[images.index].preference.date;
            // Prefer a different day to a second tile of the same flight.
            const next = images.dates.findIndex(
              (d, i) => i > images.index && (!date || d.preference.date !== date),
            );
            images.index = next >= 0 ? next : (images.index + 1) % images.dates.length;
          }
          images.split = 50;
          break;
        }
        if (frames(a).some((f) => f.annual?.verifiedYear === null)) return true;
        a.pin = a.pin >= 0 ? -1 : a.index ? 0 : items.length - 1;
        if (a.pin < 0) resetArea(a);
        a.split = 50;
        if (!a.visible.includes(a.id)) a.visible.unshift(a.id);
        break;
      case "peak": {
        const p = strongest(v);
        if (p) {
          api.visit(p);
          return true;
        }
        a.notice = "No valid sample within the study.";
        break;
      }
      case "pond":
      case "visit": {
        const l = a.layers[n || a.id],
          features = l?.frames?.[a.index]?.features ?? l?.features ?? [];
        const target = nearestFeature(
          v.probe,
          action === "pond" ? (a.layers.nwi?.features?.filter((p) => /pond/i.test(p.label)) ?? []) : features,
        );
        if (target) {
          const feature = target.feature,
            mid = feature.kind === "polygon" ? center(feature.paths[0]) : target.point;
          const p =
            inRing(mid, v.site.boundary) && feature.kind === "polygon" && inRing(mid, feature.paths[0])
              ? mid
              : target.point;
          if (inRing(p, v.site.boundary)) {
            api.visit(p);
            return true;
          }
        }
        a.notice = "Pick a location on the mapped feature inside the outline.";
        break;
      }
      case "simulate": {
        const { rounded, hours } = stormChoice(a);
        if (rounded !== null) {
          api.storm(rounded, hours);
          return true;
        }
        break;
      }
      case "analog":
      case "change": {
        const f = siteFrame(v);
        if (f && a.pack)
          try {
            const anchor = action === "analog" ? v.probe : undefined;
            a.layers.alphaearth = embeddingLayer(a.pack, f, anchor);
            a.anchor = anchor;
            activate(a, "alphaearth");
          } catch (e) {
            a.notice = e instanceof Error ? e.message : "No valid reference.";
          }
        break;
      }
      case "line": {
        api.draw({
          label: "Planting line",
          min: 2,
          max: 48,
          initialPoints: a.line.length ? a.line : undefined,
          onDone: (p) => {
            if (state() !== a) return;
            a.line = p;
            a.stage = 2;
            api.render();
          },
        });
        return true;
      }
      case "guide":
        a.line = sampleLine(v);
        a.stage = 2;
        if (!a.line.length) a.notice = "Draw a line inside this outline.";
        else {
          const p = proposed(v);
          if (p?.trees.length) {
            api.pick(...p.trees[Math.floor(p.trees.length / 2)].point);
            return true;
          }
        }
        break;
      case "clear":
        a.line = [];
        break;
      case "report": {
        if (a.report && ["ipac", "ncnhp"].includes(a.id)) {
          a.layers[a.id] = {
            id: a.id,
            date: new Date().toISOString().slice(0, 10),
            credit: sources[a.id].name + " · user review",
            summary: a.report,
            evidence: "reference",
            scope: "regional",
            note: "A local record of review. Always use the official report for decisions.",
          };
          a.origin[a.id] = "local";
          a.report = "";
        }
        break;
      }
    }
    api.render();
    return true;
  }
  function input(el: HTMLInputElement) {
    const key = el.dataset.atlas;
    if (!key || el.type !== "range") return;
    const v = api.state(),
      a = v.atlas,
      images = imageReview(a);
    pause(a);
    if (key === "split" || key === "opacity" || key === "index" || key === "area-size") {
      const controls = images ?? a;
      if (key === "area-size") {
        previewArea(v, +el.value / v.u.factor("ft"));
        const status = api.root.querySelector(".pa-area-status");
        if (status) status.textContent = areaStatus(v);
      } else controls[key] = +el.value;
      const label = el.closest("label")?.querySelector("output");
      const text =
        key === "index"
          ? (images?.dates[controls.index].label ?? timelineDate(a, frames(a)[a.index]))
          : key === "area-size"
            ? el.value + " " + v.u.symbol("ft")
            : el.value + "%";
      if (label) label.textContent = text;
      el.setAttribute("aria-valuetext", text);
      const play = api.root.querySelector('[data-atlas="play"]');
      if (play) play.textContent = "Play";
      // The map follows input. Frame readings are rebuilt only on change.
      if (key === "index") {
        // Returning to the starting thumb position need not fire change.
        const moved = el.value !== el.defaultValue;
        const current = el.closest(".pa-time")?.querySelector(".pa-controls strong");
        if (current) current.textContent = text;
        const readings = images
          ? ".pa-image-details"
          : ".pa-comparison, .pa-frame-summary, .pa-hls-probe, .pa-sample, .pa-check, .pa-frame-detail, .pa-legend";
        for (const node of api.root.querySelectorAll<HTMLElement>(readings)) node.hidden = moved;
        if (!images) {
          // Preserve the space above the slider so it stays under the pointer.
          const context = api.root.querySelector<HTMLElement>(".pa-frame-context");
          if (context) context.style.visibility = moved ? "hidden" : "";
          // HLS has one slot per frame. Annual charts show only the latest 24 years.
          for (const chart of api.root.querySelectorAll(".pa-chart"))
            chart.querySelectorAll("i").forEach((bar, i) =>
              bar.classList.toggle("focus", a.id === "hls" ? i === a.index : bar.dataset.date === text),
            );
        }
      }
      preview = requestAnimationFrame(() => {
        if (api.active()) api.render(false);
      });
    }
  }
  function change(el: HTMLInputElement) {
    const key = el.dataset.atlas;
    if (!key) return false;
    const [name, id] = key.split(":"),
      v = api.state(),
      a = v.atlas,
      images = imageReview(a);
    pause(a);
    a.notice = "";
    switch (name) {
      case "file":
        if (el.files?.[0]) void request(a.id, { file: el.files[0] });
        return true;
      case "layer":
        a.visible = a.visible.filter((k) => k !== id);
        if (el.checked) a.visible.unshift(id);
        else if (a.id === id) {
          a.pin = -1;
          if (!images) resetArea(a);
        }
        break;
      case "id":
        if (el.value === "imagery") startAtlasImagery(a, v.site);
        else activate(a, el.value);
        break;
      case "area-size":
        previewArea(v, +el.value / v.u.factor("ft"));
        break;
      case "quality":
      case "footprints":
        if (images) images[name] = el.checked;
        break;
      case "nlcdYear":
        if (landCoverYears.includes(+el.value)) a.nlcdYear = +el.value;
        break;
      case "pin":
      case "index":
      case "split":
      case "opacity":
        (images ?? a)[name] = +el.value;
        break;
      case "month":
      case "storm":
      case "period":
      case "spacing":
        a[name] = +el.value;
        break;
      case "report":
      case "group":
      case "filter":
      case "sun":
      case "moisture":
        a[name] = el.value;
        break;
    }
    api.render();
    return true;
  }
  return {
    reset,
    discardLive,
    pause(a: AtlasState) {
      pause(a);
      releaseAtlasImages(a);
    },
    imageryChanged,
    enter,
    change,
    click,
    input,
  };
}

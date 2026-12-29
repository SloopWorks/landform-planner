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
import { cropHistory } from "./atlas-crops.ts";
import type { ViewState } from "./view.ts";
import type { Ring, XY } from "./types.ts";
import { center, inRing } from "./model.ts";
import type { AtlasLayer } from "../shared/providers/atlas-contract.ts";

export function atlasControls(api: {
  root: HTMLElement;
  state: () => ViewState;
  render: (rebuild?: boolean) => void;
  active: () => boolean;
  storm: (rain: number, hours: number) => void;
  visit: (p: XY) => void;
  pick: (x: number, y: number) => void;
  draw: (spec: {
    label: string;
    min: number;
    max: number;
    initialPoints?: Ring;
    onDone: (p: Ring) => void;
  }) => void;
}) {
  let task = new AbortController(),
    timer: number | undefined,
    preview = 0;
  const state = () => api.state().atlas;
  const top = () => {
    api.root.parentElement!.scrollTop = 0;
  };
  function pause(a?: AtlasState) {
    cancelAnimationFrame(preview);
    clearInterval(timer);
    timer = undefined;
    if (a) a.playing = false;
  }
  const reset = () => {
    pause();
    task.abort();
    task = new AbortController();
  };
  function activate(a: AtlasState, id: string) {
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
  async function request(id: string, file?: File) {
    const v = api.state(),
      a = v.atlas,
      f = siteFrame(v),
      { signal } = task;
    if (v.demo || !f || a.pending.includes(id)) return;
    a.pending.push(id);
    delete a.errors[id];
    api.render();
    try {
      let layer: AtlasLayer;
      if (file && id === "alphaearth") {
        if (file.size > 7500000) throw Error("Use a pack smaller than 7.5 MB.");
        const pack = JSON.parse(await file.text()) as Embeddings;
        layer = embeddingLayer(pack, f);
        a.anchor = undefined;
        a.pack = pack;
      } else if (file) layer = await importAtlas(id, file, f, signal);
      else {
        const load = provider(id);
        if (!load || (a.offline && id !== "plants")) return;
        layer = await load(id, f, signal);
      }
      if (signal.aborted) return;
      a.layers[id] = layer;
      a.origin[id] = file ? "local" : "live";
      if (a.id === id) {
        pause(a);
        activate(a, id);
      }
      if (!isSpatial(layer)) a.visible = a.visible.filter((x) => x !== id);
    } catch (e) {
      if (!signal.aborted)
        a.errors[id] = e instanceof Error ? e.message.slice(0, 200) : "Unavailable. Check coverage.";
    } finally {
      if (!signal.aborted) a.pending = a.pending.filter((x) => x !== id);
      if (!signal.aborted && api.active()) api.render();
    }
  }
  function exportAtlas(v: ViewState) {
    const a = v.atlas,
      plan = proposed(v, true);
    const extract = {
      schema: "landform.atlas/1",
      coordinates: "Local feet east and south from dataset NW origin",
      boundary: v.site.boundary,
      geographicBoundary: v.transform ? v.site.boundary.map((p) => v.transform!.toGeo(...p)) : null,
      probe: v.probe,
      visible: a.visible,
      selected: a.id,
      displayDate: frames(a)[a.index]?.date,
      compareDate: frames(a)[a.pin]?.date,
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
      items = frames(a);
    a.notice = "";
    if (action === "play" && !a.playing && items.length > 1) {
      a.playing = true;
      timer = window.setInterval(() => {
        if (!api.active() || document.hidden) {
          pause(a);
          if (api.active()) api.render();
          return;
        }
        a.index = (a.index + 1) % items.length;
        api.render();
      }, 1300);
      api.render();
      return true;
    }
    pause(a);
    switch (action) {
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
      case "export":
        exportAtlas(v);
        break;
      case "cancel":
        reset();
        a.pending = [];
        break;
      case "next":
        a.index = (a.index + 1) % items.length;
        break;
      case "prev":
        a.index = (a.index - 1 + items.length) % items.length;
        break;
      case "stage":
        a.stage = Number(n);
        break;
      case "compare":
        a.pin = a.pin >= 0 ? -1 : a.index ? 0 : items.length - 1;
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
    const a = state();
    pause(a);
    if (key === "split" || key === "opacity" || key === "index") {
      a[key] = +el.value;
      const label = el.closest("label")?.querySelector("output");
      if (label) label.textContent = key === "index" ? frames(a)[a.index].date : el.value + "%";
      preview = requestAnimationFrame(() => {
        if (api.active()) api.render(false);
      });
    }
  }
  function change(el: HTMLInputElement) {
    const key = el.dataset.atlas;
    if (!key) return false;
    const [name, id] = key.split(":"),
      a = state();
    pause(a);
    a.notice = "";
    switch (name) {
      case "file":
        if (el.files?.[0]) void request(a.id, el.files[0]);
        return true;
      case "layer":
        a.visible = a.visible.filter((k) => k !== id);
        if (el.checked) a.visible.unshift(id);
        else if (a.id === id) a.pin = -1;
        break;
      case "id":
        activate(a, el.value);
        break;
      case "month":
      case "pin":
      case "index":
      case "split":
      case "opacity":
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
  return { reset, pause, enter, change, click, input };
}

import { siteFrame } from "./atlas.ts";
import { watchSiteSession } from "./site-request.ts";
import { groundAccess } from "./groundwater-access.ts";
import { loadAquifers, sampleAquifers } from "./groundwater-aquifers.ts";
import { loadWells, sampleWells } from "./groundwater-wells.ts";
import { localRecords, type Collection } from "./groundwater-nc.ts";
import { register, selection, wellList, groundExport, localWell, type GroundState } from "./groundwater.ts";
import type { ViewState } from "./view.ts";
import type { XY } from "./types.ts";

export const nearbyStudy = { lon: -78.50055, lat: 35.720786, name: "Wake County · USGS monitoring wells" };
export function groundControls(api: {
  root: HTMLElement;
  state: () => ViewState;
  render: () => void;
  active: () => boolean;
  denied: () => void;
  setProbe: (p: XY) => void;
  explore: (at: typeof nearbyStudy) => void;
}) {
  let task: AbortController | undefined;
  const get = () => api.state().gw;
  const online = (g: GroundState) => !g.offline && /^https?:$/.test(location.protocol);
  async function request() {
    const v = api.state(),
      g = v.gw,
      f = siteFrame(v);
    if (!f || !online(g) || g.pending) return;
    const { wells, aquifers } = groundAccess(g);
    const readWells = wells.ready(), readAquifers = aquifers.ready();
    if (!readWells && !readAquifers) return;
    const job = (task = new AbortController());
    const signal = AbortSignal.any([job.signal, AbortSignal.timeout(25000)]);
    watchSiteSession(signal, api.denied);
    g.pending = true;
    g.issues = [];
    g.message = "";
    const refresh = () => {
      if (task !== job) return;
      const first = !g.wells && g.local.length === 0;
      register(g, f);
      if (first) g.vicinity = false;
      if (api.active()) api.render();
    };
    const error = (source: string, saved: boolean, retry = true) => {
      if (task === job && (saved || retry))
        g.issues.push(
          source + " lookup failed. " + (saved ? "Previous results retained." : "Try refreshing."),
        );
    };
    await Promise.all([
      readWells && loadWells(f, signal, wells)
        .then(
          (data) => {
            if (task !== job) return;
            if (data.sources.some((s) => s.status === "unavailable") && g.wells?.wells.length)
              error("Well", true);
            else {
              if (!g.wells) g.vicinity = false;
              g.observations = {};
              g.wells = data;
              g.wellOrigin = "online";
            }
          },
          () => error("Well", !!g.wells, wells.ready()),
        )
        .then(refresh),
      readAquifers && loadAquifers(f, signal, fetch, aquifers)
        .then(
          (data) => {
            if (task !== job) return;
            if (
              data.sources.some((s) => ["unavailable", "partial"].includes(s.status)) &&
              g.aquifers?.aquifers.length
            )
              error("Complete aquifer map", true);
            else {
              g.aquifers = data;
              g.aquiferOrigin = "online";
            }
          },
          () => error("Aquifer", !!g.aquifers, aquifers.ready()),
        )
        .then(refresh),
    ]);
    if (task !== job) return;
    task = undefined;
    g.pending = false;
    api.render();
  }
  function enter() {
    const v = api.state(),
      g = v.gw,
      f = siteFrame(v);
    if (g.initialized) return;
    g.initialized = true;
    if (!f) return;
    g.stations = localRecords(f);
    g.wells = sampleWells(f);
    g.aquifers = sampleAquifers(f);
    if (g.wells) g.wellOrigin = "snapshot";
    if (g.aquifers) g.aquiferOrigin = "snapshot";
    register(g, f);
    if ((!g.wells || !g.aquifers) && online(g) && !v.site.dataset?.localImport) void request();
  }
  function choose(id: string, jump = true) {
    const g = get(),
      list = wellList(g),
      i = list.findIndex((w) => w.id === id);
    if (i < 0) return;
    const w = list[i];
    g.selected = id;
    g.page = Math.floor(i / 6);
    g.tab = "wells";
    g.message = "";
    if (w.inside) api.setProbe(w.point);
    api.render();
    if (jump) api.root.querySelector(".gw-selected")?.scrollIntoView({ block: "nearest" });
  }
  function pick(p: XY) {
    const v = api.state(),
      g = v.gw;
    if (api.root.querySelector('[data-section="gw-add"][open]') || g.tab === "logs") return false;
    const tolerance = Math.max(v.site.dataset?.width ?? 1200, v.site.dataset?.height ?? 720) * 0.014;
    const d = (q: XY) => Math.hypot(q[0] - p[0], q[1] - p[1]);
    const hit = wellList(g)
      .filter((w) => w.inside && d(w.point) < tolerance)
      .sort((a, b) => d(a.point) - d(b.point))[0];
    if (hit) {
      choose(hit.id);
      return true;
    }
    return false;
  }
  function click(ev: MouseEvent) {
    const element = (ev.target as Element).closest<HTMLElement>("[data-gw]");
    if (!element || element.tagName === "SELECT") return false;
    const [key, value] = element.dataset.gw!.split(":");
    const v = api.state(),
      g = v.gw,
      f = siteFrame(v),
      w = selection(g);
    g.message = "";
    switch (key) {
      case "tab":
        g.tab = value as GroundState["tab"];
        break;
      case "pick":
        choose(value, false);
        return true;
      case "prev":
      case "next": {
        const list = wellList(g);
        if (list.length)
          choose(
            list[
              (list.findIndex((r) => r.id === g.selected) + (key === "next" ? 1 : -1) + list.length) %
                list.length
            ].id,
            false,
          );
        return true;
      }
      case "page":
        g.page = +value;
        g.selected = wellList(g)[g.page * 6]?.id;
        break;
      case "vicinity":
        g.vicinity = !g.vicinity;
        break;
      case "refresh":
        void request();
        break;
      case "xray":
        g.xray = !g.xray;
        break;
      case "aquifer":
        g.aquifer = value;
        break;
      case "example":
        api.explore(nearbyStudy);
        return true;
      case "explore":
        if (w && w.source !== "local") api.explore({ lon: w.lon, lat: w.lat, name: w.name || w.id });
        return true;
      case "remove":
        if (f && w?.source === "local") {
          g.local = g.local.filter((r) => r.id !== w.id);
          register(g, f);
          g.message = "Field record removed.";
        }
        break;
      case "export":
        if (f) {
          const a = document.createElement("a");
          a.download = "landform-groundwater.geojson";
          const url = URL.createObjectURL(
            new Blob([JSON.stringify(groundExport(g, f))], { type: "application/geo+json" }),
          );
          a.href = url;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
        return true;
      default:
        return false;
    }
    api.render();
    if (key === "tab") api.root.parentElement!.scrollTop = 0;
    if (key === "aquifer") api.root.querySelector(".gw-region")?.scrollIntoView({ block: "start" });
    return true;
  }
  function change(el: HTMLInputElement) {
    const key = el.dataset.gw;
    if (!key) return false;
    const g = get();
    switch (key) {
      case "reading": {
        const w = selection(g);
        if (w?.readings[+el.value]) g.observations[w.id] = +el.value;
        break;
      }
      case "scale":
        g.depthScale = +el.value;
        break;
      case "order":
        g.order = el.value as GroundState["order"];
        g.page = 0;
        g.selected = wellList(g)[0]?.id;
        break;
      case "scope":
        g.scope = el.value as GroundState["scope"];
        g.page = 0;
        g.selected = wellList(g)[0]?.id;
        break;
      case "well":
        choose(el.value, false);
        return true;
      case "collection":
        g.collection = el.value as Collection;
        break;
      default:
        return false;
    }
    api.render();
    return true;
  }
  api.root.addEventListener("submit", (ev) => {
    const form = ev.target as HTMLFormElement;
    if (form?.id !== "gw-add") return;
    ev.preventDefault();
    const v = api.state(),
      g = v.gw,
      f = siteFrame(v);
    if (!api.active() || !f) return;
    try {
      const record = localWell(new FormData(form), v.probe, f, v.u.isMetric(), g.local);
      g.local.push(record);
      g.scope = "all";
      g.vicinity = false;
      g.selected = record.id;
      register(g, f);
      form.reset();
      form.closest("details")!.open = false;
      choose(record.id);
    } catch (err) {
      form.querySelector("[role=alert]")!.textContent =
        err instanceof Error ? err.message : "Check the well record.";
    }
  });
  return {
    enter,
    reset: () => {
      task?.abort();
      task = undefined;
    },
    change,
    click,
    pick,
    choose,
  };
}

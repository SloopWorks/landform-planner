import { transcriptClick, transcriptImport } from "./subsurface-transcript.ts";
import { inRing, type Site } from "./model.ts";
import type { ViewState } from "./view.ts";
import { across, inspector, sectionCenter, scaleFactor, subDefaults, layers } from "./subsurface.ts";
import { exportLogs, importLogs, mergeLogs, searchWells, type FieldLog } from "./subsurface-records.ts";
import { drawSection, sectionPick } from "./subsurface-section.ts";
import { depthLabel } from "./subsurface-view.ts";
import { waterChange, waterInput } from "./subsurface-water.ts";
import type { Ring } from "./types.ts";
interface Controls {
  root: HTMLElement;
  state: () => ViewState;
  storage: () => string;
  render: (rebuild?: boolean) => void;
  pick: (x: number, y: number) => void;
  setRain: (n: number) => void;
  draw: (spec: { label: string; min: number; max: number; onDone: (r: Ring) => void }) => void;
}
const encode = (name: string, data: string) =>
  (
    window as unknown as { LandformIO: { download: (name: string, data: string, type: string) => void } }
  ).LandformIO.download(name, data, "application/json");
export function subControls(api: Controls) {
  const { root, state, pick, render } = api;
  let current: Site | undefined,
    job: AbortController | undefined,
    frame = 0;
  let undo: FieldLog | undefined;
  function cancel() {
    job?.abort();
    job = undefined;
    cancelAnimationFrame(frame);
    frame = 0;
  }
  function reset(site: Site) {
    cancel();
    current = site;
    undo = undefined;
  }
  function feedback(text: string) {
    state().sub.error = text;
    const el = root.querySelector<HTMLElement>(".ls-status");
    if (el) {
      el.textContent = text;
      el.hidden = !text;
    }
    const local = root.querySelector<HTMLElement>("#ss-log-message");
    if (local) local.textContent = text;
    const ai = root.querySelector<HTMLElement>("#ss-ai-message");
    if (ai) ai.textContent = text;
  }
  function saveLogs(logs: FieldLog[], text: string) {
    const sub = state().sub;
    sub.logs = logs;
    try {
      if (state().site.privateProject || state().demo) text += " Export logs before closing this property. They stay on this device.";
      else localStorage.setItem(api.storage(), JSON.stringify(logs));
    } catch {
      text += " Device storage is unavailable. Export to keep your logs.";
    }
    sub.error = text;
    render();
  }
  root.addEventListener("submit", (event) => {
    if (!(event.target instanceof HTMLFormElement) || event.target.id !== "ss-log-form") return;
    event.preventDefault();
    const v = state(),
      data = new FormData(event.target);
    const log: FieldLog = {
      xy: v.probe,
      source: String(data.get("source")),
      material: String(data.get("material")),
      date: String(data.get("date")),
      topCm: Number(data.get("topCm")),
      bottomCm: Number(data.get("bottomCm")),
      waterCm: data.get("waterCm") ? Number(data.get("waterCm")) : null,
      contact: (data.get("contact") || undefined) as FieldLog["contact"],
    };
    try {
      const logs = mergeLogs(v.sub.logs, [log], v.site.boundary);
      event.target.reset();
      saveLogs(
        logs,
        logs.length === v.sub.logs.length
          ? "That observation is already recorded."
          : "Interval recorded at this probe.",
      );
      const form = root.querySelector<HTMLFormElement>("#ss-log-form")!;
      for (const k of ["source", "date", "waterCm"])
        (form.elements.namedItem(k) as HTMLInputElement).value = String(data.get(k));
      (form.elements.namedItem("topCm") as HTMLInputElement).value = String(log.bottomCm);
    } catch (e) {
      feedback((e as Error).message);
    }
  });
  async function importFile(file: File) {
    const { site, transform, sub } = state();
    try {
      if (file.size > 400000) throw Error("Choose a JSON file under 400 KB.");
      const items = importLogs(await file.text(), transform, api.storage());
      if (site !== current || state().sub !== sub) return;
      const logs = mergeLogs(sub.logs, items, site.boundary);
      saveLogs(logs, "Added " + (logs.length - sub.logs.length) + " field intervals.");
    } catch (e) {
      if (site === current)
        feedback(e instanceof SyntaxError ? "Choose a valid field log JSON file." : (e as Error).message);
    }
  }
  async function lookup() {
    const { site, sub, transform, demo } = state();
    if (demo || !transform || job) return;
    const controller = (job = new AbortController());
    const btn = root.querySelector<HTMLButtonElement>('[data-do="ss-wells"]');
    if (btn) btn.disabled = true;
    const label = root.querySelector("#ss-wells");
    if (label) label.textContent = "Checking USGS wells and historical water levels…";
    try {
      const result = await searchWells(transform, site.boundary, controller.signal);
      if (job === controller) sub.wells = result;
    } catch {
      if (job === controller)
        sub.wells = { wells: [], note: "USGS data unavailable. Check the connection and try again." };
    } finally {
      if (job === controller) {
        job = undefined;
        render();
      }
    }
  }
  function depth(cm: number) {
    const s = state().sub;
    if (cm > s.maxDepthCm) {
      s.maxDepthCm = [200, 500, 1000, 3000, 10000].find((n) => n >= cm) ?? 10000;
      s.exaggeration = scaleFactor(state().site, s.maxDepthCm);
    }
    s.depthCm = Math.max(0, Math.min(s.maxDepthCm, Math.round(cm)));
  }
  function section(r: Ring, show3D: boolean) {
    const { site, sub } = state();
    if (!r[0] || !r[1] || Math.hypot(r[1][0] - r[0][0], r[1][1] - r[0][1]) < 0.1)
      return feedback("Choose two distinct endpoints.");
    sub.section = [r[0], r[1]];
    sub.mode = "surface";
    sub.cut = "left";
    if (show3D) document.getElementById("view-terrain")?.click();
    pick(...sectionCenter(sub.section, site.boundary));
  }
  function click(event: MouseEvent) {
    const target = event.target as HTMLElement;
    if (target.id === "ss-section") {
      const hit = sectionPick(target.getBoundingClientRect(), event.clientX, event.clientY, state());
      if (hit) {
        depth(hit.depth);
        if (state().sub.mode === "level")
          state().sub.levelFt = state().ground(...hit.point, state().site.dataset) - hit.depth / 30.48;
        pick(...hit.point);
      } else feedback("Select a part of the section inside this study.");
      return true;
    }
    const action = target.closest("button")?.dataset.do;
    if (!action?.startsWith("ss-")) return false;
    const [key, val] = action.split(":");
    const v = state(),
      { site, sub, probe } = v;
    const { choices, component } = inspector(v);
    sub.error = "";
    if (key.startsWith("ss-ai-")) {
      try {
        const logs = transcriptClick(key, root, v, encode);
        if (logs) saveLogs(logs, "Reviewed intervals added.");
        else render();
      } catch (e) {
        feedback((e as Error).message);
      }
      return true;
    }
    switch (key) {
      case "ss-tab":
        if (val === "water" && sub.tab !== "water") {
          sub.layer = "storage";
          sub.mode = "surface";
          if (sub.cut === "off") sub.cut = "left";
        }
        if (val !== "water" && sub.tab === "water" && sub.layer === "storage") {
          sub.layer = "texture";
          sub.mode = "surface";
          sub.cut = "left";
        }
        sub.tab = val as typeof sub.tab;
        root.parentElement!.scrollTop = 0;
        break;
      case "ss-mode":
        sub.mode = val as typeof sub.mode;
        if (val === "surface" && sub.cut === "off") sub.cut = "left";
        if (val !== "surface") sub.cut = "off";
        if (val === "level") {
          const z = v.ground(...probe, site.dataset);
          if (Number.isFinite(z)) sub.levelFt = z - sub.depthCm / 30.48;
        }
        document.getElementById("view-terrain")?.click();
        break;
      case "ss-snap": {
        const z = v.ground(...probe, site.dataset);
        if (Number.isFinite(z)) sub.levelFt = z - sub.depthCm / 30.48;
        break;
      }
      case "ss-comp":
        sub.componentKey = choices.find((o) => o.key === val)?.key ?? "";
        break;
      case "ss-horizon": {
        const h = component?.horizons[+val];
        if (h) {
          depth(Math.floor((h.topCm + h.bottomCm) / 2));
          if (sub.mode === "level") sub.levelFt = v.ground(...probe, site.dataset) - sub.depthCm / 30.48;
        }
        break;
      }
      case "ss-draw": {
        api.draw({
          label: "Section A–B",
          min: 2,
          max: 2,
          onDone: (r) => {
            if (site === current && state().maps.mode === "subsurface") section(r, true);
          },
        });
        return true;
      }
      case "ss-east":
      case "ss-south":
        section(across(site, probe, key === "ss-south"), true);
        return true;
      case "ss-reset": {
        const next = subDefaults(site, probe, v.ground);
        Object.assign(sub, {
          mode: next.mode,
          section: next.section,
          cut: next.cut,
          depthCm: next.depthCm,
          maxDepthCm: next.maxDepthCm,
          exaggeration: next.exaggeration,
        });
        break;
      }
      case "ss-wells":
        void lookup();
        return true;
      case "ss-import":
        root.querySelector<HTMLInputElement>("#ss-log-file")?.click();
        return true;
      case "ss-export":
        encode("landform-field-logs.json", exportLogs(sub.logs, v.transform, api.storage()));
        return true;
      case "ss-log": {
        const log = sub.logs[+val];
        if (log) {
          depth((log.topCm + log.bottomCm) / 2);
          sub.mode = "surface";
          sub.cut = "off";
          pick(...log.xy);
        }
        return true;
      }
      case "ss-remove": {
        undo = sub.logs[+val];
        saveLogs(
          sub.logs.filter((_, i) => i !== +val),
          "Interval removed.",
        );
        return true;
      }
      case "ss-undo": {
        if (!undo) return true;
        try {
          const next = mergeLogs(sub.logs, [undo], site.boundary);
          undo = undefined;
          saveLogs(next, "Restored the interval.");
        } catch (e) {
          feedback((e as Error).message);
        }
        return true;
      }
      case "ss-data": {
        const units = [...new Map(v.data.soils.units.map((s) => [s.key || s.symbol, s])).values()].map(
          ({ rings: _, ...s }) => s,
        );
        encode(
          "landform-subsurface.json",
          JSON.stringify(
            {
              version: 1,
              study: site.name,
              sources: v.data.soils.sources,
              depthUnits: "cm below local ground",
              ksatUnits: "µm/s",
              notes: v.data.soils.notes,
              units,
              mapUnits: v.data.soils.units.map((s) => ({
                key: s.key || s.symbol,
                rings: s.rings.map((r) => r.map((p) => v.transform?.toGeo(...p) ?? p)),
              })),
              coordinates: v.transform ? "WGS84 longitude, latitude" : "Local feet east, south",
              section: sub.section.map((p) => v.transform?.toGeo(...p) ?? p),
              regionalCenter: v.data.soils.centerProfile,
              regionalCenterPoint: v.data.soils.centerPoint
                ? (v.transform?.toGeo(...v.data.soils.centerPoint) ?? v.data.soils.centerPoint)
                : undefined,
              probe: v.transform?.toGeo(...probe) ?? probe,
              componentKey: component?.key ?? null,
              layer: sub.layer,
              mode: sub.mode,
              planeElevationFt: sub.mode === "level" ? sub.levelFt : undefined,
              depthWindowCm: sub.maxDepthCm,
              logs: JSON.parse(exportLogs(sub.logs, v.transform, api.storage())).logs,
              wellSearch: sub.wells,
              regionalGeology: v.data.geology?.point?.records,
              scenario: { rainIn: v.rain, ...sub.water },
              selectedDepthCm: sub.depthCm,
            },
            null,
            2,
          ),
        );
        return true;
      }
    }
    render();
    return true;
  }
  function change(el: HTMLInputElement) {
    if (el.id === "ss-ai-file") {
      const f = el.files?.[0],
        v = state();
      el.value = "";
      if (f)
        void transcriptImport(f, v)
          .then(() => {
            if (v.site === current) render();
          })
          .catch((e) => {
            if (v.site === current) feedback(e.message);
          });
      return true;
    }
    if (el.id === "ss-log-file") {
      const file = el.files?.[0];
      el.value = "";
      if (file) void importFile(file);
      return true;
    }
    const key = el.dataset.choose;
    if (!key?.startsWith("ss-")) return false;
    const v = state(),
      s = v.sub,
      value = el.value,
      n = Number(value);
    s.error = "";
    const storm = waterChange(el, s.water, v.rain);
    if (storm) {
      s.water = storm.options;
      api.setRain(storm.rainIn);
    } else if (key === "ss-layer" && layers.some(([k]) => k === value)) s.layer = value;
    else if (key === "ss-depth") depth(n);
    else if (key === "ss-scale") s.exaggeration = n;
    else if (key === "ss-side") s.cut = value as typeof s.cut;
    else if (key === "ss-component") s.componentKey = value;
    else if (key === "ss-level") {
      if (!value || !Number.isFinite(n) || !el.validity.valid) {
        feedback("Enter a valid plane elevation within the displayed range.");
        return true;
      }
      s.levelFt = n / v.u.factor("ft");
    } else if (key === "ss-window") {
      s.maxDepthCm = n;
      s.depthCm = Math.min(n, s.depthCm);
      s.exaggeration = scaleFactor(v.site, n);
    }
    cancelAnimationFrame(frame);
    frame = 0;
    render();
    return true;
  }
  function input(el: HTMLInputElement) {
    const v = state();
    if (!el.dataset.choose) return;
    const storm = waterInput(el, v.u, v, inspector(v).component);
    const key = el.dataset.choose;
    if (storm) {
      const update = waterChange(el, v.sub.water, v.rain);
      if (!update) return;
      v.sub.water = update.options;
      api.setRain(update.rainIn);
    } else {
      if (key !== "ss-depth" && key !== "ss-scale") return;
      if (key === "ss-depth") depth(el.valueAsNumber);
      else v.sub.exaggeration = el.valueAsNumber;
      const label = el.closest("label")!.querySelector("output")!;
      label.textContent = key === "ss-depth" ? depthLabel(v.sub.depthCm) : v.sub.exaggeration + "×";
      el.setAttribute("aria-valuetext", label.textContent);
    }
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (!el.isConnected || state().maps.mode !== "subsurface") return;
        render(false);
        const graph = root.querySelector<HTMLCanvasElement>("#ss-section");
        if (graph) drawSection(graph, state());
      });
  }
  function decorate() {
    const status = root.querySelector("#ss-log-message");
    if (undo && status) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Undo removal";
      button.dataset.do = "ss-undo";
      status.after(button);
    }
  }
  function pick3d(x: number, y: number, cm: number) {
    if (!Number.isFinite(cm) || !inRing([x, y], state().site.boundary)) return;
    if (state().sub.mode !== "surface" || cm > 0) depth(cm);
    pick(x, y);
  }
  return { reset, cancel, change, input, click, decorate, pick3d };
}

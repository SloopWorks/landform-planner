import { vegetationLegend } from "./spectral.ts";

// Providers describe the ink before opacity, lighting and compositing. Keep
// renderer state (grids, meshes, observations) out of this presentation model.
export interface LegendItem {
  label: string;
  color: string;
  symbol?: "area" | "line" | "dash" | "point" | "gap" | "flag";
  dashed?: boolean;
}

export interface LegendStop {
  at: number; // Fraction of the displayed scale, 0 to 1.
  color: string;
  label?: string;
}

export interface LegendSection {
  id: string;
  title: string;
  note?: string;
  items?: readonly LegendItem[];
  ramp?: readonly LegendStop[];
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

export function legendSample(item: LegendItem) {
  const symbol = item.symbol ?? (item.dashed ? "dash" : "area");
  const ink = element("i", "lk-sample lk-" + symbol);
  ink.setAttribute("aria-hidden", "true");
  ink.style.color = item.color;
  return ink;
}

// Only insert parsed colors into gradients, never CSS supplied by a study.
function scale(stops: readonly LegendStop[]) {
  const bar = element("div", "lk-scale");
  const probe = document.createElement("i");
  const gradient = stops.map(({ color, at }) => {
    probe.style.color = "";
    probe.style.color = color;
    return (probe.style.color || "transparent") + " " + at * 100 + "%";
  });
  bar.style.backgroundImage = "linear-gradient(to right, " + gradient.join(",") + ")";
  bar.setAttribute("aria-hidden", "true");
  return bar;
}

function contents(section: LegendSection) {
  const body = element("div", "lk-body");
  let items = section.items ?? [];
  if (section.ramp?.length) {
    body.append(scale(section.ramp));
    const ticks = section.ramp.filter((stop) => stop.label);
    // Label irregular or densely spaced ticks beside their own swatches.
    // Equally spaced captions would misstate the value at a given position.
    if (
      ticks.length >= 2 &&
      ticks.length <= 3 &&
      ticks.every((tick, i) => tick.at === i / (ticks.length - 1))
    ) {
      const axis = element("div", "lk-axis");
      for (const stop of ticks) axis.append(element("span", "", stop.label));
      body.append(axis);
    } else items = [...ticks.map(({ label, color }) => ({ label: label!, color })), ...items];
  }
  if (items.length) {
    const list = element("ul", "lk-items");
    for (const item of items) {
      const row = element("li", "lk-entry");
      row.append(legendSample(item), element("span", "", item.label));
      list.append(row);
    }
    body.append(list);
  }
  if (section.note) body.append(element("p", "lk-note", section.note));
  return body;
}

const signatures = new WeakMap<Element, string>();

// Keep scroll, disclosure state and keyboard focus through redraws. Print
// always expands the complete key, independent of screen preferences.
export function renderLegend(root: HTMLElement, sections: readonly LegendSection[], compact = false) {
  root.classList.add("layer-key");
  const existing = new Map(Array.from(root.children, (c) => [(c as HTMLElement).dataset.key, c]));
  let previous: Element | null = null;
  for (const section of sections) {
    const signature = JSON.stringify(section);
    let block = existing.get(section.id) as HTMLElement | undefined;
    if (!block) {
      block = element(compact ? "section" : "details", "lk-section");
      if (block instanceof HTMLDetailsElement) block.open = true;
      block.dataset.key = section.id;
      block.append(element(compact ? "h4" : "summary", "lk-title"));
    }
    if (signatures.get(block) !== signature) {
      signatures.set(block, signature);
      block.firstElementChild!.textContent = section.title;
      block.querySelector(".lk-body")?.remove();
      block.append(contents(section));
    }
    const next: Element | null = previous ? previous.nextElementSibling : root.firstElementChild;
    if (block !== next) root.insertBefore(block, next);
    existing.delete(section.id);
    previous = block;
  }
  for (const node of existing.values()) node.remove();
  if (!sections.length && !compact) root.append(element("p", "lk-note", "No visible layers."));
}

export type SlopeBand = { min: number; map: number[]; mesh: number[] };

export function slopeLegend(bands: SlopeBand[], flat: boolean): LegendSection {
  return {
    id: "slope",
    title: "Slope · percent grade",
    items: [
      { label: "Below " + bands[0].min + "% · untinted", color: "transparent" },
      ...bands.map(({ min, map, mesh }, i) => ({
        label: bands[i + 1] ? min + " to <" + bands[i + 1].min + "%" : "≥" + min + "%",
        color:
          "rgb(" +
          (flat ? map : mesh)
            .slice(0, 3)
            .map((v) => (flat ? v : Math.round(v * 255)))
            .join(",") +
          ")",
      })),
    ],
    note: "Rise per 100 horizontal units. Gaps in terrain have no slope value. Untinted areas can also lack neighboring heights.",
  };
}

export function baseLegend(surface: string, range?: string[]): LegendSection[] {
  if (surface === "aerial")
    return [
      {
        id: surface,
        title: "Aerial imagery",
        note: "Image colors show surface appearance. Shaded relief may show through gaps.",
      },
    ];
  if (surface !== "relief") return [];
  const first = range?.[0],
    last = range?.[1];
  if (first && last && first !== last)
    return [
      {
        id: "relief",
        title: "3D relief · elevation",
        ramp: [
          { at: 0, color: "#a8bf99", label: first },
          { at: 1, color: "#e6e0bf", label: last },
        ],
        note: "Display range of the terrain mesh. Light and shadow change the tint.",
      },
    ];
  return [
    {
      id: "relief",
      title: "Shaded relief",
      note: "Light and shadow show the shape of the ground. Read elevations from contours or the probe.",
    },
  ];
}

interface MapSpec {
  terrainKey?: string;
  flat: boolean;
  aerialStatus?: string;
  satellite?: string;
  imagery?: {label:string;credit:string;analysis:boolean;fallback:boolean};
  surface: string;
  range?: string[];
  slopeBands: SlopeBand[];
  layers: Record<string, boolean>;
  interval: string;
  parcels: boolean;
  gaps: boolean;
  lines: Record<string, string>;
  manual: boolean;
  destination: boolean;
  checks: boolean;
  reference: boolean;
  selected: boolean;
  flow?: "study" | "storm" | "field" | "print";
  team: { marker: boolean; color: string; transient?: boolean }[];
}

export function mapLegend(s: MapSpec): LegendSection[] {
  const { layers, flat, lines } = s;
  const aerial = s.surface === "aerial";
  const result: LegendSection[] = [];
  if (s.terrainKey && (s.surface !== "none" || layers.slope))
    result.push({ id: "terrain-grid", title: "Terrain sampling", note: s.terrainKey });
  if (layers.slope) result.push(slopeLegend(s.slopeBands, flat));
  if (s.flow) {
    const storm = s.flow === "storm",
      print = s.flow === "print";
    result.push({
      id: "runoff",
      title: storm ? "Simulated storm flow" : s.flow === "field" ? "Field drainage" : "Modeled runoff",
      items: [
        {
          label: storm
            ? "Surface transfer this minute"
            : s.flow === "field"
              ? "Modeled surface route"
              : "Route on filled terrain",
          color: print ? "#62dcff" : flat ? "#19cbff" : "#19c7ff",
          symbol: "line",
        },
      ],
      note: print
        ? "Study routing over filled terrain."
        : "Width reflects relative contributing area. White pulses show direction only. Neither encodes speed or discharge.",
    });
  }
  const items: LegendItem[] = [];
  if (layers.boundary)
    items.push({
      label: "Study boundary",
      color: flat ? "#3a7046" : aerial ? "#e7f3c6" : "#33583d",
      symbol: "dash",
    });
  if (layers.contours)
    items.push({
      label: s.interval + " contours",
      color: flat ? "#718467" : aerial ? "#faf4d7" : "#4f6950",
      symbol: "line",
    });
  if (s.parcels && layers.parcels)
    items.push({
      label: "County parcel",
      color: flat ? "#715b42" : aerial ? "#e3bc98" : "#7f6a52",
      symbol: "line",
    });
  if (s.gaps && (!flat || layers.noData))
    items.push({
      label: flat ? "No elevation" : "Mesh gap · no elevation",
      color: flat ? "#a6803e" : "transparent",
      symbol: flat ? "gap" : "area",
    });
  if (items.length) result.push({ id: "map", title: "Map features", items });
  const plan: LegendItem[] = [];
  if (lines.keylines)
    plan.push(
      { label: "Candidate keyline", color: lines.keylines, symbol: "line" },
      {
        label: "Valley break",
        color: flat ? "#ba622f" : "#c67534",
        symbol: "point",
      },
    );
  if (lines.guides) plan.push({ label: "Parallel guide", color: lines.guides, symbol: "line" });
  if (lines.graded)
    plan.push({
      label: "Graded scenario",
      color: lines.graded,
      symbol: "dash",
    });
  if (lines.transects)
    plan.push({
      label: "Scan grid",
      color: aerial ? "#d6deff" : lines.transects,
      symbol: "dash",
    });
  if (flat && s.selected) plan.push({ label: "Selected line", color: "#004e69", symbol: "line" });
  if (s.manual) {
    plan.push({ label: "Manual trace", color: "#095ac6", symbol: "line" });
    if (s.destination)
      plan.push({
        label: "Trace target",
        color: flat ? "#006356" : "#007266",
        symbol: "point",
      });
    if (flat && s.reference) plan.push({ label: "Level reference", color: "#415553", symbol: "dash" });
    if (flat && s.checks)
      plan.push({
        label: "Field check or stop",
        color: "#795210",
        symbol: "point",
      });
  }
  if (plan.length) result.push({ id: "plan", title: "Line planning", items: plan });
  if (s.team.length) {
    const symbols = new Map<string, LegendItem>();
    for (const { marker, color, transient } of s.team) {
      const symbol = marker ? (flat && !transient ? "flag" : "point") : "line";
      symbols.set(symbol + color + !!transient, {
        symbol,
        color,
        label: transient ? "Live pointer" : marker ? (flat ? "Project flag" : "Project pin") : "Project path",
      });
    }
    result.push({
      id: "team",
      title: "Project annotations",
      items: [...symbols.values()],
    });
  }
  if (aerial && !flat && s.aerialStatus && s.aerialStatus !== "ready") {
    const [relief] = baseLegend("relief", s.range);
    const status = s.aerialStatus === "loading" ? "loading" : "unavailable";
    relief.note = "Aerial imagery " + status + ". " + relief.note;
    return result.concat(relief);
  }
  if (aerial && s.imagery) {
    const {label,credit,analysis,fallback} = s.imagery;
    return result.concat({
      id:"aerial",title:label,
      items:analysis ? vegetationLegend.map(([,color,label])=>({color,label})) : undefined,
      note: [
        analysis ? "Relative red and near-infrared contrast. No calibration or crop diagnosis." :
          "Visual inspection only. Check dates, quality and gaps in Info.",
        fallback ? "Gaps in preferred coverage can show a coarser or older image. Inspect the local sample." : "",
        "Relief shows through missing imagery.",credit,
      ].filter(Boolean).join(" "),
    });
  }
  if (aerial && s.satellite) return result.concat({
    id: "aerial", title: "Sentinel-2 · " + s.satellite,
    note: "Clear RGB samples only. Relief can show through cloud, shadow, snow and missing imagery. Inspect dates in Info."
  });
  return result.concat(baseLegend(s.surface, s.range));
}

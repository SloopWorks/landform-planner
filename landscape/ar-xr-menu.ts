import { panelLines, type legendRows } from "./ar-legend.ts";
import type { PickResult } from "./ar-xr-pick.ts";
import type { ARLayer } from "../shared/ar-contract.ts";
import type { HeadsetPanel } from "./ar-xr-panels.ts";
import type { FlowClock } from "./ar-flow.ts";

// Both DOM overlays and headsets use the same paged layout and commands.
export const backdrops = ["Room", "Black", "Pine"] as const;
export type Backdrop = (typeof backdrops)[number];

export interface XRButton {
  label: string;
  id: string;
  pressed?: boolean;
  sample?: ReturnType<typeof legendRows>[number];
}

function systemButtons(): XRButton[] {
  return [
    { id: "close", label: "Back to model" },
    { id: "reset", label: "Place again" },
    { id: "exit", label: "Exit AR" },
  ];
}

const orientation: XRButton[] = [
  { id: "turn-left", label: "Turn left · 15°" },
  { id: "turn-right", label: "Turn right · 15°" },
  { id: "zoom-in", label: "Zoom in" },
  { id: "zoom-out", label: "Zoom out" },
];
const distance: XRButton[] = [
  { id: "nearer", label: "Nearer" },
  { id: "farther", label: "Farther" },
];
const shortcuts = [...orientation, ...distance];

export function xrMenu(
  layers: ARLayer[],
  shown: Set<string>,
  backdrop: Backdrop | undefined,
  page: number,
  legend: ReturnType<typeof legendRows> = [],
  legendPage = -1,
  options?: { tabletop: boolean; turning: boolean; pinned: boolean },
  water?: { clock: FlowClock; focused: boolean },
) {
  const rows = systemButtons();
  const pages = Math.max(1, Math.ceil(layers.length / 4));
  rows.push(
    ...(backdrop
      ? backdrops.map((label) => ({
          id: label,
          label: label === "Room" ? "Show room" : label + " VR",
          pressed: label === backdrop,
        }))
      : []),
  );
  const nav: XRButton[] = [];
  if (options?.tabletop && options.turning) {
    return menuPage(
      rows,
      orientation,
      [
        { id: "layers", label: "Layers" },
        { id: "fit-table", label: "Reset view" },
      ],
      distance,
    );
  }
  if (legendPage >= 0 && legend.length) return legendMenu(legend, legendPage, options?.pinned, rows);
  if (water) {
    const active = shown.has("flow");
    rows.push(
      {
        id: "flow-inspect",
        label: active && water.focused ? "Next reach" : "Inspect runoff",
      },
      {
        id: "flow-play",
        label: active && water.clock.playing ? "Pause flow" : "Play flow",
      },
      { id: "flow-speed", label: water.clock.speed + "× motion" },
    );
  }
  const controls: XRButton[] = layers.slice(page * 4, (page + 1) * 4).map((layer) => ({
    id: "layer-" + layer.id,
    label: layer.title,
    pressed: shown.has(layer.id),
  }));
  if (options?.tabletop) nav.push({ id: "turn", label: "Turn & zoom" });
  if (legend.length) nav.push({ id: "legend", label: "Legend" });
  if (pages > 1)
    nav.push({
      id: "next",
      label: "More layers · " + (page + 1) + " / " + pages,
    });
  return menuPage(rows, controls, nav);
}

export function legendMenu(
  legend: ReturnType<typeof legendRows>,
  page: number,
  pinned = true,
  rows: XRButton[] = [],
) {
  const total = Math.ceil(legend.length / 4);
  const controls = legend.slice(page * 4, page * 4 + 4).map((sample) => ({
    id: "",
    label: sample.label,
    sample,
  }));
  const nav: XRButton[] = [];
  if (rows.length) nav.push({ id: "layers", label: "Layers" });
  nav.push({ id: "pin", label: pinned ? "Unpin" : "Pin legend" });
  if (total > 1)
    nav.push(
      { id: "prior-key", label: "Previous" },
      { id: "next-key", label: "More · " + (page + 1) + " / " + total },
    );
  return menuPage(rows, controls, nav);
}

export function detailPages(feature: PickResult, source?: string, tabletop = false) {
  const lines = [feature.summary, ...feature.details, source ?? ""].flatMap(panelLines);
  const total = Math.ceil(lines.length / 4);
  return Array.from({ length: total }, (_, page) => {
    const controls = lines.slice(page * 4, page * 4 + 4).map((label, i) => ({
      id: "",
      label,
      sample: { title: i ? label : feature.title, label },
    }));
    const nav: XRButton[] = [{ id: "layers", label: "Layers" }];
    if (total > 1) nav.push({ id: "more-detail", label: "More · " + (page + 1) + " / " + total });
    return menuPage(systemButtons(), controls, nav, tabletop ? shortcuts : []);
  });
}

export type Menu = ReturnType<typeof xrMenu>;

const grips: XRButton[] = [
  { id: "move", label: "Move · hold" },
  { id: "reset-layout", label: "Reset layout" },
  { id: "size", label: "Size · hold" },
];

// Build normalized rectangles once per menu change. Painting and targeting
// use the same cells, independent of panel aspect ratio and eye projection.
function header(h: number) {
  return grips.map((button, i) => ({ button, x: i / 3, y: 0, w: 1 / 3, h }));
}
const statusCells = header(0.31);
function menuPage(rows: XRButton[], controls: XRButton[], nav: XRButton[], actions: XRButton[] = []) {
  const headerHeight = 0.11;
  const rowHeight = 0.135;
  const top = headerHeight + (rows.length / 3) * rowHeight;
  const columns = Math.min(3, actions.length) || 1;
  const actionRows = Math.ceil(actions.length / columns);
  const h = (1 - top) / (5 + actionRows);
  const cells = [
    ...header(headerHeight),
    ...rows.map((button, i) => ({
      button,
      x: (i % 3) / 3,
      y: headerHeight + Math.floor(i / 3) * rowHeight,
      w: 1 / 3,
      h: rowHeight,
    })),
    ...controls.map((button, i) => ({ button, x: 0, y: top + h * i, w: 1, h })),
    ...actions.map((button, i) => ({
      button,
      x: (i % columns) / columns,
      y: top + (4 + Math.floor(i / columns)) * h,
      w: 1 / columns,
      h,
    })),
    ...nav.map((button, i) => ({
      button,
      x: i / nav.length,
      y: top + (4 + actionRows) * h,
      w: 1 / nav.length,
      h,
    })),
  ];
  return { rows, controls, actions, nav, cells };
}

export function hitMenu(menu: Menu | undefined, u: number, v: number) {
  // Distinguish outside (recenter) from a non-interactive part of the panel.
  if (u < 0 || u > 1 || v < 0 || v > 1) return;
  for (const { button, x, y, w, h } of menu?.cells ?? statusCells) {
    if (u > x + 0.005 && u < x + w - 0.005 && v > y + 0.006 && v < y + h - 0.006) return button.id;
  }
  return "";
}

export function paintPanel(
  ctx: CanvasRenderingContext2D,
  panel: HeadsetPanel,
  menu: Menu | undefined,
  message: string,
  hint?: string,
) {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = "#102f31";
  ctx.fillRect(0, 0, width, height);
  if (!menu) {
    ctx.textAlign = "center";
    ctx.font = "600 36px sans-serif";
    ctx.fillStyle = "#f5ffff";
    const words = message.split(" ");
    let i = 1;
    while (i < words.length && ctx.measureText(words.slice(0, i + 1).join(" ")).width < width - 34) i++;
    ctx.fillText(words.slice(0, i).join(" "), width / 2, height * 0.49, width - 34);
    ctx.fillText(words.slice(i).join(" "), width / 2, height * 0.68, width - 34);
    ctx.fillStyle = "#ffda89";
    ctx.font = "600 30px sans-serif";
    ctx.fillText(
      hint ?? "Squeeze to reset   •   System control to exit",
      width / 2,
      height * 0.9,
      width - 34,
    );
  }
  for (const { button, x, y, w, h } of menu?.cells ?? statusCells) {
    if (button.sample) {
      const { title, color, label, symbol } = button.sample;
      const cy = height * (y + h / 2);
      ctx.textAlign = "left";
      if (title !== label) {
        ctx.fillStyle = "#aff6d5";
        ctx.font = "600 25px sans-serif";
        ctx.fillText(title, 104, cy - 6, width - 132);
      }
      ctx.fillStyle = "#fff";
      ctx.font = "600 32px sans-serif";
      ctx.fillText(label, 104, cy + (title === label ? 11 : 28), width - 132);
      if (color) {
        ctx.fillStyle = color;
        if (symbol === "point") {
          ctx.beginPath();
          ctx.arc(56, cy, 16, 0, 2 * Math.PI);
          ctx.fill();
        } else if (symbol === "dash") {
          for (let i = 0; i < 3; i++) ctx.fillRect(24 + i * 24, cy - 4, 16, 8);
        } else if (symbol === "line") ctx.fillRect(24, cy - 4, 64, 8);
        else ctx.fillRect(24, cy - 18, 64, 36);
      }
      continue;
    }
    const active = (panel.dragging ?? panel.hover) === button.id;
    ctx.fillStyle = active ? "#ffd15a" : button.pressed ? "#aff6d5" : "#244b4f";
    ctx.fillRect(width * x + 6, height * y + 5, width * w - 12, height * h - 10);
    ctx.fillStyle = active || button.pressed ? "#102f31" : "#fff";
    ctx.textAlign = "center";
    ctx.font = y === 0 || h < 0.11 ? "600 32px sans-serif" : "600 38px sans-serif";
    const prefix = button.id.startsWith("layer-") ? (button.pressed ? "On · " : "Off · ") : "";
    const label = panel.dragging === button.id ? "Release to set" : prefix + button.label;
    ctx.fillText(label, width * (x + w / 2), height * (y + h / 2) + 12, width * w - 42);
  }
}

import type { legendRows } from "./ar-legend.ts";
import type { ARLayer } from "./ar-contract.ts";

// Both DOM overlays and headsets use the same paged layout and commands.
// Panel coordinates are in metres, relative to the viewer on menu open.
export const panel = { width: 1.12, height: 0.72, depth: 1.4 };
export const backdrops = ["Room", "Black", "Pine"] as const;
export type Backdrop = (typeof backdrops)[number];

export interface XRButton {
  label: string;
  id: string;
  pressed?: boolean;
  sample?: ReturnType<typeof legendRows>[number];
}

export function xrMenu(
  layers: ARLayer[],
  shown: Set<string>,
  backdrop: Backdrop | undefined,
  page: number,
  legend: ReturnType<typeof legendRows> = [],
  legendPage = -1,
) {
  const rows: XRButton[] = [];
  const pages = Math.max(1, Math.ceil(layers.length / 4));
  rows.push(
    { id: "close", label: "Back to model" },
    { id: "reset", label: "Place again" },
    { id: "exit", label: "Exit AR" },
    ...(backdrop
      ? backdrops.map((label) => ({
          id: label,
          label: label === "Room" ? "Show room" : label + " VR",
          pressed: label === backdrop,
        }))
      : []),
  );
  const nav: XRButton[] = [];
  const total = Math.ceil(legend.length / 4);
  if (legendPage >= 0 && total) {
    const start = legendPage * 4;
    const controls: XRButton[] = legend.slice(start, start + 4).map((sample) => ({
      id: "",
      label: sample.label,
      sample,
    }));
    nav.push({ id: "layers", label: "Layers" });
    if (total > 1)
      nav.push(
        { id: "prior-key", label: "Previous" },
        { id: "next-key", label: "More · " + (legendPage + 1) + " / " + total },
      );
    return { rows, controls, nav };
  }
  const controls: XRButton[] = layers.slice(page * 4, (page + 1) * 4).map((layer) => ({
    id: "layer-" + layer.id,
    label: layer.title,
    pressed: shown.has(layer.id),
  }));
  if (total) nav.push({ id: "legend", label: "Legend" });
  if (pages > 1) nav.push({ id: "next", label: "More layers · " + (page + 1) + " / " + pages });
  return { rows, controls, nav };
}

export type Menu = ReturnType<typeof xrMenu>;
export interface FloatingMenu extends Menu {
  pose: Float32Array;
  hover: string;
}

export function cells(menu: Menu) {
  // A small header explains aim. Global controls sit above the layer rows.
  const layout = menu.rows.map((button, i) => ({
    button,
    x: (i % 3) / 3,
    y: 0.08 + Math.floor(i / 3) * 0.15,
    w: 1 / 3,
    h: 0.15,
  }));
  const top = menu.rows.length === 6 ? 0.38 : 0.23;
  const h = (1 - top) / 5;
  return [
    ...layout,
    ...menu.controls.map((button, i) => ({ button, x: 0, y: top + h * i, w: 1, h })),
    ...menu.nav.map((button, i) => ({
      button,
      x: i / menu.nav.length,
      y: top + 4 * h,
      w: 1 / menu.nav.length,
      h,
    })),
  ];
}

export function hitMenu(menu: FloatingMenu, viewer: Float32Array) {
  // Project the centre of the current view onto the original menu plane.
  const m = menu.pose;
  const along = (i: number, offset: boolean) => {
    let dot = 0;
    for (let a = 0; a < 3; a++) dot += m[i + a] * (offset ? viewer[12 + a] - m[12 + a] : -viewer[8 + a]);
    return dot;
  };
  const dz = along(8, false);
  if (dz > -0.1) return "";
  const distance = (-panel.depth - along(8, true)) / dz;
  if (distance <= 0.15 || distance > 4) return "";
  const u = 0.5 + (along(0, true) + distance * along(0, false)) / panel.width;
  const v = 0.5 - (along(4, true) + distance * along(4, false)) / panel.height;
  return (
    cells(menu).find(
      ({ x, y, w, h }) => u > x + 0.005 && u < x + w - 0.005 && v > y + 0.006 && v < y + h - 0.006,
    )?.button.id || ""
  );
}

export function paintMenu(ctx: CanvasRenderingContext2D, menu: FloatingMenu) {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = "#102f31";
  ctx.fillRect(0, 0, width, height);
  ctx.textAlign = "center";
  ctx.fillStyle = "#ffffff";
  ctx.font = "600 28px sans-serif";
  ctx.fillText(
    "Look to highlight · Select to choose · Select outside to recenter",
    width / 2,
    36,
    width - 38,
  );
  for (const { button, x, y, w, h } of cells(menu)) {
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
    const active = menu.hover === button.id;
    ctx.fillStyle = active ? "#ffd15a" : button.pressed ? "#aff6d5" : "#244b4f";
    ctx.fillRect(width * x + 6, height * y + 5, width * w - 12, height * h - 10);
    ctx.fillStyle = active || button.pressed ? "#102f31" : "#fff";
    ctx.textAlign = "center";
    ctx.font = "600 38px sans-serif";
    const prefix = button.id.startsWith("layer-") ? (button.pressed ? "On · " : "Off · ") : "";
    ctx.fillText(prefix + button.label, width * (x + w / 2), height * (y + h / 2) + 12, width * w - 42);
  }
}

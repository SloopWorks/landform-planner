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
}

export function xrMenu(layers: ARLayer[], shown: Set<string>, backdrop: Backdrop | undefined, page: number) {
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
  const controls: XRButton[] = layers.slice(page * 4, (page + 1) * 4).map((layer) => ({
    id: "layer-" + layer.id,
    label: layer.title,
    pressed: shown.has(layer.id),
  }));
  if (pages > 1) controls.push({ id: "next", label: "More layers · " + (page + 1) + " / " + pages });
  return { rows, controls };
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
  return [...layout, ...menu.controls.map((button, i) => ({ button, x: 0, y: top + h * i, w: 1, h }))];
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
